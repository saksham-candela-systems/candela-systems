ALTER TABLE "lumen_messages" ALTER COLUMN "quote_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "lumen_messages" ADD COLUMN "surface" text DEFAULT 'proposal' NOT NULL;--> statement-breakpoint
ALTER TABLE "lumen_messages" ADD COLUMN "project_id" integer;--> statement-breakpoint
ALTER TABLE "lumen_messages" ADD COLUMN "draft_id" integer;--> statement-breakpoint
ALTER TABLE "lumen_messages" ADD CONSTRAINT "lumen_messages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;