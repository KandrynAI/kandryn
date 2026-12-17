-- 0072_code_index.sql  (M-2a) — the code index: one row per code unit
--
-- An index of every code unit of a repository (for M, every routine): what it
-- is, what it calls and what data it touches, read from one commit. Built by
-- dispatcher step 8c, only for a repository whose project's workspace has the
-- M language pack. The shape is not specific to M.
--
-- Tenant tables: every row carries the repository owner's user_id, and the
-- routes decide who may read it through the repository's project (TA-1).
-- NO SOURCE TEXT is stored: a unit keeps names, line numbers, counts and its
-- one-line description, at most 200 characters (a CHECK holds it).
--
-- Additive, one transaction, safe to run again. Apply before deploying.

BEGIN;

-- The request (connect, re-detect, an admin's Rebuild) and the daily
-- "has the default branch moved" check.
ALTER TABLE repositories ADD COLUMN IF NOT EXISTS code_index_requested_at timestamptz;
ALTER TABLE repositories ADD COLUMN IF NOT EXISTS code_index_checked_at timestamptz;

CREATE TABLE IF NOT EXISTS code_index_builds (
  id             serial PRIMARY KEY,
  user_id        text NOT NULL,
  repository_id  integer NOT NULL,
  language       text NOT NULL,
  status         text NOT NULL,
  trigger        text NOT NULL,
  source_ref     text,
  paths          jsonb NOT NULL DEFAULT '[]'::jsonb,
  package_file   text,
  cursor         integer NOT NULL DEFAULT 0,
  units_indexed  integer NOT NULL DEFAULT 0,
  units_failed   integer NOT NULL DEFAULT 0,
  not_units      integer NOT NULL DEFAULT 0,
  requests       integer NOT NULL DEFAULT 0,
  error_code     text,
  error_ref      text,
  claimed_at     timestamptz,
  started_at     timestamptz,
  finished_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT code_index_builds_repository_id_fkey
    FOREIGN KEY (repository_id) REFERENCES repositories(id) ON DELETE CASCADE,
  CONSTRAINT code_index_builds_status_check
    CHECK (status IN ('queued','building','built','partial','failed')),
  CONSTRAINT code_index_builds_trigger_check
    CHECK (trigger IN ('connect','admin','branch_moved'))
);
CREATE INDEX IF NOT EXISTS code_index_builds_repo
  ON code_index_builds (repository_id, created_at DESC NULLS FIRST);
-- At most one build in progress per repository.
CREATE UNIQUE INDEX IF NOT EXISTS code_index_builds_one_active
  ON code_index_builds (repository_id) WHERE status IN ('queued','building');

CREATE TABLE IF NOT EXISTS code_units (
  id                serial PRIMARY KEY,
  build_id          integer NOT NULL,
  repository_id     integer NOT NULL,
  user_id           text NOT NULL,
  language          text NOT NULL,
  key               text NOT NULL,
  path              text NOT NULL,
  name              text NOT NULL,
  package           text,
  package_source    text,
  description       text,
  entry_points      jsonb NOT NULL DEFAULT '[]'::jsonb,
  calls             jsonb NOT NULL DEFAULT '[]'::jsonb,
  callee_keys       text[] NOT NULL DEFAULT '{}'::text[],
  data_refs         jsonb NOT NULL DEFAULT '[]'::jsonb,
  file_numbers      text[] NOT NULL DEFAULT '{}'::text[],
  do_not_modify     boolean NOT NULL DEFAULT false,
  compiled          boolean NOT NULL DEFAULT false,
  test_unit         boolean NOT NULL DEFAULT false,
  unresolved_lines  integer NOT NULL DEFAULT 0,
  line_count        integer NOT NULL DEFAULT 0,
  search            tsvector NOT NULL,
  CONSTRAINT code_units_build_id_fkey
    FOREIGN KEY (build_id) REFERENCES code_index_builds(id) ON DELETE CASCADE,
  CONSTRAINT code_units_repository_id_fkey
    FOREIGN KEY (repository_id) REFERENCES repositories(id) ON DELETE CASCADE,
  CONSTRAINT code_units_build_path_key UNIQUE (build_id, path),
  CONSTRAINT code_units_description_length CHECK (char_length(description) <= 200),
  CONSTRAINT code_units_package_source_check
    CHECK (package_source IN ('packages_csv','folder','prefix'))
);
-- The three lookups: by name, who calls this, and text search over the
-- name, description and entry points.
CREATE INDEX IF NOT EXISTS code_units_build_name ON code_units (build_id, name);
CREATE INDEX IF NOT EXISTS code_units_callee_keys ON code_units USING gin (callee_keys);
CREATE INDEX IF NOT EXISTS code_units_search ON code_units USING gin (search);
CREATE INDEX IF NOT EXISTS code_units_repository ON code_units (repository_id);

-- The repository's package list (Packages.csv), when it has one.
CREATE TABLE IF NOT EXISTS code_packages (
  id                 serial PRIMARY KEY,
  build_id           integer NOT NULL,
  repository_id      integer NOT NULL,
  user_id            text NOT NULL,
  name               text NOT NULL,
  folder             text,
  prefixes           text[] NOT NULL DEFAULT '{}'::text[],
  excluded_prefixes  text[] NOT NULL DEFAULT '{}'::text[],
  file_numbers       text[] NOT NULL DEFAULT '{}'::text[],
  CONSTRAINT code_packages_build_id_fkey
    FOREIGN KEY (build_id) REFERENCES code_index_builds(id) ON DELETE CASCADE,
  CONSTRAINT code_packages_repository_id_fkey
    FOREIGN KEY (repository_id) REFERENCES repositories(id) ON DELETE CASCADE,
  CONSTRAINT code_packages_build_name_key UNIQUE (build_id, name)
);

COMMIT;
