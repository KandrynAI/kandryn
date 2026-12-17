-- 0071_never_read_summary.sql  (M-0: the never-read filter)
-- One nullable column on repositories. Additive, safe to run again.
--
-- repositories.never_read_summary: how many files in the repository Kandryn
-- never reads, by kind, and when they were counted:
--   {"total": 3, "kinds": [{"kind": "global_export", "count": 2}, ...],
--    "countedAt": "2026-12-17T01:00:00.000Z"}
-- Kinds and counts only: never a path, never content. Written when the stack
-- is detected and by every dependency read (dispatcher step 8b), from the
-- path list those already fetch. Null until the first of them runs; the
-- repository page then shows nothing, as it does at zero.
--
-- Apply this BEFORE deploying the code that reads it: the server selects every
-- repositories column on the repository page, so a deploy first would fail it.
BEGIN;

ALTER TABLE repositories ADD COLUMN IF NOT EXISTS never_read_summary jsonb;

COMMIT;
