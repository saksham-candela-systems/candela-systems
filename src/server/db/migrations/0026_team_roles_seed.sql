INSERT INTO "team_roles" ("slug", "name", "description", "permissions", "is_system")
VALUES
  (
    'admin',
    'Admin',
    'Full access, including managing the team and workspace settings.',
    '["team.view","team.manage","drafts.view_all","quotes.approve","projects.delete","settings.manage","prompts.manage"]',
    true
  ),
  (
    'estimator',
    'Estimator',
    'Builds and edits quotes, and flags them for approval.',
    '["team.view","projects.delete"]',
    true
  ),
  (
    'viewer',
    'Viewer',
    'Read-only access to projects and quotes.',
    '["team.view"]',
    true
  )
ON CONFLICT ("slug") DO NOTHING
