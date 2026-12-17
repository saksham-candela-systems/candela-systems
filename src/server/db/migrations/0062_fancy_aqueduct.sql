CREATE TABLE "background_jobs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "background_jobs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"target_id" integer NOT NULL,
	"project_id" integer,
	"idempotency_key" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"lease_owner" text,
	"lease_until" timestamp,
	"heartbeat_at" timestamp,
	"steps_done" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_run_at" timestamp DEFAULT now() NOT NULL,
	"last_message" text,
	"last_error" text,
	"error_kind" text,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "background_jobs_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "cost_book_company_rates" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cost_book_company_rates_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"set_id" integer NOT NULL,
	"rate_key" text NOT NULL,
	"version" integer NOT NULL,
	"seed_entry_id" integer,
	"seed_key" text,
	"description" text NOT NULL,
	"unit_normalized" text NOT NULL,
	"system" text NOT NULL,
	"action" text NOT NULL,
	"family" text NOT NULL,
	"size_label" text,
	"size_kind" text,
	"size_order" numeric,
	"material" numeric,
	"labor_hours" numeric,
	"project_id" integer,
	"author" text NOT NULL,
	"effective_date" text NOT NULL,
	"reason" text NOT NULL,
	"from_line" text,
	"superseded_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cost_book_entries" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cost_book_entries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"set_id" integer NOT NULL,
	"key" text NOT NULL,
	"family" text NOT NULL,
	"trade" text NOT NULL,
	"csi" text,
	"description" text NOT NULL,
	"unit" text NOT NULL,
	"unit_normalized" text NOT NULL,
	"material" numeric,
	"labor_hours" numeric,
	"package" text,
	"budget_equipment" numeric,
	"source" text,
	"notes" text,
	"system" text NOT NULL,
	"action" text NOT NULL,
	"size_label" text,
	"size_kind" text,
	"size_order" numeric,
	"source_row" integer NOT NULL,
	"raw" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cost_book_sets" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cost_book_sets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"title" text NOT NULL,
	"label" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"source_file_name" text,
	"source_sha256" text,
	"row_count" integer DEFAULT 0 NOT NULL,
	"imported_by" text,
	"imported_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "cost_book_sets_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "project_cost_books" (
	"project_id" integer PRIMARY KEY NOT NULL,
	"set_id" integer NOT NULL,
	"wage_per_hour" numeric,
	"selected_by" text,
	"selected_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cost_book_company_rates" ADD CONSTRAINT "cost_book_company_rates_set_id_cost_book_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."cost_book_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_book_company_rates" ADD CONSTRAINT "cost_book_company_rates_seed_entry_id_cost_book_entries_id_fk" FOREIGN KEY ("seed_entry_id") REFERENCES "public"."cost_book_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_book_company_rates" ADD CONSTRAINT "cost_book_company_rates_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_book_entries" ADD CONSTRAINT "cost_book_entries_set_id_cost_book_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."cost_book_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_cost_books" ADD CONSTRAINT "project_cost_books_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_cost_books" ADD CONSTRAINT "project_cost_books_set_id_cost_book_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."cost_book_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "background_jobs_ready_idx" ON "background_jobs" USING btree ("status","next_run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "cost_book_company_rates_key_version_idx" ON "cost_book_company_rates" USING btree ("set_id","rate_key","version");--> statement-breakpoint
CREATE UNIQUE INDEX "cost_book_entries_set_key_idx" ON "cost_book_entries" USING btree ("set_id","key");