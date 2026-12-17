-- 0070_workspace_edition.sql  (ED-1: workspace edition)
-- One column and one CHECK on teams. Additive, safe to run again.
--
-- teams.edition: which edition a workspace is, 'standard' or 'vista'. Not
-- null, default 'standard', so every workspace that exists when this runs
-- becomes Standard and a workspace created by code that does not name an
-- edition is Standard too. Only Kandryn's operator changes it, with
-- artifacts/api-server/scripts/set-edition; no route writes it.
--
-- The CHECK must list exactly the editions in shared/types/edition.ts;
-- edition.test.ts in the api-server fails the build when they disagree.
--
-- Apply this BEFORE deploying the code that reads it: the server selects the
-- column on every workspace read, so a deploy first would fail those reads.
BEGIN;

ALTER TABLE teams ADD COLUMN IF NOT EXISTS edition text NOT NULL DEFAULT 'standard';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'teams_edition_check' AND conrelid = 'teams'::regclass
  ) THEN
    ALTER TABLE teams ADD CONSTRAINT teams_edition_check CHECK (edition IN ('standard', 'vista'));
  END IF;
END $$;

COMMIT;
