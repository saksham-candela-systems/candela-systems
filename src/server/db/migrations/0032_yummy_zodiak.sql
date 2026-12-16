ALTER TABLE "lumen_messages" DROP CONSTRAINT IF EXISTS "lumen_messages_project_id_projects_id_fk";
--> statement-breakpoint
ALTER TABLE "lumen_messages" ADD CONSTRAINT "lumen_messages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;