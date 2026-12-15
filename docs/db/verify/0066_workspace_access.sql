-- Read-only check for docs/db/0066_workspace_access.sql. Run it in the Supabase
-- SQL editor after applying 0066. It writes nothing.
-- One row per object 0066 makes or re-asserts; every row should read ok = true.
WITH expected_fk(tbl, name, col, ref, del) AS (VALUES
  ('aegis_overrides','aegis_overrides_team_fk','team_id','teams','r'),
  ('aegis_overrides','aegis_overrides_run_fk','run_id','runs','n'),
  ('sequence_overrides','sequence_overrides_team_fk','team_id','teams','r'),
  ('baseline_scans','baseline_scans_team_fk','team_id','teams','n'),
  ('review_scans','review_scans_team_fk','team_id','teams','n'),
  ('domain_extractions','domain_extractions_team_fk','team_id','teams','n'),
  ('knowledge_sources','knowledge_sources_project_fk','project_id','projects','n'),
  ('knowledge_chunks','knowledge_chunks_project_fk','project_id','projects','n'),
  ('ui_style_profiles','ui_style_profiles_project_fk','project_id','projects','c'),
  ('domain_extractions','domain_extractions_project_fk','project_id','projects','c'),
  ('domain_rules','domain_rules_project_fk','project_id','projects','c'),
  ('review_scans','review_scans_repository_fk','repository_id','repositories','c'),
  ('repositories','repositories_project_id_fkey','project_id','projects','n'),
  ('runs','runs_repository_id_fkey','repository_id','repositories','n')
), expected_ck(tbl, name) AS (VALUES
  ('projects','projects_team_visibility_ck'),
  ('teams','teams_sequence_policy_check')
), expected_ix(name, uniq) AS (VALUES
  ('tasks_project_external_uq', true),
  ('runs_project_created_idx', false), ('repositories_project_id_idx', false),
  ('suggestions_test_cases_idx', false), ('runs_review_status_idx', false),
  ('repositories_graph_built_at_idx', false), ('runs_security_gate_idx', false),
  ('runs_parent_run_id_idx', false), ('projects_team_idx', false), ('runs_run_by_idx', false),
  ('aegis_overrides_same_actor_idx', false), ('baseline_scans_active_idx', false)
)
SELECT 'foreign key' AS kind, e.tbl || '.' || e.name AS object,
       coalesce(c.convalidated AND c.confdeltype = e.del
                AND c.confrelid = e.ref::regclass
                AND (SELECT count(*) FROM pg_constraint o JOIN pg_attribute a
                       ON a.attrelid = o.conrelid AND a.attnum = ANY (o.conkey)
                     WHERE o.conrelid = e.tbl::regclass AND o.contype = 'f'
                       AND o.confrelid = e.ref::regclass AND a.attname = e.col) = 1,
                false) AS ok
FROM expected_fk e
LEFT JOIN pg_constraint c ON c.conrelid = e.tbl::regclass AND c.conname = e.name AND c.contype = 'f'
UNION ALL
SELECT 'check', e.tbl || '.' || e.name, coalesce(c.convalidated, false)
FROM expected_ck e
LEFT JOIN pg_constraint c ON c.conrelid = e.tbl::regclass AND c.conname = e.name AND c.contype = 'c'
UNION ALL
SELECT 'index', e.name, coalesce(i.indisvalid AND i.indisready AND i.indisunique = e.uniq, false)
FROM expected_ix e
LEFT JOIN pg_class ic ON ic.relname = e.name AND ic.relkind = 'i'
LEFT JOIN pg_index i ON i.indexrelid = ic.oid
UNION ALL
SELECT 'nullable', t || '.' || col,
       NOT (SELECT attnotnull FROM pg_attribute WHERE attrelid = t::regclass AND attname = col)
FROM (VALUES ('knowledge_sources','project_id'),('knowledge_chunks','project_id'),('aegis_overrides','run_id')) n(t, col)
ORDER BY ok, kind, object;
