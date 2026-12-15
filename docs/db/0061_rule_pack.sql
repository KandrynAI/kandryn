-- PROPOSED 0061_rule_pack.sql  (SD-2)
ALTER TABLE baseline_findings ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'code';
ALTER TABLE baseline_findings ADD COLUMN IF NOT EXISTS rule_id text;
ALTER TABLE baseline_findings ADD COLUMN IF NOT EXISTS owasp_2025 text;   -- owasp stays the 2021 key
DO $$ BEGIN
  ALTER TABLE baseline_findings ADD CONSTRAINT baseline_findings_kind_chk
    CHECK (kind IN ('code','vulnerable_package','malicious_package','end_of_life','secret'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- runs.security_scan is jsonb: ruleId / dependencyFindings need no SQL.
