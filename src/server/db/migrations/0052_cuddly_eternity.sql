ALTER TABLE "takeoff_runs" ADD COLUMN "error_detail" text;--> statement-breakpoint
ALTER TABLE "takeoff_runs" ADD COLUMN "diagnostics" text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "takeoff_sheets" ADD COLUMN "error_detail" text;--> statement-breakpoint
ALTER TABLE "takeoff_sheets" ADD COLUMN "provenance" text DEFAULT '{}' NOT NULL;