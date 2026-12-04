-- Hourly Jotform check (2026-12-04): the safety net behind the Jotform webhook.
--
-- The webhook imports a submission only when Jotform calls it, and copies its resume after it
-- has answered Jotform. A call that never comes or fails, or a resume copy that fails, was noticed
-- by nobody: the only trace was a line in the function logs. Once an hour pg_cron now calls
-- recruiting.request_jotform_check(), which asks the Edge Function recruiting-jotform-check (via
-- pg_net, with the market-check vault secrets, like the retention job) to compare the last seven
-- days of submissions on every active form with the tracker, import what is missing, copy files
-- that never arrived, and record the run here. The tracker shows admins and HR a notice when the
-- last run found something it could not fix, or when no run has succeeded for six hours.
--
-- jotform_check_runs holds form, submission and application IDs and file names, never answers.
-- Admins and HR read it; nobody writes it from the browser (the function uses the service role).
--
-- Apply with npm run db:migrate, then deploy recruiting-jotform-check (and the webhook, which
-- now shares its file-copy code), then merge the web/ change. Until the function is deployed the
-- hourly call gets a 404 and writes no row, so the tracker shows nothing.

create table recruiting.jotform_check_runs (
  id                  bigint generated always as identity primary key,
  ran_at              timestamptz not null default now(),
  finished_at         timestamptz,
  ok                  boolean not null default false,
  window_days         integer not null default 7,
  forms_checked       integer not null default 0,
  submissions_seen    integer not null default 0,
  imported            jsonb not null default '[]'::jsonb,
  files_copied        integer not null default 0,
  problems            jsonb not null default '[]'::jsonb,
  jotform_calls_left  integer,
  error               text
);

comment on table recruiting.jotform_check_runs is
  'One row per run of the hourly Jotform check (Edge Function recruiting-jotform-check), written only by the function. '
  'Runs older than 60 days are deleted by the function.';
comment on column recruiting.jotform_check_runs.finished_at is 'Null while the run is going, or when it stopped without finishing.';
comment on column recruiting.jotform_check_runs.ok is 'True when every active form was listed and nothing failed outright; file and import problems are in problems.';
comment on column recruiting.jotform_check_runs.imported is
  'Submissions the webhook had not imported: [{application_id, submission_id, form}].';
comment on column recruiting.jotform_check_runs.problems is
  'What the run could not do: [{kind: form | import | file, form, submission_id, application_id, name, reason}]. '
  'name is a file name; no answers are stored.';
comment on column recruiting.jotform_check_runs.jotform_calls_left is 'Jotform''s "limit-left" from the last listing: API calls left today on the account.';

create index jotform_check_runs_ran_at on recruiting.jotform_check_runs (ran_at desc);

alter table recruiting.jotform_check_runs enable row level security;

create policy "jotform_check_runs: admin and hr read runs"
  on recruiting.jotform_check_runs for select to authenticated
  using (recruiting.current_role() in ('admin', 'hr'));

revoke all on recruiting.jotform_check_runs from anon, authenticated;
grant select on recruiting.jotform_check_runs to authenticated;
grant all on recruiting.jotform_check_runs to service_role;

-- The hourly call. Same vault secrets as the market check and the retention job: the URL is the
-- market-check function's address with the function name swapped.
create or replace function recruiting.request_jotform_check()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
  v_request_id bigint;
begin
  select replace(decrypted_secret, 'recruiting-market-check', 'recruiting-jotform-check') into v_url
    from vault.decrypted_secrets where name = 'recruiting_market_check_url' limit 1;
  select decrypted_secret into v_secret
    from vault.decrypted_secrets where name = 'recruiting_market_check_secret' limit 1;
  if v_url is null or v_secret is null then
    raise warning 'recruiting.request_jotform_check: vault secrets recruiting_market_check_url / recruiting_market_check_secret are not set; Jotform not checked';
    return null;
  end if;
  select net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-market-check-secret', v_secret),
    timeout_milliseconds := 150000
  ) into v_request_id;
  return v_request_id;
end;
$$;

comment on function recruiting.request_jotform_check() is
  'Called hourly by pg_cron: asks the Edge Function recruiting-jotform-check to import submissions the webhook missed and copy files that never arrived.';

revoke execute on function recruiting.request_jotform_check() from public, anon, authenticated;
grant execute on function recruiting.request_jotform_check() to service_role;

do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'recruiting-jotform-check';
  perform cron.schedule('recruiting-jotform-check', '17 * * * *', 'select recruiting.request_jotform_check()');
end $$;
