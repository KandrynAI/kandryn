-- 0058: why a suggested file did not apply, as a code.
--
-- suggestion_files.apply_reason is one of no_match, multiple_matches, overlap,
-- missing_file, create_exists, repair_failed, other. It is set only where
-- apply_status is 'failed'; an applied file and every row written before this
-- migration keep null, which the run page reads as before.
-- suggestion_files.apply_detail holds identifiers and flags only:
-- { hunkIndex, hunkCount, repairAttempted, repairOutcome, contextTruncated,
--   deleteMissing }. Never file content.
--
-- Additive and idempotent. Apply in the Supabase SQL editor BEFORE deploying:
-- Drizzle names every column when it reads or writes a suggestion_files row,
-- so without these columns every run page read and every run's suggestion
-- insert fails.

ALTER TABLE suggestion_files ADD COLUMN IF NOT EXISTS apply_reason text;
ALTER TABLE suggestion_files ADD COLUMN IF NOT EXISTS apply_detail jsonb;
DO $$ BEGIN
  ALTER TABLE suggestion_files ADD CONSTRAINT suggestion_files_apply_reason_chk
    CHECK (apply_reason IS NULL OR apply_reason IN
      ('no_match','multiple_matches','overlap','missing_file','create_exists','repair_failed','other'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
