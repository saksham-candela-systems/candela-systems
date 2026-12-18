CREATE TABLE "vendor_coverage_locks" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "vendor_coverage_locks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"project_id" integer NOT NULL,
	"lock_key" text NOT NULL,
	"quote_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_events" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "vendor_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"request_id" text NOT NULL,
	"project_id" integer,
	"package_id" integer,
	"quote_id" integer,
	"supplier_id" integer,
	"action" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"reason" text,
	"payload" text,
	"actor_key" text,
	"actor_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_package_suppliers" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "vendor_package_suppliers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"package_id" integer NOT NULL,
	"supplier_id" integer,
	"custom_name" text,
	"role" text NOT NULL,
	"created_by_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_packages" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "vendor_packages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"project_id" integer NOT NULL,
	"package_type" text NOT NULL,
	"label" text NOT NULL,
	"csi" text NOT NULL,
	"csi_title" text,
	"csi_source" text DEFAULT 'suggested' NOT NULL,
	"buildings" text DEFAULT '[]' NOT NULL,
	"scopes" text DEFAULT '[]' NOT NULL,
	"line_ids" text DEFAULT '[]' NOT NULL,
	"responsibility" text DEFAULT '{}' NOT NULL,
	"requirements" text,
	"lifecycle" text DEFAULT 'needs_quote' NOT NULL,
	"budget" text,
	"budget_exception" text,
	"small_fa" text,
	"resolutions" text DEFAULT '[]' NOT NULL,
	"fictional" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_by_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_project_settings" (
	"project_id" integer PRIMARY KEY NOT NULL,
	"legacy_subcontracts" text,
	"alternate_shared_costs" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"decided_by_key" text,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "vendor_quotes" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "vendor_quotes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"package_id" integer NOT NULL,
	"project_id" integer NOT NULL,
	"supplier_id" integer,
	"supplier_name" text NOT NULL,
	"contact" text,
	"quote_group" text NOT NULL,
	"revision_no" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"quote_number" text,
	"quote_date" text,
	"valid_until" text,
	"currency" text DEFAULT 'USD' NOT NULL,
	"amount" numeric,
	"amount_raw" text,
	"firm" boolean DEFAULT true NOT NULL,
	"normalization" text DEFAULT '{}' NOT NULL,
	"coverage" text DEFAULT '[]' NOT NULL,
	"allocations" text DEFAULT '[]' NOT NULL,
	"included" text,
	"excluded" text,
	"alternatives" text,
	"vendor_items" text DEFAULT '[]' NOT NULL,
	"evidence" text DEFAULT '[]' NOT NULL,
	"subcontract_treatment" text,
	"reviewer_key" text,
	"decision_reason" text,
	"decided_at" timestamp with time zone,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_by_key" text,
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_rfqs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "vendor_rfqs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"project_id" integer NOT NULL,
	"takeoff_id" integer,
	"package_ids" text NOT NULL,
	"version" integer NOT NULL,
	"draft" boolean NOT NULL,
	"scope_hash" text NOT NULL,
	"file_sha256" text NOT NULL,
	"rows" text NOT NULL,
	"created_by_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_suppliers" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "vendor_suppliers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"workspace_key" text DEFAULT 'default' NOT NULL,
	"name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"package_types" text DEFAULT '[]' NOT NULL,
	"contacts" text DEFAULT '[]' NOT NULL,
	"email" text,
	"phone" text,
	"address" text,
	"notes" text,
	"preferred_rank" integer,
	"fictional" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_by_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "estimate_snapshots" ADD COLUMN "vendor" text;--> statement-breakpoint
ALTER TABLE "estimate_snapshots" ADD COLUMN "request_id" text;--> statement-breakpoint
ALTER TABLE "vendor_coverage_locks" ADD CONSTRAINT "vendor_coverage_locks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_coverage_locks" ADD CONSTRAINT "vendor_coverage_locks_quote_id_vendor_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."vendor_quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_package_suppliers" ADD CONSTRAINT "vendor_package_suppliers_package_id_vendor_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."vendor_packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_package_suppliers" ADD CONSTRAINT "vendor_package_suppliers_supplier_id_vendor_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."vendor_suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_packages" ADD CONSTRAINT "vendor_packages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_project_settings" ADD CONSTRAINT "vendor_project_settings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_quotes" ADD CONSTRAINT "vendor_quotes_package_id_vendor_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."vendor_packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_quotes" ADD CONSTRAINT "vendor_quotes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_quotes" ADD CONSTRAINT "vendor_quotes_supplier_id_vendor_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."vendor_suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_rfqs" ADD CONSTRAINT "vendor_rfqs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_coverage_locks_key_idx" ON "vendor_coverage_locks" USING btree ("project_id","lock_key");--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_events_request_idx" ON "vendor_events" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "vendor_events_project_idx" ON "vendor_events" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "vendor_package_suppliers_pkg_idx" ON "vendor_package_suppliers" USING btree ("package_id");--> statement-breakpoint
CREATE INDEX "vendor_packages_project_idx" ON "vendor_packages" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "vendor_quotes_pkg_idx" ON "vendor_quotes" USING btree ("package_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_quotes_group_rev_idx" ON "vendor_quotes" USING btree ("quote_group","revision_no");--> statement-breakpoint
CREATE INDEX "vendor_rfqs_project_idx" ON "vendor_rfqs" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_suppliers_name_idx" ON "vendor_suppliers" USING btree ("workspace_key","normalized_name");