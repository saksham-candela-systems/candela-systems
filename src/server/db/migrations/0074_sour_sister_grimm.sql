ALTER TABLE "lighting_takeoffs" ADD COLUMN "ai_calls" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "lighting_takeoffs" ADD COLUMN "ai_call_limit" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "lighting_takeoffs" ADD COLUMN "ai_deadline_ms" integer DEFAULT 300000 NOT NULL;--> statement-breakpoint
ALTER TABLE "lighting_takeoffs" ADD COLUMN "ai_started_at" timestamp;