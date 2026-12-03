-- Documents: keep earlier versions, and retire instead of delete.
--
-- Until now a document's "version" was only a counter: uploading a new file deleted the old one
-- and editing the text overwrote it, so nobody could tell which interview guide or application
-- form was in use on a given date. From this migration:
--
--   * recruiting.document_versions keeps every earlier version of a document's content (the file
--     path or the typed text), written only by a trigger on recruiting.documents when the content
--     changes. The browser never writes it, and the old file stays in Storage.
--   * documents.version is set by the same trigger (one more on each content change), so the
--     counter no longer depends on the page sending the right number.
--   * documents.retired_at / retired_by: a retired document drops out of the library, the job
--     description picker and the contact-log templates, but keeps its versions and can be brought
--     back. Deleting for good (the row, its versions and their files) is still possible for staff;
--     the page offers it only on a retired document.
--   * The Storage read rule for documents/ now also lets a user read an earlier version's file
--     when they may read the document itself (same min_role rule, through the documents policy).
--
-- Applies to the hosted project with `npm run db:migrate` BEFORE the web/ change is merged: the
-- page reads document_versions and retired_at.

-- ---------------------------------------------------------------------------------------------
-- Retire
-- ---------------------------------------------------------------------------------------------

alter table recruiting.documents
  add column retired_at timestamptz,
  add column retired_by uuid references auth.users (id) on delete set null;

comment on column recruiting.documents.retired_at is
  'Set when staff retire the document: it leaves the library list, the job description picker and '
  'the contact-log templates, keeps its versions, and can be restored (retired_at back to null).';

-- ---------------------------------------------------------------------------------------------
-- Versions
-- ---------------------------------------------------------------------------------------------

create table recruiting.document_versions (
  id            uuid primary key default gen_random_uuid(),
  document_id   uuid not null references recruiting.documents (id) on delete cascade,
  version       integer not null check (version >= 1),
  title         text not null,
  storage_path  text,
  body          text,
  in_use_from   timestamptz not null,
  replaced_at   timestamptz not null default now(),
  replaced_by   uuid references auth.users (id) on delete set null,
  check (storage_path is not null or body is not null),
  unique (document_id, version)
);

comment on table recruiting.document_versions is
  'Earlier versions of a document''s content, one row per replaced version, written only by the '
  'trigger documents_keep_version. in_use_from is when that version became current (the '
  'document''s updated_at before the change, or created_at for version 1); replaced_at is when '
  'the next version took over. Readable by whoever may read the document.';

create index document_versions_document_idx on recruiting.document_versions (document_id, version desc);
create index document_versions_path_idx on recruiting.document_versions (storage_path) where storage_path is not null;

alter table recruiting.document_versions enable row level security;

-- The subquery on recruiting.documents runs under that table's own policy, so min_role decides.
create policy "document_versions: read with the document"
  on recruiting.document_versions for select to authenticated
  using (exists (select 1 from recruiting.documents d where d.id = document_id));

grant select on recruiting.document_versions to authenticated;
grant all on recruiting.document_versions to service_role;

-- A content change (file or text) saves the old content as a version and bumps the counter;
-- a change to the title, kind, position, visibility or retirement alone does neither.
create or replace function recruiting.documents_keep_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.storage_path is not distinct from old.storage_path and new.body is not distinct from old.body then
    new.version := old.version;
    return new;
  end if;
  insert into recruiting.document_versions (document_id, version, title, storage_path, body, in_use_from, replaced_at, replaced_by)
  values (
    old.id, old.version, old.title, old.storage_path, old.body,
    coalesce((select max(v.replaced_at) from recruiting.document_versions v where v.document_id = old.id), old.created_at),
    now(), auth.uid()
  );
  new.version := old.version + 1;
  return new;
end;
$$;

comment on function recruiting.documents_keep_version() is
  'Before update on documents: keeps the old content in document_versions when the file or text '
  'changes, and sets version. Security definer because authenticated has no insert on '
  'document_versions.';

revoke execute on function recruiting.documents_keep_version() from public;

create trigger documents_keep_version
  before update on recruiting.documents
  for each row execute function recruiting.documents_keep_version();

-- New documents start at version 1 whatever the page sends.
create or replace function recruiting.documents_first_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.version := 1;
  return new;
end;
$$;

revoke execute on function recruiting.documents_first_version() from public;

create trigger documents_first_version
  before insert on recruiting.documents
  for each row execute function recruiting.documents_first_version();

-- ---------------------------------------------------------------------------------------------
-- Storage: an earlier version's file is readable like the current one
-- ---------------------------------------------------------------------------------------------

drop policy if exists "recruiting-files: app users can read files" on storage.objects;

create policy "recruiting-files: app users can read files"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'recruiting-files'
    and recruiting.current_role() is not null
    and (
      name not like 'documents/%'
      or exists (select 1 from recruiting.documents d where d.storage_path = objects.name)
      or exists (select 1 from recruiting.document_versions v where v.storage_path = objects.name)
    )
  );
