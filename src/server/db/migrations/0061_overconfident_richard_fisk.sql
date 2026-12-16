ALTER TABLE "takeoff_rows" ADD COLUMN "building" text;--> statement-breakpoint
ALTER TABLE "takeoff_runs" ADD COLUMN "decisions" text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "takeoff_sheets" ADD COLUMN "building" text;--> statement-breakpoint
ALTER TABLE "takeoff_sheets" ADD COLUMN "building_evidence" text;--> statement-breakpoint
ALTER TABLE "takeoff_sheets" ADD COLUMN "drawing_number_field" text;--> statement-breakpoint
ALTER TABLE "takeoff_sheets" ADD COLUMN "issue_block_text" text;--> statement-breakpoint
ALTER TABLE "takeoff_sheets" ADD COLUMN "identity_version" integer;