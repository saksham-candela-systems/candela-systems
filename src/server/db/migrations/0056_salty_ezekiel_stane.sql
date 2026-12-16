CREATE TABLE "rate_catalogue" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rate_catalogue_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"item_code" text NOT NULL,
	"source_id" integer NOT NULL,
	"section" text,
	"description" text NOT NULL,
	"unit" text,
	"original_unit" text,
	"units_in_basis" numeric,
	"material_rate" numeric,
	"labor_hours" numeric,
	"labor_dollars" numeric,
	"direct_rate" numeric,
	"edition_year" integer,
	"rate_type" text,
	"rate_class" text,
	"crew_code" text,
	"page_ref" text,
	"assumptions" text,
	"source_audit" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "rate_catalogue_item_code_unique" UNIQUE("item_code")
);
--> statement-breakpoint
CREATE TABLE "rate_crosswalk" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rate_crosswalk_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"project_id" integer,
	"takeoff_row_id" text,
	"sample_description" text,
	"catalogue_item_id" integer NOT NULL,
	"match_class" text DEFAULT 'unreviewed' NOT NULL,
	"note" text,
	"reviewed_by" text,
	"reviewed_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "rate_sources" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rate_sources_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"title" text NOT NULL,
	"edition_year" integer,
	"rate_type" text DEFAULT 'sample' NOT NULL,
	"file_name" text,
	"notes" text,
	CONSTRAINT "rate_sources_code_unique" UNIQUE("code")
);
--> statement-breakpoint
ALTER TABLE "rate_catalogue" ADD CONSTRAINT "rate_catalogue_source_id_rate_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."rate_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_crosswalk" ADD CONSTRAINT "rate_crosswalk_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_crosswalk" ADD CONSTRAINT "rate_crosswalk_catalogue_item_id_rate_catalogue_id_fk" FOREIGN KEY ("catalogue_item_id") REFERENCES "public"."rate_catalogue"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rate_catalogue_source_idx" ON "rate_catalogue" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "rate_catalogue_section_idx" ON "rate_catalogue" USING btree ("section");--> statement-breakpoint
CREATE INDEX "rate_catalogue_description_fts_idx" ON "rate_catalogue" USING gin (to_tsvector('english', "description"));