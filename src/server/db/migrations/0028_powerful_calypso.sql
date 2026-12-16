ALTER TABLE "line_items" ALTER COLUMN "labor_minutes_per_fixture" SET DATA TYPE numeric(12, 4);--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "sheet_row_id" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "sheet_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "projected_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "sheet_reconciled_at" timestamp;