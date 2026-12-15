-- 0066_workspace_access.sql  (Team access 2 of 8, TA-2: schema clean-up)
--
-- Schema only. No application behaviour changes, and no row is rewritten.
-- Apply by hand in the Supabase SQL editor. Safe to run again: every object is
-- created only when missing, and every VALIDATE is a no-op on a valid object.
-- The whole file is one transaction, so a failure leaves nothing half applied.
--
-- Production counts taken 2026-12-15 before writing this file (read-only
-- queries A1 to A7 in docs/investigations/2026-12-15-team-access-pr0.md):
-- A1 duplicate work items 0, A2 shared projects without a workspace 0,
-- A6 orphans on all ten new links 0.
--
-- Sections:
--   1. One work item per tracker id per project (the key the sync relies on).
--   2. The two project-scoped read indexes.
--   3. A shared project must have a workspace (CHECK).
--   4. Foreign keys: the ten that never existed, two decision-record links
--      that must stop deleting decisions, and two from 0019/0020 that a
--      `drizzle-kit push` silently removes. Each is added NOT VALID, then
--      validated in this same file.
--   5. Re-assert the CHECK and nine indexes from earlier files that a push
--      removes, so a database that lost them gets them back.
--
-- ON DELETE choices (a rule throughout: nothing here may delete an audit row
-- or an override decision):
--   aegis_overrides.team_id      -> teams          RESTRICT  decision record; same rule as audit_log (0065)
--   aegis_overrides.run_id       -> runs           SET NULL  was CASCADE: deleting a project deleted its runs and
--                                                            with them every gate override. The findings are frozen
--                                                            in the row, so it still reads correctly with no run.
--   sequence_overrides.team_id   -> teams          RESTRICT  decision record. 0038 wrote CASCADE; a database built
--                                                            by push has no key at all. SET NULL is impossible: the
--                                                            0038 trigger refuses any UPDATE of team_id.
--   baseline_scans.team_id       -> teams          SET NULL  a denormalised hint; the repository link decides the
--   review_scans.team_id         -> teams          SET NULL  row's life, and access reads the project (TA-1)
--   domain_extractions.team_id   -> teams          SET NULL
--   knowledge_sources.project_id -> projects       SET NULL  the row holds the storage path of the uploaded file and
--   knowledge_chunks.project_id  -> projects       SET NULL  project delete does not remove the file yet; keeping the
--                                                            row keeps the file findable (open decision 10). Chunks
--                                                            follow their source. Column made nullable for this.
--   ui_style_profiles.project_id -> projects       CASCADE   owned by the project; nothing outside the database
--   domain_extractions.project_id-> projects       CASCADE   owned by the project
--   domain_rules.project_id      -> projects       CASCADE   owned by the project
--   review_scans.repository_id   -> repositories   CASCADE   as baseline_scans.repository_id already is (0035)
--   repositories.project_id      -> projects       SET NULL  unchanged from 0019, re-asserted
--   runs.repository_id           -> repositories   SET NULL  unchanged from 0020, re-asserted
--
-- Deliberately NOT given a key here: projects.team_id, aegis_overrides.project_id,
-- baseline_scans.project_id, review_scans.project_id. No orphan count was taken
-- for them, and a decision record must outlive its project anyway.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. One row per tracker item per project. The sync inserts with
--    ON CONFLICT DO NOTHING, so two syncs of one project at the same moment
--    write each item once. Requires A1 = 0.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS tasks_project_external_uq
  ON tasks (project_id, external_id)
  WHERE project_id IS NOT NULL AND external_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Project-scoped reads (TA-1 reads runs and repositories by project).
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS runs_project_created_idx ON runs (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS repositories_project_id_idx ON repositories (project_id);

-- ---------------------------------------------------------------------------
-- 3. A project visible to a workspace must name the workspace. Requires
--    A2.team_without_workspace = 0.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'projects'::regclass AND conname = 'projects_team_visibility_ck'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_team_visibility_ck
      CHECK (visibility <> 'team' OR team_id IS NOT NULL) NOT VALID;
  END IF;
END $$;
ALTER TABLE projects VALIDATE CONSTRAINT projects_team_visibility_ck;

-- ---------------------------------------------------------------------------
-- 4. Foreign keys.
-- ---------------------------------------------------------------------------

-- SET NULL needs a nullable column. These three were NOT NULL. No row is
-- changed by this; it only permits a null when the parent is deleted.
ALTER TABLE knowledge_sources ALTER COLUMN project_id DROP NOT NULL;
ALTER TABLE knowledge_chunks  ALTER COLUMN project_id DROP NOT NULL;
ALTER TABLE aegis_overrides   ALTER COLUMN run_id     DROP NOT NULL;

-- For each link: drop any OTHER foreign key on the same column to the same
-- table (an 0034/0038 inline name, or a drizzle-kit generated one), add the
-- named key NOT VALID when it is missing, then validate it. Running the file
-- again finds the named key, drops nothing and validates a valid key.
DO $$
DECLARE
  fk record;
  other record;
BEGIN
  FOR fk IN SELECT * FROM (VALUES
    ('aegis_overrides',    'aegis_overrides_team_fk',       'team_id',       'teams',        'RESTRICT'),
    ('aegis_overrides',    'aegis_overrides_run_fk',        'run_id',        'runs',         'SET NULL'),
    ('sequence_overrides', 'sequence_overrides_team_fk',    'team_id',       'teams',        'RESTRICT'),
    ('baseline_scans',     'baseline_scans_team_fk',        'team_id',       'teams',        'SET NULL'),
    ('review_scans',       'review_scans_team_fk',          'team_id',       'teams',        'SET NULL'),
    ('domain_extractions', 'domain_extractions_team_fk',    'team_id',       'teams',        'SET NULL'),
    ('knowledge_sources',  'knowledge_sources_project_fk',  'project_id',    'projects',     'SET NULL'),
    ('knowledge_chunks',   'knowledge_chunks_project_fk',   'project_id',    'projects',     'SET NULL'),
    ('ui_style_profiles',  'ui_style_profiles_project_fk',  'project_id',    'projects',     'CASCADE'),
    ('domain_extractions', 'domain_extractions_project_fk', 'project_id',    'projects',     'CASCADE'),
    ('domain_rules',       'domain_rules_project_fk',       'project_id',    'projects',     'CASCADE'),
    ('review_scans',       'review_scans_repository_fk',    'repository_id', 'repositories', 'CASCADE'),
    ('repositories',       'repositories_project_id_fkey',  'project_id',    'projects',     'SET NULL'),
    ('runs',               'runs_repository_id_fkey',       'repository_id', 'repositories', 'SET NULL')
  ) AS v(tbl, name, col, ref, on_delete)
  LOOP
    FOR other IN
      SELECT con.conname
      FROM pg_constraint con
      JOIN pg_attribute att
        ON att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
      WHERE con.conrelid = fk.tbl::regclass
        AND con.contype = 'f'
        AND con.confrelid = fk.ref::regclass
        AND att.attname = fk.col
        AND con.conname <> fk.name
    LOOP
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', fk.tbl, other.conname);
    END LOOP;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conrelid = fk.tbl::regclass AND conname = fk.name
    ) THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES %I(id) ON DELETE %s NOT VALID',
        fk.tbl, fk.name, fk.col, fk.ref, fk.on_delete);
    END IF;
    EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I', fk.tbl, fk.name);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Objects from earlier files that `drizzle-kit push` drops because the
