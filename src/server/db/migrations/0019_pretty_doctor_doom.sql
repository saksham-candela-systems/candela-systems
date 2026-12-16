CREATE TABLE "ai_suggestions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ai_suggestions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"project_id" integer,
	"source" text DEFAULT 'intake_documents' NOT NULL,
	"document_type" text,
	"source_files" text DEFAULT '[]' NOT NULL,
	"suggestion" text NOT NULL,
	"clarifications" text DEFAULT '[]' NOT NULL,
	"decision" text DEFAULT 'pending' NOT NULL,
	"final_value" text,
	"user_name" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"decided_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;