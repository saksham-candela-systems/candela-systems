CREATE TABLE "company_default_versions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "company_default_versions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"workspace_key" text DEFAULT 'default' NOT NULL,
	"version" integer NOT NULL,
	"values" text NOT NULL,
	"source" text NOT NULL,
	"reason" text NOT NULL,
	"request_id" text NOT NULL,
	"actor_key" text,
	"actor_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "company_knowledge_items" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "company_knowledge_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"import_id" integer NOT NULL,
	"external_id" text NOT NULL,
	"position" integer NOT NULL,
	"section_id" text NOT NULL,
	"section_title" text NOT NULL,
	"section_intro" text NOT NULL,
	"title" text NOT NULL,
	"learned" text NOT NULL,
	"quote" text NOT NULL,
	"source" text NOT NULL,
	"call_date" text,
	"timecode" text,
	"settings_keys" text DEFAULT '[]' NOT NULL,
	"lumen_where" text,
	"lumen_status" text NOT NULL,
	"lumen_used" text NOT NULL,
	"raw" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "company_practices" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "company_practices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"knowledge_external_id" text NOT NULL,
	"version" integer NOT NULL,
	"status" text NOT NULL,
	"verification_scope" text NOT NULL,
	"location" text NOT NULL,
	"explanation" text NOT NULL,
	"link_path" text,
	"effective_date" text NOT NULL,
	"owner" text,
	"reviewer" text,
	"reason" text NOT NULL,
	"request_id" text NOT NULL,
	"actor_key" text,
	"actor_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "company_source_imports" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "company_source_imports_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"source_name" text NOT NULL,
	"sha256" text NOT NULL,
	"byte_length" integer NOT NULL,
	"raw" text NOT NULL,
	"result" text DEFAULT '{}' NOT NULL,
	"actor_key" text,
	"actor_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_supplier_preferences" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "vendor_supplier_preferences_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"workspace_key" text DEFAULT 'default' NOT NULL,
	"supplier_id" integer NOT NULL,
	"package_type" text NOT NULL,
	"rank" integer NOT NULL,
	"note" text,
	"origin" text DEFAULT 'user' NOT NULL,
	"external_id" text,
	"source_raw" text,
	"user_edited" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vendor_suppliers" ADD COLUMN "origin" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "vendor_suppliers" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "vendor_suppliers" ADD COLUMN "source_raw" text;--> statement-breakpoint
ALTER TABLE "company_knowledge_items" ADD CONSTRAINT "company_knowledge_items_import_id_company_source_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."company_source_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_supplier_preferences" ADD CONSTRAINT "vendor_supplier_preferences_supplier_id_vendor_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."vendor_suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "company_default_versions_ver_idx" ON "company_default_versions" USING btree ("workspace_key","version");--> statement-breakpoint
CREATE UNIQUE INDEX "company_default_versions_req_idx" ON "company_default_versions" USING btree ("request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "company_knowledge_items_ext_idx" ON "company_knowledge_items" USING btree ("import_id","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "company_practices_ver_idx" ON "company_practices" USING btree ("knowledge_external_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "company_practices_req_idx" ON "company_practices" USING btree ("request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "company_source_imports_sha_idx" ON "company_source_imports" USING btree ("kind","sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_supplier_prefs_idx" ON "vendor_supplier_preferences" USING btree ("workspace_key","package_type","supplier_id");