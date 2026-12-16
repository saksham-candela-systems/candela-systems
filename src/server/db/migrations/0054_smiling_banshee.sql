ALTER TABLE "takeoff_runs" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "draft_id" integer;--> statement-breakpoint
ALTER TABLE "takeoff_runs" ADD COLUMN "draft_id" integer;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_draft_id_project_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."project_drafts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takeoff_runs" ADD CONSTRAINT "takeoff_runs_draft_id_project_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."project_drafts"("id") ON DELETE cascade ON UPDATE no action;