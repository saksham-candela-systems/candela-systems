ALTER TABLE "line_items" ADD COLUMN "csi" text;--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "dwg" text;--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "details" text;--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "calc_text" text;--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "unit_hours" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "rate_source" text;--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "rate_status" text;--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "tab" text;--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "section_path" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "estimate_markups" text DEFAULT '[]' NOT NULL;