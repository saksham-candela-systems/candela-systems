CREATE TABLE "estimate_snapshots" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "estimate_snapshots_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"project_id" integer NOT NULL,
	"takeoff_id" integer NOT NULL,
	"label" text NOT NULL,
	"lines" text NOT NULL,
	"settings" text NOT NULL,
	"config" text NOT NULL,
	"trace" text,
	"calc_version" text NOT NULL,
	"cost_book_ref" text,
	"base_bid" numeric,
	"created_by_key" text,
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "estimate_snapshots" ADD CONSTRAINT "estimate_snapshots_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "estimate_snapshots_project_idx" ON "estimate_snapshots" USING btree ("project_id","created_at");