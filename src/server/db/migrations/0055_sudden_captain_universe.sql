-- Brings the code in line with library tables that already exist in the
-- database (created 2026-12-07). Every statement is safe to re-run.
CREATE TABLE IF NOT EXISTS "catalogue_import_lines" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "catalogue_import_lines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"import_id" integer NOT NULL,
	"sheet" text NOT NULL,
	"source_row" integer NOT NULL,
	"discipline" text,
	"description" text NOT NULL,
	"unit" text,
	"unit_cost" numeric(14, 4),
	"hours_per_unit" numeric(14, 6),
	"historical_qty" numeric(14, 4),
	"flags" text DEFAULT '[]' NOT NULL,
	"match_item_id" integer,
	"decision" text DEFAULT 'pending' NOT NULL,
	"category" text,
	"applied_item_id" integer,
	"source_key" text,
	"sort_order" integer,
	"division_code" text,
	"division_name" text,
	"section_code" text,
	"section_name" text,
	"subgroup" text,
	"feeder_from" text,
	"feeder_to" text,
	"csi_raw" text,
	"material_notation" text,
	"task" text,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "catalogue_imports" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "catalogue_imports_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"file_id" integer,
	"filename" text NOT NULL,
	"status" text DEFAULT 'review' NOT NULL,
	"summary" text DEFAULT '[]' NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"applied_at" timestamp
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "catalogue_items" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "catalogue_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"description" text NOT NULL,
	"category" text NOT NULL,
	"discipline" text,
	"manufacturer" text,
	"model" text,
	"material" text,
	"size" text,
	"ratings" text,
	"unit" text DEFAULT 'EA' NOT NULL,
	"aliases" text DEFAULT '[]' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"notes" text,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "catalogue_labor" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "catalogue_labor_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"item_id" integer NOT NULL,
	"task" text DEFAULT 'Install' NOT NULL,
	"method" text,
	"unit" text NOT NULL,
	"hours_per_unit" numeric(14, 6),
	"source" text,
	"source_ref" text,
	"effective_date" date,
	"status" text NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "catalogue_prices" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "catalogue_prices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"item_id" integer NOT NULL,
	"unit" text NOT NULL,
	"unit_cost" numeric(14, 4),
	"currency" text DEFAULT 'USD' NOT NULL,
	"supplier" text,
	"effective_date" date,
	"source" text,
	"source_ref" text,
	"status" text NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "labor_rates" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "labor_rates_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"project_id" integer,
	"discipline" text NOT NULL,
	"hourly_rate" numeric(10, 2) NOT NULL,
	"source" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "takeoff_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" integer NOT NULL,
	"parent_id" text,
	"tab" text NOT NULL,
	"level" text NOT NULL,
	"kind" text DEFAULT 'heading' NOT NULL,
	"code" text,
	"name" text NOT NULL,
	"raw_text" text,
	"source_sheet" text,
	"source_row" integer,
	"feeder_from" text,
	"feeder_to" text,
	"detail" text,
	"confidence" text DEFAULT 'certain' NOT NULL,
	"origin" text DEFAULT 'workbook' NOT NULL,
	"user_edited" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "takeoff_rows" ADD COLUMN IF NOT EXISTS "qty_kind" text DEFAULT 'observed' NOT NULL;--> statement-breakpoint
ALTER TABLE "takeoff_rows" ADD COLUMN IF NOT EXISTS "work_status" text DEFAULT 'new' NOT NULL;--> statement-breakpoint
ALTER TABLE "takeoff_rows" ADD COLUMN IF NOT EXISTS "group_id" text;--> statement-breakpoint
ALTER TABLE "takeoff_rows" ADD COLUMN IF NOT EXISTS "source_order" integer;--> statement-breakpoint
ALTER TABLE "takeoff_rows" ADD COLUMN IF NOT EXISTS "catalogue_match" text;--> statement-breakpoint
ALTER TABLE "takeoff_rows" ADD COLUMN IF NOT EXISTS "csi_raw" text;--> statement-breakpoint
ALTER TABLE "takeoff_rows" ADD COLUMN IF NOT EXISTS "material_notation" text;--> statement-breakpoint
ALTER TABLE "takeoff_rows" ADD COLUMN IF NOT EXISTS "task" text;--> statement-breakpoint
ALTER TABLE "takeoff_rows" ADD COLUMN IF NOT EXISTS "source_ref" text;--> statement-breakpoint
ALTER TABLE "catalogue_import_lines" DROP CONSTRAINT IF EXISTS "catalogue_import_lines_import_id_catalogue_imports_id_fk";--> statement-breakpoint
ALTER TABLE "catalogue_import_lines" ADD CONSTRAINT "catalogue_import_lines_import_id_catalogue_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."catalogue_imports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalogue_import_lines" DROP CONSTRAINT IF EXISTS "catalogue_import_lines_match_item_id_catalogue_items_id_fk";--> statement-breakpoint
ALTER TABLE "catalogue_import_lines" ADD CONSTRAINT "catalogue_import_lines_match_item_id_catalogue_items_id_fk" FOREIGN KEY ("match_item_id") REFERENCES "public"."catalogue_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalogue_imports" DROP CONSTRAINT IF EXISTS "catalogue_imports_file_id_files_id_fk";--> statement-breakpoint
ALTER TABLE "catalogue_imports" ADD CONSTRAINT "catalogue_imports_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalogue_labor" DROP CONSTRAINT IF EXISTS "catalogue_labor_item_id_catalogue_items_id_fk";--> statement-breakpoint
ALTER TABLE "catalogue_labor" ADD CONSTRAINT "catalogue_labor_item_id_catalogue_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."catalogue_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalogue_prices" DROP CONSTRAINT IF EXISTS "catalogue_prices_item_id_catalogue_items_id_fk";--> statement-breakpoint
ALTER TABLE "catalogue_prices" ADD CONSTRAINT "catalogue_prices_item_id_catalogue_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."catalogue_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labor_rates" DROP CONSTRAINT IF EXISTS "labor_rates_project_id_projects_id_fk";--> statement-breakpoint
ALTER TABLE "labor_rates" ADD CONSTRAINT "labor_rates_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeoff_groups" DROP CONSTRAINT IF EXISTS "takeoff_groups_run_id_takeoff_runs_id_fk";--> statement-breakpoint
ALTER TABLE "takeoff_groups" ADD CONSTRAINT "takeoff_groups_run_id_takeoff_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."takeoff_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "catalogue_items_code_idx" ON "catalogue_items" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "labor_rates_scope_idx" ON "labor_rates" USING btree ("project_id","discipline");