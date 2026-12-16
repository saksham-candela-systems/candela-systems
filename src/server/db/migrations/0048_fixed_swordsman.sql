ALTER TABLE "line_items" ADD COLUMN "tax_choice" text;--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "tax_rate_pct" numeric;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "tax_mode" text DEFAULT 'project' NOT NULL;