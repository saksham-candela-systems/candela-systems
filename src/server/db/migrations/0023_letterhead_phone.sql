-- The letterhead now prints the company's real postal details, and the new
-- address/website columns arrived with the correct values as their DEFAULT.
-- The phone column already existed, so its stored value stayed on the old
-- seeded placeholder — a quote would have printed the right address next to
-- the wrong number. Only the untouched placeholder is corrected; a workspace
-- that set its own number keeps it.
UPDATE "pricing_settings"
SET "company_phone" = '(773) 794-1150'
WHERE "company_phone" IN ('(312) 555-0100', '');
