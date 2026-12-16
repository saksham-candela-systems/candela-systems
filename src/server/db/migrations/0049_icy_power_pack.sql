ALTER TABLE "pricing_settings" ALTER COLUMN "company_name" SET DEFAULT 'Candela Systems';--> statement-breakpoint
ALTER TABLE "pricing_settings" ALTER COLUMN "company_email" SET DEFAULT 'estimating@candelasystems.com';--> statement-breakpoint
ALTER TABLE "pricing_settings" ALTER COLUMN "company_website" SET DEFAULT 'www.candelasystems.com';--> statement-breakpoint
UPDATE "pricing_settings" SET "company_name" = 'Candela Systems' WHERE "company_name" = 'Imperial Lighting';--> statement-breakpoint
UPDATE "pricing_settings" SET "company_email" = replace("company_email", 'imperiallighting.com', 'candelasystems.com') WHERE "company_email" LIKE '%imperiallighting.com%';--> statement-breakpoint
UPDATE "pricing_settings" SET "company_website" = replace("company_website", 'imperiallighting.com', 'candelasystems.com') WHERE "company_website" LIKE '%imperiallighting.com%';
