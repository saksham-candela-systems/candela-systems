-- Pricing settings v2: replace generic rate fields with explicit business fields.
-- Old columns dropped; new columns added with safe defaults so the existing row survives.
-- Applied 2026-07-10. DO NOT re-run.

ALTER TABLE "pricing_settings"
  DROP COLUMN IF EXISTS "labor_rate_per_hour",
  DROP COLUMN IF EXISTS "overhead_pct",
  DROP COLUMN IF EXISTS "tax_rate",
  DROP COLUMN IF EXISTS "contingency_pct",
  DROP COLUMN IF EXISTS "uses_tax";

ALTER TABLE "pricing_settings"
  ADD COLUMN IF NOT EXISTS "labor_billed_rate"        numeric(8,2)  NOT NULL DEFAULT '92.00',
  ADD COLUMN IF NOT EXISTS "labor_loaded_cost"        numeric(8,2)  NOT NULL DEFAULT '38.00',
  ADD COLUMN IF NOT EXISTS "deposit_pct"              numeric(5,4)  NOT NULL DEFAULT '0.3000',
  ADD COLUMN IF NOT EXISTS "minutes_per_fixture"      integer       NOT NULL DEFAULT 25,
  ADD COLUMN IF NOT EXISTS "crew_productivity"        integer       NOT NULL DEFAULT 19,
  ADD COLUMN IF NOT EXISTS "incentive_per_watt"       numeric(6,4)  NOT NULL DEFAULT '0.8000',
  ADD COLUMN IF NOT EXISTS "energy_rate_per_kwh"      numeric(7,5)  NOT NULL DEFAULT '0.12300',
  ADD COLUMN IF NOT EXISTS "annual_operating_hours"   integer       NOT NULL DEFAULT 4160,
  ADD COLUMN IF NOT EXISTS "made_in_illinois_bonus_pct" numeric(5,4) NOT NULL DEFAULT '0.1000';

-- Reset material markup default to 15 %
ALTER TABLE "pricing_settings"
  ALTER COLUMN "material_markup_pct" SET DEFAULT '0.1500';

-- Bring existing row's material_markup_pct in line with new default
UPDATE "pricing_settings" SET "material_markup_pct" = '0.1500' WHERE true;
