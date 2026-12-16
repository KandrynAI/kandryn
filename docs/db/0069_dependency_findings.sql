-- 0069_dependency_findings.sql  (SD-1c)
--
-- What matching the latest dependency inventory against the vulnerability
-- data found. SD-1b's dependency_alerts does not fit: it has no state, no
-- link to the inventory row (so no file and no direct flag), and no
-- snapshot, and it is shaped for a notification ("notified_at"), which is a
-- later step. It stays unused.
--
-- One row per inventory row and advisory, only where they meet:
--   state  affected            an exact version inside the affected versions
--          possibly_affected   only a range is declared and part of it is affected
--          not_comparable      the version or the advisory's range could not be read
-- Severity, the known-exploited flag, the exploit likelihood score and the
-- malicious flag are NOT copied here: they are read from the security data
-- at display time, so a refresh is visible without matching again.
--
-- A TENANT table like 0060's: user_id is the repository's, every query
-- filters on it. Rows go with their inventory row, their snapshot and their
-- repository (cascade), and with an advisory if one is ever removed.
--
-- Snapshot columns record the match itself:
--   matched_at          when the latest full or incremental match finished
--   match_cursor        the security_data_change_log id it has applied through
--   match_error_code    a failureCopy code when a match failed, else null
-- And on the repository, the per-repository match claim (the shape of
-- dependencies_claimed_at, 0064), so two dispatcher ticks never match one
-- repository at once.
--
-- Additive; safe to run again. Apply before deploying SD-1c.
BEGIN;

CREATE TABLE IF NOT EXISTS dependency_findings (
  id             serial PRIMARY KEY,
  user_id        text        NOT NULL,
  repository_id  integer     NOT NULL,
  snapshot_id    integer     NOT NULL,
  dependency_id  integer     NOT NULL,
  advisory_id    integer     NOT NULL,
  state          text        NOT NULL,
  fixed_version  text,
  matched_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dependency_findings_state_check
    CHECK (state IN ('affected','possibly_affected','not_comparable')),
  CONSTRAINT dependency_findings_dependency_id_advisory_id_key
    UNIQUE (dependency_id, advisory_id),
  CONSTRAINT dependency_findings_repository_id_fkey
    FOREIGN KEY (repository_id) REFERENCES repositories(id) ON DELETE CASCADE,
  CONSTRAINT dependency_findings_snapshot_id_fkey
    FOREIGN KEY (snapshot_id) REFERENCES dependency_snapshots(id) ON DELETE CASCADE,
  CONSTRAINT dependency_findings_dependency_id_fkey
    FOREIGN KEY (dependency_id) REFERENCES repository_dependencies(id) ON DELETE CASCADE,
  CONSTRAINT dependency_findings_advisory_id_fkey
    FOREIGN KEY (advisory_id) REFERENCES security_advisories(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS dependency_findings_snapshot ON dependency_findings (snapshot_id, state);
CREATE INDEX IF NOT EXISTS dependency_findings_advisory ON dependency_findings (advisory_id);

-- Package names are compared by each ecosystem's own rule: NuGet ids ignore
-- case, PyPI names follow PEP 503. These two partial indexes let the lookup
-- by name stay an index lookup for both (npm, Maven and Go use 0059's
-- security_advisory_packages_lookup on the name as written).
CREATE INDEX IF NOT EXISTS security_advisory_packages_nuget_name
  ON security_advisory_packages (lower(name)) WHERE ecosystem = 'NuGet';
CREATE INDEX IF NOT EXISTS security_advisory_packages_pypi_name
  ON security_advisory_packages (lower(regexp_replace(name, '[-_.]+', '-', 'g'))) WHERE ecosystem = 'PyPI';

ALTER TABLE dependency_snapshots ADD COLUMN IF NOT EXISTS matched_at timestamptz;
ALTER TABLE dependency_snapshots ADD COLUMN IF NOT EXISTS match_cursor integer;
ALTER TABLE dependency_snapshots ADD COLUMN IF NOT EXISTS match_error_code text;

ALTER TABLE repositories ADD COLUMN IF NOT EXISTS dependencies_match_claimed_at timestamptz;

COMMIT;
