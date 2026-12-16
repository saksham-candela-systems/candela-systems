-- Add scope_text and terms_text columns to quotes table.
-- Applied 2026-07-14.
ALTER TABLE "quotes" ADD COLUMN IF NOT EXISTS "scope_text" text;
--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN IF NOT EXISTS "terms_text" text;
