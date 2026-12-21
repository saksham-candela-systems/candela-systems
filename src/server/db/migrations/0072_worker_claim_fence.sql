-- Database-side fence for background workers: a loop running older code
-- (still alive after a hot reload / rolling restart) cannot claim, renew or
-- commit a job, whatever application-side checks its old code has. The
-- update is silently skipped (0 rows), which old code already treats as
-- "nothing to claim" / "lease lost" — no exception reaches the old runtime.
CREATE TABLE IF NOT EXISTS "worker_compat" (
	"id" integer PRIMARY KEY DEFAULT 1,
	"min_worker_version" integer NOT NULL
);
--> statement-breakpoint
INSERT INTO "worker_compat" ("id", "min_worker_version") VALUES (1, 4)
	ON CONFLICT ("id") DO UPDATE SET "min_worker_version" = GREATEST("worker_compat"."min_worker_version", 4);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION background_jobs_worker_fence() RETURNS trigger LANGUAGE plpgsql AS
-- (\073 = semicolon: the migration runner splits statements on it)
E'
DECLARE
  v integer\073
  min_v integer\073
  who text\073
BEGIN
  -- A claim / heartbeat / checkpoint leaves a worker as lease owner. Writes
  -- that release the lease (complete, fail, user cancel) are never blocked\073
  -- an old worker''s held lease simply expires and its page writes are then
  -- refused by the lease guard (lease_until > now()).
  who := NEW.lease_owner\073
  IF who IS NULL OR who !~ ''^worker-'' THEN
    RETURN NEW\073
  END IF\073
  SELECT min_worker_version INTO min_v FROM worker_compat WHERE id = 1\073
  IF min_v IS NULL THEN
    RETURN NEW\073
  END IF\073
  v := NULLIF(substring(who FROM ''^worker-v([0-9]+)-''), '''')::integer\073
  IF v IS NULL OR v < min_v THEN
    RETURN NULL\073
  END IF\073
  RETURN NEW\073
END\073
';
--> statement-breakpoint
DROP TRIGGER IF EXISTS background_jobs_worker_fence ON background_jobs;
--> statement-breakpoint
CREATE TRIGGER background_jobs_worker_fence
	BEFORE UPDATE ON background_jobs
	FOR EACH ROW EXECUTE FUNCTION background_jobs_worker_fence();
