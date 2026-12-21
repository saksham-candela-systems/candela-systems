ALTER TABLE "background_jobs" ADD COLUMN "progress_at" timestamp;--> statement-breakpoint
ALTER TABLE "lighting_takeoffs" ADD COLUMN "resume_status" text;--> statement-breakpoint
ALTER TABLE "lighting_takeoffs" ADD COLUMN "progress" text;