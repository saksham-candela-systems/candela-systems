CREATE TABLE "cell_inputs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cell_inputs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"project_id" integer,
	"entity_table" text NOT NULL,
	"row_id" text NOT NULL,
	"field" text NOT NULL,
	"raw_text" text NOT NULL,
	"evaluated_value" numeric,
	"unit" text NOT NULL,
	"lang_version" integer NOT NULL,
	"updated_by_key" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "change_events" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "change_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"project_id" integer,
	"scope_key" text NOT NULL,
	"entity_table" text NOT NULL,
	"row_id" text NOT NULL,
	"row_label" text,
	"field" text,
	"operation" text NOT NULL,
	"before_raw" text,
	"after_raw" text,
	"before_value" text,
	"after_value" text,
	"unit" text,
	"actor_kind" text NOT NULL,
	"actor_id" text,
	"actor_name" text,
	"actor_email" text,
	"source_ref" text,
	"source_revision" integer,
	"batch_id" text NOT NULL,
	"request_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "edit_revisions" (
	"entity_table" text NOT NULL,
	"row_id" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "cell_inputs_cell_uq" ON "cell_inputs" USING btree ("entity_table","row_id","field");--> statement-breakpoint
CREATE INDEX "change_events_scope_idx" ON "change_events" USING btree ("scope_key","created_at");--> statement-breakpoint
CREATE INDEX "change_events_row_idx" ON "change_events" USING btree ("entity_table","row_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "change_events_request_uq" ON "change_events" USING btree ("request_id","entity_table","row_id","field");--> statement-breakpoint
CREATE UNIQUE INDEX "edit_revisions_row_uq" ON "edit_revisions" USING btree ("entity_table","row_id");