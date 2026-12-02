-- Documents: a new kind, "Application form".
--
-- HR keeps blank application forms (the paper form handed to walk-ins, printable copies of the
-- Jotform questions) in the document library beside job descriptions and interview guides. This
-- adds the enum value; the Documents page lists it as "Application forms" in the kind filter and
-- "Application form" in the Add/Edit form. Nothing else reads document_kind by value except the
-- applicant summary, which looks only for 'description'.
--
-- The value sits after interview_guide so the library, which sorts by kind, lists the forms there.
-- An enum value added here cannot be used in the same file (see docs/database-conventions.md).

alter type recruiting.document_kind add value if not exists 'application_form' after 'interview_guide';
