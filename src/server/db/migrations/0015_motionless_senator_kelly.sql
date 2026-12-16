CREATE TABLE "project_drafts" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "project_drafts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"owner_key" text NOT NULL,
	"owner_name" text,
	"title" text DEFAULT 'Untitled draft' NOT NULL,
	"customer" text,
	"line_item_count" integer DEFAULT 0 NOT NULL,
	"payload" text NOT NULL,
	"payload_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
