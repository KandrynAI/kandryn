-- 0065_audit_log_keep_on_team_delete.sql  (Foundation fixes 1, item i)
--
-- Deleting a workspace must not delete its audit log. audit_log.team_id was
-- REFERENCES teams(id) ON DELETE CASCADE (0018), so a DELETE FROM teams took
-- every audit row of that workspace with it.
--
-- ON DELETE RESTRICT, not SET NULL: team_id is part of each row's hash
-- (audit_log_row_digest, 0033), so nulling it would break audit_log_verify for
-- every kept row. With RESTRICT a workspace that still has audit rows cannot be
-- deleted at all; one whose rows have aged out under retention still can.
--
-- No application code deletes a workspace today. This closes the path for a
-- hand-run DELETE and for any future route.
--
-- Idempotent: drops whichever foreign key on audit_log(team_id) -> teams exists
-- (the 0018 inline name or a drizzle-kit name), then adds the RESTRICT one under
-- the name drizzle-kit uses, so a later `db:migrate` sees no difference.
-- Running it twice drops and re-adds the same constraint.

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_attribute att
      ON att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
    WHERE con.conrelid = 'audit_log'::regclass
      AND con.contype = 'f'
      AND con.confrelid = 'teams'::regclass
      AND att.attname = 'team_id'
  LOOP
    EXECUTE format('ALTER TABLE audit_log DROP CONSTRAINT %I', c.conname);
  END LOOP;

  ALTER TABLE audit_log
    ADD CONSTRAINT audit_log_team_id_teams_id_fk
    FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE RESTRICT;
END $$;

-- Check (expect one row, confdeltype = 'r'):
-- SELECT conname, confdeltype FROM pg_constraint
--  WHERE conrelid = 'audit_log'::regclass AND contype = 'f';
