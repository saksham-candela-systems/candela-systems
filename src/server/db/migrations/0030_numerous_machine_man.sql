ALTER TABLE "projects" ADD COLUMN "energy_rate_per_kwh" numeric;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "annual_operating_hours" integer;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "incentive_per_watt" numeric;