-- 0057: acceptance criteria for Jira items.
--
-- Jira has no standard acceptance criteria field. Sync now reads them from a
-- custom field a project admin picks (projects.jira_ac_field_id), or else from
-- a section of the description under an "Acceptance Criteria" heading.
-- tasks.acceptance_criteria_source records which: 'kandryn' (typed here),
-- 'jira_field' or 'jira_description'. Null = written before this migration,
-- or by Azure DevOps sync.
--
-- Additive and idempotent. Apply in the Supabase SQL editor before deploying:
-- Drizzle names every column when it reads a projects or tasks row, so a
-- missing column breaks every read of those tables, not only sync.

ALTER TABLE projects ADD COLUMN IF NOT EXISTS jira_ac_field_id text;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS jira_ac_field_name text;
ALTER TABLE tasks    ADD COLUMN IF NOT EXISTS acceptance_criteria_source text;
DO $$ BEGIN
  ALTER TABLE projects ADD CONSTRAINT projects_jira_ac_field_chk
    CHECK (jira_ac_field_id IS NULL OR jira_ac_field_id ~ '^customfield_[0-9]{1,10}$');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE tasks ADD CONSTRAINT tasks_ac_source_chk
    CHECK (acceptance_criteria_source IS NULL
           OR acceptance_criteria_source IN ('kandryn','jira_field','jira_description'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
