-- 0056_runbook_claim.sql
--
-- The runbook's "running" claim gets a time, so a stale one can be reclaimed.
--
-- POST /runs/:id/runbook claims with one conditional UPDATE. Without a time on
-- the claim, a function killed mid-generation left runbook_status = 'running'
-- for ever and every later request was refused. With it, a claim older than
-- five minutes (or a 'running' row with no time, left from before this column)
-- may be taken again, the rule Veria's claim already follows.
--
-- Additive and idempotent. Apply in the Supabase SQL editor BEFORE deploying,
-- or the runbook route 500s on the new column.

ALTER TABLE runs ADD COLUMN IF NOT EXISTS runbook_started_at timestamptz;
