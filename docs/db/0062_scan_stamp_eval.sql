-- PROPOSED 0062_scan_stamp_eval.sql  (SD-3)
ALTER TABLE baseline_scans ADD COLUMN IF NOT EXISTS rule_pack_version text;
ALTER TABLE baseline_scans ADD COLUMN IF NOT EXISTS data_as_of timestamptz;
CREATE TABLE IF NOT EXISTS security_eval_runs (
  id serial PRIMARY KEY,
  rule_pack_version text NOT NULL,
  model text NOT NULL,
  data_as_of timestamptz,
  corpus_version text NOT NULL,
  cases integer NOT NULL,
  detected integer NOT NULL,
  false_positives integer NOT NULL,
  results jsonb NOT NULL DEFAULT '[]'::jsonb,
  input_tokens integer,
  output_tokens integer,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
