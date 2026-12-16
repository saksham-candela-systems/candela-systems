CREATE TABLE "quote_snapshots" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "quote_snapshots_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"quote_id" integer NOT NULL,
	"version" integer NOT NULL,
	"label" text,
	"material_total" numeric DEFAULT '0' NOT NULL,
	"labor_total" numeric DEFAULT '0' NOT NULL,
	"recycling_total" numeric DEFAULT '0' NOT NULL,
	"equipment_total" numeric DEFAULT '0' NOT NULL,
	"grand_total" numeric DEFAULT '0' NOT NULL,
	"net" numeric DEFAULT '0' NOT NULL,
	"deposit" numeric DEFAULT '0' NOT NULL,
	"line_items_json" text DEFAULT '[]' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pricing_settings" ADD COLUMN "company_name" text DEFAULT 'Imperial Lighting' NOT NULL;--> statement-breakpoint
ALTER TABLE "pricing_settings" ADD COLUMN "company_tagline" text DEFAULT 'Commercial LED Retrofit Specialists' NOT NULL;--> statement-breakpoint
ALTER TABLE "pricing_settings" ADD COLUMN "company_area" text DEFAULT 'Chicago Metropolitan Area' NOT NULL;--> statement-breakpoint
ALTER TABLE "pricing_settings" ADD COLUMN "company_license" text DEFAULT 'EC.0001234' NOT NULL;--> statement-breakpoint
ALTER TABLE "pricing_settings" ADD COLUMN "company_phone" text DEFAULT '(312) 555-0100' NOT NULL;--> statement-breakpoint
ALTER TABLE "pricing_settings" ADD COLUMN "company_email" text DEFAULT 'estimating@imperiallighting.com' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "margin_target_pct" numeric;--> statement-breakpoint
ALTER TABLE "quote_snapshots" ADD CONSTRAINT "quote_snapshots_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE no action ON UPDATE no action;