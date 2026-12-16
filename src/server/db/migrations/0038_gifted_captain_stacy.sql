CREATE TABLE "demo_seed_runs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "demo_seed_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"project_ids" text DEFAULT '[]' NOT NULL,
	"draft_ids" text DEFAULT '[]' NOT NULL
);
