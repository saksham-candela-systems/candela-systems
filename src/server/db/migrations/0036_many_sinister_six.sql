ALTER TABLE "quotes" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "outcome_reason" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "decided_at" timestamp;--> statement-breakpoint
CREATE INDEX "quotes_decided_at_idx" ON "quotes" USING btree ("decided_at") WHERE decided_at is not null;