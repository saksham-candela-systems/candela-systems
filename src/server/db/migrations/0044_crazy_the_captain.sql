CREATE TABLE "http_logs" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"workspace_id" text DEFAULT '' NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"log_date" date NOT NULL,
	"method" text NOT NULL,
	"url" text NOT NULL,
	"request_headers" text DEFAULT '{}' NOT NULL,
	"request_body" text,
	"request_body_truncated" boolean DEFAULT false NOT NULL,
	"response_status" integer,
	"response_headers" text,
	"response_body" text,
	"response_body_truncated" boolean DEFAULT false NOT NULL,
	"duration_ms" integer NOT NULL,
	"error_type" text,
	"error_message" text,
	"ref_id" text,
	"module" text,
	"correlation_id" text
);
--> statement-breakpoint
CREATE INDEX "http_logs_started_at_idx" ON "http_logs" USING btree ("started_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "http_logs_ref_started_idx" ON "http_logs" USING btree ("ref_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "http_logs_module_started_idx" ON "http_logs" USING btree ("module","started_at" DESC NULLS LAST);