--    Drizzle schema did not declare them (all declared from this PR on).
--    Definitions copied exactly from the file named on each line.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'teams'::regclass AND conname = 'teams_sequence_policy_check'
  ) THEN
    ALTER TABLE teams ADD CONSTRAINT teams_sequence_policy_check
      CHECK (sequence_policy IS NULL OR sequence_policy IN ('off','warn','admin_override_only')) NOT VALID;  -- 0038
  END IF;
END $$;
ALTER TABLE teams VALIDATE CONSTRAINT teams_sequence_policy_check;

CREATE INDEX IF NOT EXISTS suggestions_test_cases_idx ON suggestions USING gin(test_cases);                                    -- 0007
CREATE INDEX IF NOT EXISTS runs_review_status_idx ON runs (review_status) WHERE review_status IS NOT NULL;                      -- 0009
CREATE INDEX IF NOT EXISTS repositories_graph_built_at_idx ON repositories (graph_built_at) WHERE graph_built_at IS NOT NULL;   -- 0010
CREATE INDEX IF NOT EXISTS runs_security_gate_idx ON runs (security_gate) WHERE security_gate IS NOT NULL;                     -- 0014
CREATE INDEX IF NOT EXISTS runs_parent_run_id_idx ON runs (parent_run_id) WHERE parent_run_id IS NOT NULL;                     -- 0016
CREATE INDEX IF NOT EXISTS projects_team_idx ON projects (team_id) WHERE team_id IS NOT NULL;                                  -- 0017
CREATE INDEX IF NOT EXISTS runs_run_by_idx ON runs (run_by_user_id) WHERE run_by_user_id IS NOT NULL;                          -- 0017
CREATE INDEX IF NOT EXISTS aegis_overrides_same_actor_idx ON aegis_overrides (team_id, created_at DESC) WHERE same_actor;      -- 0034
CREATE INDEX IF NOT EXISTS baseline_scans_active_idx ON baseline_scans (status) WHERE status = 'scanning';                     -- 0035

COMMIT;

-- Check after applying (every row should read ok = true):
-- docs/db/verify/0066_workspace_access.sql (read-only; 31 rows).
