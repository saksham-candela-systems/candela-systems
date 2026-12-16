ALTER TABLE "projects" ADD COLUMN "building_unit" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "postal_code" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "country" text DEFAULT 'United States';