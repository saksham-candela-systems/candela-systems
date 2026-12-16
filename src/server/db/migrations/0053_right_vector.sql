ALTER TABLE "takeoff_rows" ADD COLUMN "fixture_type" text;--> statement-breakpoint
ALTER TABLE "takeoff_rows" ADD COLUMN "item_kind" text DEFAULT 'equipment' NOT NULL;--> statement-breakpoint
ALTER TABLE "takeoff_runs" ADD COLUMN "document_read_key" text;--> statement-breakpoint
ALTER TABLE "takeoff_runs" ADD CONSTRAINT "takeoff_runs_document_read_key_unique" UNIQUE("document_read_key");