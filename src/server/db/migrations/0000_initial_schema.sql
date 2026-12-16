-- Initial schema: projects, quotes, line_items, pricing_settings, approvals, files
-- Applied 2026-07-10. DO NOT re-run.

CREATE TABLE IF NOT EXISTS "projects" (
  "id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "reference_code" text NOT NULL,
  "name" text NOT NULL,
  "customer" text NOT NULL,
  "contact_person" text,
  "contact_email" text,
  "address" text NOT NULL,
  "city" text NOT NULL,
  "state" text NOT NULL DEFAULT 'IL',
  "building_type" text,
  "utility_company" text,
  "scope" text,
  "model" text NOT NULL DEFAULT 'turnkey',
  "status" text NOT NULL DEFAULT 'new',
  "fixture_count" integer,
  "notes" text,
  "created_by" text,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "quotes" (
  "id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "project_id" integer NOT NULL REFERENCES "projects"("id"),
  "quote_number" text NOT NULL,
  "status" text NOT NULL DEFAULT 'draft',
  "estimator_name" text,
  "valid_until" date,
  "material_total" numeric NOT NULL DEFAULT '0',
  "labor_total" numeric NOT NULL DEFAULT '0',
  "recycling_total" numeric NOT NULL DEFAULT '0',
  "equipment_total" numeric NOT NULL DEFAULT '0',
  "grand_total" numeric NOT NULL DEFAULT '0',
  "notes" text,
  "sent_at" timestamp,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "line_items" (
  "id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "quote_id" integer NOT NULL REFERENCES "quotes"("id"),
  "kind" text NOT NULL,
  "sort_order" integer NOT NULL DEFAULT 0,
  "description" text NOT NULL,
  "qty" integer NOT NULL DEFAULT 1,
  "led_retrofit" text,
  "labor_cost_per" numeric,
  "material_cost_per" numeric,
  "recycling_cost_per" numeric,
  "watts_before" integer,
  "watts_after" integer,
  "unit_price" numeric,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "pricing_settings" (
  "id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "material_markup_pct" numeric NOT NULL DEFAULT '0.2200',
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "approvals" (
  "id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "quote_id" integer NOT NULL REFERENCES "quotes"("id"),
  "flagged_by" text NOT NULL,
  "note" text,
  "status" text NOT NULL DEFAULT 'pending',
  "created_at" timestamp NOT NULL DEFAULT now(),
  "resolved_at" timestamp
);

CREATE TABLE IF NOT EXISTS "files" (
  "id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "project_id" integer NOT NULL REFERENCES "projects"("id"),
  "filename" text NOT NULL,
  "type" text NOT NULL,
  "size" integer NOT NULL DEFAULT 0,
  "s3_key" text,
  "uploaded_at" timestamp NOT NULL DEFAULT now()
);
