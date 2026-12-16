CREATE TABLE "quick_quote_drafts" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "quick_quote_drafts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"owner_key" text NOT NULL,
	"owner_name" text,
	"client_request_id" text NOT NULL,
	"title" text DEFAULT 'Untitled Quick Quote' NOT NULL,
	"status" text DEFAULT 'incomplete' NOT NULL,
	"request" text NOT NULL,
	"payload" text NOT NULL,
	"payload_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "quick_quote_drafts_owner_client_idx" ON "quick_quote_drafts" USING btree ("owner_key","client_request_id");--> statement-breakpoint
CREATE INDEX "quick_quote_drafts_owner_updated_idx" ON "quick_quote_drafts" USING btree ("owner_key","updated_at");