ALTER TABLE "quick_quote_drafts" ADD COLUMN "project_id" integer;--> statement-breakpoint
ALTER TABLE "quick_quote_drafts" ADD COLUMN "quote_id" integer;--> statement-breakpoint
ALTER TABLE "quick_quote_drafts" ADD COLUMN "generation_status" text DEFAULT 'idle' NOT NULL;--> statement-breakpoint
ALTER TABLE "quick_quote_drafts" ADD COLUMN "generation_started_at" timestamp;--> statement-breakpoint
ALTER TABLE "quick_quote_drafts" ADD COLUMN "wording_source" text;--> statement-breakpoint
ALTER TABLE "quick_quote_drafts" ADD COLUMN "generated_at" timestamp;--> statement-breakpoint
ALTER TABLE "quick_quote_drafts" ADD CONSTRAINT "quick_quote_drafts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quick_quote_drafts" ADD CONSTRAINT "quick_quote_drafts_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE set null ON UPDATE no action;