-- Documents: a language tag.
--
-- Many applicants speak Spanish and there is a Spanish application form, so HR keeps Spanish
-- versions of templates, forms and guides beside the English ones. documents.language says which
-- a document is: English, Spanish, or both (a bilingual form). The Documents page shows and
-- filters it, and the contact-log template picker labels Spanish templates and offers Translate
-- to Spanish only for English ones.
--
-- Existing documents become English. A language change is not a content change, so it adds no
-- version (trigger documents_keep_version). Apply with `npm run db:migrate` before the web/
-- change is merged: the page reads and writes the column.

create type recruiting.document_language as enum ('en', 'es', 'both');

alter table recruiting.documents
  add column language recruiting.document_language not null default 'en';

comment on column recruiting.documents.language is
  'en (English), es (Spanish) or both (one bilingual document). Shown and filtered on the '
  'Documents page; the contact-log template picker labels Spanish templates.';
