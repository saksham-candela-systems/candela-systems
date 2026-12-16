ALTER TABLE "pricing_settings" ALTER COLUMN "company_phone" SET DEFAULT '(773) 794-1150';--> statement-breakpoint
ALTER TABLE "pricing_settings" ADD COLUMN "company_address_line1" text DEFAULT '4555 N. Elston Avenue' NOT NULL;--> statement-breakpoint
ALTER TABLE "pricing_settings" ADD COLUMN "company_address_line2" text DEFAULT 'Chicago, IL 60630' NOT NULL;--> statement-breakpoint
ALTER TABLE "pricing_settings" ADD COLUMN "company_website" text DEFAULT 'www.imperiallighting.com' NOT NULL;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "estimator_email" text;