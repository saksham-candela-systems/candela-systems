-- Grants the three permissions added in this release to the roles that already
-- exist, so nobody's abilities disappear on an upgrade.
--
-- ## Why this migration has to exist at all
--
-- `team_roles.permissions` is a stored JSON array, not a computed one. Adding
-- an id to the catalogue in `@/lib/teamPermissions` therefore does **nothing**
-- to a role already in the database — and because the new ids gate actions
-- that were previously open to everybody, deploying without this would take
-- editing away from every single role, including Admin. The Admin row was
-- seeded with the seven ids that existed at the time (see
-- `0026_team_roles_seed.sql`), not with "everything", so it is not a special
-- case: it needs the grant like the rest.
--
-- ## The one role deliberately left alone
--
-- The built-in `viewer`, and only while nobody has customised it — i.e. its
-- stored permissions are still exactly the seeded `["team.view"]`. Its whole
-- stated purpose is read-only, and `quotes.edit` exists precisely because that
-- description was untrue; granting it editing here would preserve the bug this
-- release fixes. A workspace that has re-permissioned its viewer role has
-- expressed an intent, so that intent is respected and it gets the grant like
-- any other role. Same principle as `prompt_configs.is_customized`: never
-- overwrite a deliberate choice, and never assume one that wasn't made.
--
-- Written by hand rather than generated: drizzle-kit diffs schema, and this is
-- a data decision. The runner (`src/server/db/migrate.ts`) applies every `.sql`
-- in this folder by filename, so a hand-written file is safe here.

UPDATE "team_roles"
SET
  "permissions" = (
    SELECT json_agg(DISTINCT value ORDER BY value)::text
    FROM (
      SELECT json_array_elements_text("permissions"::json) AS value
      UNION
      SELECT unnest(ARRAY['quotes.edit', 'quotes.send', 'files.delete'])
    ) AS merged
  ),
  "updated_at" = now()
WHERE
  -- Skip the untouched built-in viewer. `::jsonb` comparison so key order and
  -- whitespace can't make an identical set look different.
  NOT (
    "slug" = 'viewer'
    AND "is_system" = true
    AND "permissions"::jsonb = '["team.view"]'::jsonb
  );
