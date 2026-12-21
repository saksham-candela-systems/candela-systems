CREATE TABLE "takeoff_line_edits" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "takeoff_line_edits_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"takeoff_id" integer NOT NULL,
	"line_id" text NOT NULL,
	"field" text NOT NULL,
	"expression" text NOT NULL,
	"value" numeric,
	"prev_expression" text,
	"prev_value" numeric,
	"actor" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "takeoff_line_edits" ADD CONSTRAINT "takeoff_line_edits_takeoff_id_lighting_takeoffs_id_fk" FOREIGN KEY ("takeoff_id") REFERENCES "public"."lighting_takeoffs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "takeoff_line_edits_takeoff_idx" ON "takeoff_line_edits" USING btree ("takeoff_id","line_id");