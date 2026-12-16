ALTER TABLE "line_items" ADD COLUMN "labor_minutes_per_fixture" integer;--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "misc_cost_per" numeric;--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "material_markup_pct" numeric;--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "incentive_per_fixture" numeric;--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "custom_fields" text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "internal_labor_rate" numeric;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "material_supply_mode" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "incentives_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "incentive_amount" numeric;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "incentive_program_name" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "equipment_budget" numeric;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "equipment_budget_notes" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "dumpster_budget" numeric;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "dumpster_budget_notes" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "sample_budget" numeric;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "sample_budget_notes" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "misc_costs_budget" numeric;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "misc_costs_notes" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "additional_items" text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "custom_columns" text DEFAULT '[]' NOT NULL;