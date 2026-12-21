ALTER TABLE "vendor_events" ADD COLUMN "result" text;--> statement-breakpoint
ALTER TABLE "vendor_packages" ADD COLUMN "disposition" text;--> statement-breakpoint
ALTER TABLE "vendor_quotes" ADD COLUMN "scope_fingerprints" text;--> statement-breakpoint
ALTER TABLE "vendor_quotes" ADD COLUMN "scope_confirmation" text;--> statement-breakpoint
ALTER TABLE "vendor_rfqs" ADD COLUMN "request_id" text;--> statement-breakpoint
ALTER TABLE "vendor_rfqs" ADD COLUMN "file_name" text;--> statement-breakpoint
ALTER TABLE "vendor_rfqs" ADD COLUMN "file_base64" text;--> statement-breakpoint
ALTER TABLE "vendor_rfqs" ADD COLUMN "generated_at" text;--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_rfqs_project_version_idx" ON "vendor_rfqs" USING btree ("project_id","version");