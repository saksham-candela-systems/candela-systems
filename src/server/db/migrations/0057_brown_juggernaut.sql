ALTER TABLE "rate_crosswalk" DROP CONSTRAINT "rate_crosswalk_project_id_projects_id_fk";
--> statement-breakpoint
ALTER TABLE "rate_crosswalk" ADD CONSTRAINT "rate_crosswalk_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;