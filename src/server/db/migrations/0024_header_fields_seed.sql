-- The document header stops being six fixed columns and becomes an editable
-- list of lines (`pricing_settings.header_fields`, `quotes.header_fields`;
-- see `src/lib/documentHeader.ts`). The columns were added by the migration
-- before this one; this one fills in the first list and backfills the token
-- the email line now reads from.
--
-- Two deliberate choices:
--
--   1. The workspace list is seeded FROM THE COLUMNS IN USE TODAY, not from
--      hard-coded strings, so a workspace that had edited its address or
--      phone keeps exactly what it was printing.
--   2. There is NO row for `company_email`. That column is the From address
--      for emailed quotes and invitations and is never printed on the
--      document, so the shared `estimating@` mailbox — which does not exist,
--      and took two emails and a phone call to get changed — is simply gone
--      from the header. Nobody has to delete it.
--
-- The email line is a token (`{{estimator.email}}`), resolved per quote
-- against `quotes.estimator_email` — a person's address, as the customer's
-- real Estimate 8703 prints it. A quote with no estimator email drops the
-- line rather than printing an empty row.
UPDATE "pricing_settings"
SET "header_fields" = json_build_object(
  'version', 1,
  'fields', json_build_array(
    json_build_object(
      'id', 'hf_company_name',
      'label', 'Company name',
      'value', coalesce("company_name", ''),
      'visible', true,
      'kind', 'text'
    ),
    json_build_object(
      'id', 'hf_address_line1',
      'label', 'Street address',
      'value', coalesce("company_address_line1", ''),
      'visible', true,
      'kind', 'text'
    ),
    json_build_object(
      'id', 'hf_address_line2',
      'label', 'City, state and ZIP',
      'value', coalesce("company_address_line2", ''),
      'visible', true,
      'kind', 'text'
    ),
    json_build_object(
      'id', 'hf_phone',
      'label', 'Phone',
      'value', coalesce("company_phone", ''),
      'visible', true,
      'kind', 'text'
    ),
    json_build_object(
      'id', 'hf_estimator_email',
      'label', 'Estimator email',
      'value', '{{estimator.email}}',
      'visible', true,
      'kind', 'token'
    ),
    json_build_object(
      'id', 'hf_website',
      'label', 'Website',
      'value', coalesce("company_website", ''),
      'visible', true,
      'kind', 'text'
    )
  )
)::text
WHERE "header_fields" IS NULL;

-- Older quotes were created before the estimator's email was captured, so the
-- header's email token would resolve to nothing and drop the line. The person
-- who created the project is recorded on the project, so use it where it is an
-- address. Quotes that already carry an email are untouched, and a project
-- whose `created_by` is a name rather than an address is left alone (the line
-- just stays absent).
UPDATE "quotes" AS q
SET "estimator_email" = p."created_by"
FROM "projects" AS p
WHERE q."project_id" = p."id"
  AND q."estimator_email" IS NULL
  AND p."created_by" LIKE '%@%';
