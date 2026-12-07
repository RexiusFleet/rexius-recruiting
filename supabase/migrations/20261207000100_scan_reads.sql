-- Reading a paper application's scan (2026-12-07).
--
-- A paper application is typed into the tracker by HR with its scan attached. The Add
-- application form can now ask Claude to read the scan first (Edge Function
-- recruiting-scan-read): the form's boxes are filled from the scan, staff check them against the
-- paper and save as before. Nothing is saved by the read itself, and what was read is never
-- stored on its own: it only becomes the application row staff save.
--
-- This table is the usage log, like message_translations: one row per read with who asked,
-- how much was sent, what came back in numbers, and what it cost. It holds no applicant
-- content: no name, no field value, no file name. Written only by the function (service_role).
-- Claude costs are for admins (2026-12-04), so only admins read it.
--
-- Apply with npm run db:migrate before the web/ change merges, then deploy the function.

create table recruiting.scan_reads (
  id             uuid primary key default gen_random_uuid(),
  requested_by   uuid references auth.users (id) on delete set null,
  created_at     timestamptz not null default now(),
  files          integer not null check (files between 1 and 20),
  bytes_in       bigint not null check (bytes_in >= 0),
  fields_filled  integer check (fields_filled is null or fields_filled >= 0),
  fields_unsure  integer check (fields_unsure is null or fields_unsure >= 0),
  sensitive_seen boolean not null default false,
  model          text,
  input_tokens   integer check (input_tokens is null or input_tokens >= 0),
  output_tokens  integer check (output_tokens is null or output_tokens >= 0),
  cost_usd       numeric(10, 4) check (cost_usd is null or cost_usd >= 0),
  error          text
);

comment on table recruiting.scan_reads is
  'One row per use of "Read the scan" in the Add application form (Edge Function recruiting-scan-read). '
  'Holds usage only: the scan and what was read from it go back to the browser and are never stored here.';
comment on column recruiting.scan_reads.files is 'How many files (PDFs or images) were sent in the read.';
comment on column recruiting.scan_reads.bytes_in is 'Their size together, in bytes, as sent (photos are shrunk in the browser first).';
comment on column recruiting.scan_reads.fields_filled is 'How many of the form''s boxes the read returned a value for. Null when the read failed.';
comment on column recruiting.scan_reads.fields_unsure is 'How many of those Claude marked as hard to read.';
comment on column recruiting.scan_reads.sensitive_seen is
  'True when Claude reported a Social Security number, licence number, date of birth or bank detail visible on the scan. Never the value.';

create index scan_reads_created_idx on recruiting.scan_reads (created_at desc);

alter table recruiting.scan_reads enable row level security;

create policy "scan_reads: admins can read scan-read usage"
  on recruiting.scan_reads for select to authenticated
  using (recruiting.current_role() = 'admin');

grant select on recruiting.scan_reads to authenticated;
grant all on recruiting.scan_reads to service_role;
