-- 0067_run_action_claims.sql  (TA-5: runs for members)
-- Who is doing what on a run right now. One row per (run, action) at most; a
-- row is a claim held from claimed_at until the action finishes (the row is
-- deleted) or the claim goes stale and another request takes it over.
-- Commit, regenerate and tests use this row as their lock; review, security
-- and runbook keep their existing claims on runs and record only who here.
-- A user id and a time, nothing else; names are looked up on read.
-- Additive. Deleting a run removes its claims. Safe to run again.
BEGIN;

CREATE TABLE IF NOT EXISTS run_action_claims (
  id          serial PRIMARY KEY,
  run_id      integer NOT NULL,
  action      text NOT NULL,
  user_id     text NOT NULL,
  claimed_at  timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'run_action_claims_run_id_runs_id_fk') THEN
    ALTER TABLE run_action_claims
      ADD CONSTRAINT run_action_claims_run_id_runs_id_fk
      FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'run_action_claims_action_ck') THEN
    ALTER TABLE run_action_claims
      ADD CONSTRAINT run_action_claims_action_ck
      CHECK (action IN ('commit', 'regenerate', 'review', 'security', 'tests', 'runbook'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS run_action_claims_run_action_uq ON run_action_claims (run_id, action);

COMMIT;
