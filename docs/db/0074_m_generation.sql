-- 0074_m_generation.sql  (M-3a) — M generation behind an operator switch
--
-- 1. teams.m_generation: Kandryn's operator turns M generation on for one
--    workspace at a time, with scripts/set-edition (or the "Set workspace
--    edition" workflow). Off by default. It has effect only while the
--    workspace's edition is VistA; no route writes it.
-- 2. projects.vista_release: how M changes in a project are released, set by
--    a workspace admin in project settings: package version, the patch id the
--    work ships under, the site and programmer text for a new routine's first
--    line, and how test routines are named. Typed JSON object; null = not set.
-- 3. suggestions.m_needed: what an M change needs that Kandryn did not make
--    (options, protocols, remote procedures, templates, data dictionary
--    changes), one line each, as a JSON array. Null for everything else.
--
-- Additive, one transaction, safe to run again. Apply before deploying.

BEGIN;

ALTER TABLE teams ADD COLUMN IF NOT EXISTS m_generation boolean NOT NULL DEFAULT false;

ALTER TABLE projects ADD COLUMN IF NOT EXISTS vista_release jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_vista_release_chk') THEN
    ALTER TABLE projects ADD CONSTRAINT projects_vista_release_chk
      CHECK (vista_release IS NULL OR jsonb_typeof(vista_release) = 'object');
  END IF;
END $$;

ALTER TABLE suggestions ADD COLUMN IF NOT EXISTS m_needed jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'suggestions_m_needed_chk') THEN
    ALTER TABLE suggestions ADD CONSTRAINT suggestions_m_needed_chk
      CHECK (m_needed IS NULL OR jsonb_typeof(m_needed) = 'array');
  END IF;
END $$;

COMMIT;
