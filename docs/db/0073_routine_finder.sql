-- 0073_routine_finder.sql  (M-2c) — comment text in the routine index, and
-- the VistA packages a team owns
--
-- 1. code_units keeps COMMENT TEXT ONLY beside its one-line description: the
--    header comment block (comment-only lines before a routine's first line
--    of code) and the comment on each label's line, tied to that label.
--    Together at most 1,500 characters in their stored form, held by a CHECK.
--    Never a line of code. Rows built before this have neither and read as
--    empty until the next build; the last statement asks for one.
-- 2. projects.vista_owned: the packages and routine name prefixes a project's
--    team owns, typed JSON `{"packages": [...], "prefixes": [...]}`, set by a
--    workspace admin. Null = not set.
--
-- Additive, one transaction, safe to run again. Apply before deploying.

BEGIN;

ALTER TABLE code_units ADD COLUMN IF NOT EXISTS header_comment text;
ALTER TABLE code_units ADD COLUMN IF NOT EXISTS label_comments jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'code_units_comment_length') THEN
    ALTER TABLE code_units ADD CONSTRAINT code_units_comment_length
      CHECK (char_length(coalesce(header_comment, '')) + char_length(label_comments::text) <= 1500);
  END IF;
END $$;

ALTER TABLE projects ADD COLUMN IF NOT EXISTS vista_owned jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_vista_owned_chk') THEN
    ALTER TABLE projects ADD CONSTRAINT projects_vista_owned_chk
      CHECK (vista_owned IS NULL OR jsonb_typeof(vista_owned) = 'object');
  END IF;
END $$;

-- Rebuild every M repository's index once, so its rows gain the comment text.
-- Dispatcher step 8c queues a build only where the project's workspace has
-- the M language pack; a request anywhere else is cleared without a build.
UPDATE repositories
   SET code_index_requested_at = now()
 WHERE coalesce(stack_profile->>'language', '') = 'm'
   AND url IS NOT NULL
   AND code_index_requested_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM code_units u
                    WHERE u.repository_id = repositories.id
                      AND (u.header_comment IS NOT NULL OR u.label_comments <> '[]'::jsonb));

COMMIT;
