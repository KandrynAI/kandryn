-- 0068_team_access_finish.sql  (TA-8: the finish of team access)
-- Two nullable columns, nothing else. Additive, no data rewritten, safe to
-- run again.
--
-- team_members.selected_at: when this person last chose this workspace with
-- the workspace switcher. The active workspace is the membership with the
-- latest COALESCE(selected_at, joined_at), so joining a workspace still lands
-- the person in it, and a later choice wins over an earlier join. Null for
-- every existing row, which keeps today's rule (most recently joined).
--
-- projects.deleting_at: set when an admin starts deleting the project and
-- cleared if the delete fails. While it is set (and less than 15 minutes old)
-- no run can be started, scheduled or picked up by the dispatcher on the
-- project. Null for every existing row.
BEGIN;

ALTER TABLE team_members ADD COLUMN IF NOT EXISTS selected_at timestamptz;
ALTER TABLE projects     ADD COLUMN IF NOT EXISTS deleting_at timestamptz;

COMMIT;
