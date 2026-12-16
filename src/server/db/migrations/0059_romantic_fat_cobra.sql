CREATE TABLE "lighting_takeoff_pages" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "lighting_takeoff_pages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"takeoff_id" integer NOT NULL,
	"file_sha" text NOT NULL,
	"page" integer NOT NULL,
	"sheet" text,
	"kind" text,
	"record" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lighting_takeoffs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "lighting_takeoffs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"project_id" integer NOT NULL,
	"status" text DEFAULT 'uploading' NOT NULL,
	"files" text DEFAULT '[]' NOT NULL,
	"settings" text NOT NULL,
	"use_vision" boolean DEFAULT true NOT NULL,
	"result" text,
	"intake_log" text DEFAULT '[]' NOT NULL,
	"error" text,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lighting_takeoff_pages" ADD CONSTRAINT "lighting_takeoff_pages_takeoff_id_lighting_takeoffs_id_fk" FOREIGN KEY ("takeoff_id") REFERENCES "public"."lighting_takeoffs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lighting_takeoffs" ADD CONSTRAINT "lighting_takeoffs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lighting_takeoff_pages_idx" ON "lighting_takeoff_pages" USING btree ("takeoff_id","file_sha","page");