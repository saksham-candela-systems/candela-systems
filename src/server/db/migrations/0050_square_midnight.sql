CREATE TABLE "takeoff_cache" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "takeoff_cache_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"cache_key" text NOT NULL,
	"owner_key" text,
	"project_id" integer,
	"payload" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "takeoff_corrections" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "takeoff_corrections_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"run_id" integer NOT NULL,
	"row_id" text NOT NULL,
	"action" text NOT NULL,
	"field" text,
	"old_value" text,
	"new_value" text,
	"user_name" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "takeoff_detections" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" integer NOT NULL,
	"sheet_id" integer NOT NULL,
	"symbol_key" text NOT NULL,
	"tag" text,
	"discipline" text NOT NULL,
	"region" text,
	"qty" numeric(14, 4),
	"unit" text DEFAULT 'EA' NOT NULL,
	"basis" text NOT NULL,
	"locator" text,
	"note" text,
	"review_reason" text,
	"excluded_reason" text,
	"row_id" text
);
--> statement-breakpoint
CREATE TABLE "takeoff_exports" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "takeoff_exports_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"run_id" integer NOT NULL,
	"version" integer NOT NULL,
	"run_revision" integer NOT NULL,
	"s3_key" text NOT NULL,
	"filename" text NOT NULL,
	"unresolved_count" integer DEFAULT 0 NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "takeoff_issues" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "takeoff_issues_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"run_id" integer NOT NULL,
	"kind" text NOT NULL,
	"severity" text NOT NULL,
	"message" text NOT NULL,
	"sheet_id" integer,
	"row_id" text,
	"resolved" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "takeoff_rates" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "takeoff_rates_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"run_id" integer NOT NULL,
	"tab" text,
	"source_row" integer,
	"csi" text,
	"dwg" text,
	"description" text NOT NULL,
	"unit" text,
	"material_rate" numeric(14, 4),
	"labor_hours" numeric(14, 4),
	"reference_qty" numeric(14, 4),
	"is_placeholder" boolean DEFAULT false NOT NULL,
	"source_label" text NOT NULL,
	"imported_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "takeoff_rows" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" integer NOT NULL,
	"row_key" text NOT NULL,
	"tab" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"csi" text,
	"dwg" text,
	"details" text,
	"description" text NOT NULL,
	"manufacturer" text,
	"model" text,
	"spec" text,
	"floor" text,
	"unit" text DEFAULT 'EA' NOT NULL,
	"qty" numeric(14, 4),
	"qty_basis" text NOT NULL,
	"calc" text,
	"calc_text" text,
	"material_rate" numeric(14, 4),
	"labor_hours" numeric(14, 4),
	"rate_source" text,
	"rate_status" text DEFAULT 'unmatched' NOT NULL,
	"rate_candidates" text DEFAULT '[]' NOT NULL,
	"reference_qty" numeric(14, 4),
	"assumptions" text,
	"review_reasons" text DEFAULT '[]' NOT NULL,
	"review_status" text DEFAULT 'proposed' NOT NULL,
	"merged_into" text,
	"original" text NOT NULL,
	"sheet_row_id" text,
	"change_kind" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "takeoff_runs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "takeoff_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"project_id" integer NOT NULL,
	"base_run_id" integer,
	"status" text DEFAULT 'queued' NOT NULL,
	"disciplines" text DEFAULT '[]' NOT NULL,
	"drawing_file_ids" text DEFAULT '[]' NOT NULL,
	"template_file_id" integer,
	"rate_source" text DEFAULT 'none' NOT NULL,
	"template_summary" text,
	"parser_version" text NOT NULL,
	"model" text,
	"labor_rate" numeric,
	"adjustments" text DEFAULT '[]' NOT NULL,
	"error" text,
	"revision" integer DEFAULT 0 NOT NULL,
	"applied_at" timestamp,
	"applied_sheet_revision" integer,
	"owner_key" text,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"heartbeat_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "takeoff_sheets" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "takeoff_sheets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"run_id" integer NOT NULL,
	"file_id" integer NOT NULL,
	"file_hash" text NOT NULL,
	"page_number" integer NOT NULL,
	"sheet_label" text,
	"sheet_key" text,
	"title" text,
	"discipline" text,
	"kind" text,
	"floor" text,
	"revision" text,
	"revision_date" text,
	"scale_text" text,
	"scale_none" boolean DEFAULT false NOT NULL,
	"width_pt" numeric,
	"height_pt" numeric,
	"orientation" text,
	"contents" text DEFAULT '[]' NOT NULL,
	"references" text DEFAULT '[]' NOT NULL,
	"index_status" text DEFAULT 'pending' NOT NULL,
	"legend_status" text DEFAULT 'pending' NOT NULL,
	"plan_status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"from_cache" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "takeoff_symbols" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "takeoff_symbols_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"run_id" integer NOT NULL,
	"sheet_id" integer,
	"tag" text NOT NULL,
	"symbol_key" text NOT NULL,
	"description" text NOT NULL,
	"discipline" text NOT NULL,
	"category" text,
	"manufacturer" text,
	"model" text,
	"rating" text,
	"mounting" text,
	"condition" text DEFAULT 'new' NOT NULL,
	"variant" text,
	"notes" text,
	"source_kind" text
);
--> statement-breakpoint
ALTER TABLE "line_items" ALTER COLUMN "qty" SET DATA TYPE numeric(14, 4);--> statement-breakpoint
ALTER TABLE "line_items" ALTER COLUMN "qty" SET DEFAULT 1;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "purpose" text;--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "unit" text;--> statement-breakpoint
ALTER TABLE "takeoff_corrections" ADD CONSTRAINT "takeoff_corrections_run_id_takeoff_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."takeoff_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeoff_detections" ADD CONSTRAINT "takeoff_detections_run_id_takeoff_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."takeoff_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeoff_detections" ADD CONSTRAINT "takeoff_detections_sheet_id_takeoff_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "public"."takeoff_sheets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeoff_exports" ADD CONSTRAINT "takeoff_exports_run_id_takeoff_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."takeoff_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeoff_issues" ADD CONSTRAINT "takeoff_issues_run_id_takeoff_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."takeoff_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeoff_rates" ADD CONSTRAINT "takeoff_rates_run_id_takeoff_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."takeoff_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeoff_rows" ADD CONSTRAINT "takeoff_rows_run_id_takeoff_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."takeoff_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeoff_runs" ADD CONSTRAINT "takeoff_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeoff_runs" ADD CONSTRAINT "takeoff_runs_template_file_id_files_id_fk" FOREIGN KEY ("template_file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeoff_sheets" ADD CONSTRAINT "takeoff_sheets_run_id_takeoff_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."takeoff_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeoff_sheets" ADD CONSTRAINT "takeoff_sheets_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeoff_symbols" ADD CONSTRAINT "takeoff_symbols_run_id_takeoff_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."takeoff_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeoff_symbols" ADD CONSTRAINT "takeoff_symbols_sheet_id_takeoff_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "public"."takeoff_sheets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "takeoff_cache_key_idx" ON "takeoff_cache" USING btree ("cache_key");--> statement-breakpoint
CREATE UNIQUE INDEX "takeoff_sheets_page_idx" ON "takeoff_sheets" USING btree ("run_id","file_id","page_number");