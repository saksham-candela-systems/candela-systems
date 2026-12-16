CREATE TABLE "lumen_draft_attachments" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_key" text NOT NULL,
	"creation_request_id" text NOT NULL,
	"intake_id" integer,
	"project_id" integer,
	"s3_key" text NOT NULL,
	"filename" text NOT NULL,
	"mime_type" text NOT NULL,
	"size" integer NOT NULL,
	"sha256" text NOT NULL,
	"status" text DEFAULT 'uploaded' NOT NULL,
	"error" text,
	"parser_version" text,
	"reading" text,
	"removed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quote_draft_states" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "quote_draft_states_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"project_id" integer NOT NULL,
	"quote_id" integer NOT NULL,
	"intake_id" integer,
	"creation_request_id" text NOT NULL,
	"owner_key" text NOT NULL,
	"original_request" text NOT NULL,
	"issues" text DEFAULT '[]' NOT NULL,
	"asked_issue_ids" text DEFAULT '[]' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"intro_seeded_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "quick_quote_drafts" ADD COLUMN "stage" text;--> statement-breakpoint
ALTER TABLE "quick_quote_drafts" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "quick_quote_drafts" ADD COLUMN "claim_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "lumen_draft_attachments" ADD CONSTRAINT "lumen_draft_attachments_intake_id_quick_quote_drafts_id_fk" FOREIGN KEY ("intake_id") REFERENCES "public"."quick_quote_drafts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lumen_draft_attachments" ADD CONSTRAINT "lumen_draft_attachments_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_draft_states" ADD CONSTRAINT "quote_draft_states_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_draft_states" ADD CONSTRAINT "quote_draft_states_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_draft_states" ADD CONSTRAINT "quote_draft_states_intake_id_quick_quote_drafts_id_fk" FOREIGN KEY ("intake_id") REFERENCES "public"."quick_quote_drafts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lumen_draft_attachments_s3_key_idx" ON "lumen_draft_attachments" USING btree ("s3_key");--> statement-breakpoint
CREATE INDEX "lumen_draft_attachments_owner_request_idx" ON "lumen_draft_attachments" USING btree ("owner_key","creation_request_id");--> statement-breakpoint
CREATE INDEX "lumen_draft_attachments_cache_idx" ON "lumen_draft_attachments" USING btree ("owner_key","sha256","parser_version");--> statement-breakpoint
CREATE INDEX "lumen_draft_attachments_project_idx" ON "lumen_draft_attachments" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_draft_states_project_idx" ON "quote_draft_states" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_draft_states_quote_idx" ON "quote_draft_states" USING btree ("quote_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_draft_states_intake_idx" ON "quote_draft_states" USING btree ("intake_id");