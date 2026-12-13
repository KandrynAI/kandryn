-- 0064_dependency_read_claim.sql  (SD-1b) — follow-up to 0060
--
-- 0060 has nowhere to record that a read was asked for, or that one is in
-- progress. Two timestamps on the repository, the shape graph_started_at
-- (0047) and ui_style_profiles.claimed_at (0042) already use:
--   dependencies_requested_at  set by POST /repositories/:id/dependencies/read;
--                              cleared when a read claims the repository.
--   dependencies_claimed_at    the per-repository claim, taken by one
--                              conditional UPDATE, reclaimable once stale.
-- Additive and nullable; safe to run again.
ALTER TABLE repositories ADD COLUMN IF NOT EXISTS dependencies_requested_at timestamptz;
ALTER TABLE repositories ADD COLUMN IF NOT EXISTS dependencies_claimed_at timestamptz;
