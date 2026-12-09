-- 0054_change_preview.sql
--
-- Change preview (PV-1): which kinds of change a suggestion contains, so a
-- reviewer can see what a change touches before committing it.
--
-- Additive and idempotent. Apply in the Supabase SQL editor BEFORE deploying,
-- or the write path 500s on the new columns.
--
-- `preview` stores paths, file operations and rule ids only. No file content
-- is ever written here, the same rule runs.context_manifest follows.
--
-- `preview_status` is one of: not_applicable, preparing, ready, partial,
-- failed. NULL means the row predates this feature and the UI renders no card.
-- Left as free text rather than a CHECK: later PRs add no new values, and the
-- set is enforced in the type system and in the writer.

ALTER TABLE suggestions ADD COLUMN IF NOT EXISTS preview jsonb;
ALTER TABLE suggestions ADD COLUMN IF NOT EXISTS preview_status text;
