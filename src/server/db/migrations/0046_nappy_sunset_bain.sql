ALTER TABLE "quote_draft_states" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "quote_draft_states" ALTER COLUMN "quote_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "lumen_draft_attachments" ADD COLUMN "draft_id" integer;--> statement-breakpoint
ALTER TABLE "project_drafts" ADD COLUMN "lumen_request_key" text;--> statement-breakpoint
ALTER TABLE "quote_draft_states" ADD COLUMN "target_kind" text DEFAULT 'quote' NOT NULL;--> statement-breakpoint
ALTER TABLE "quote_draft_states" ADD COLUMN "draft_id" integer;--> statement-breakpoint
ALTER TABLE "quote_draft_states" ADD COLUMN "context" text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "quote_draft_states" ADD COLUMN "attachment_outcomes" text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "lumen_draft_attachments" ADD CONSTRAINT "lumen_draft_attachments_draft_id_project_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."project_drafts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_draft_states" ADD CONSTRAINT "quote_draft_states_draft_id_project_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."project_drafts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lumen_draft_attachments_draft_idx" ON "lumen_draft_attachments" USING btree ("draft_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_draft_states_draft_idx" ON "quote_draft_states" USING btree ("draft_id");--> statement-breakpoint
ALTER TABLE "project_drafts" ADD CONSTRAINT "project_drafts_lumen_request_key_unique" UNIQUE("lumen_request_key");--> statement-breakpoint
ALTER TABLE "quote_draft_states" ADD CONSTRAINT "quote_draft_states_target_check" CHECK (("quote_draft_states"."target_kind" = 'form_draft' AND "quote_draft_states"."draft_id" IS NOT NULL) OR ("quote_draft_states"."target_kind" = 'quote' AND "quote_draft_states"."project_id" IS NOT NULL AND "quote_draft_states"."quote_id" IS NOT NULL));