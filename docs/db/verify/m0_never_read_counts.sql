-- m0_never_read_counts.sql  (M-0: the never-read filter)
-- READ ONLY. Counts rows stored before M-0 whose path matches a never-read
-- rule, table by table. It selects counts only: no path and no content is
-- returned. Nothing is changed or deleted.
--
-- The path rule below is the SQL form of shared/types/neverRead.ts
-- (neverReadPath): the never-read extensions, any name starting ".env" except
-- the five committed templates (.env.example, .env.sample, .env.template,
-- .env.dist, .env.defaults, NEVER_READ_ENV_TEMPLATES), and
-- anything under a Globals folder inside a Packages folder. IRIS.DAT,
-- CACHE.DAT and mumps.dat are covered by ".dat". Case-insensitive.
--
-- Files caught only by CONTENT (a .go global export, an HL7 message in a
-- .txt) have no path tell. The last two counts look for their header forms
-- in the one table that stores repository text, suggestion_files.content.

WITH rule AS (
  SELECT '(\.(zwr|gsa|gbl|glo|kid|dat|gld|mjl|sqlite3?|db|mdb|accdb|bak|dump|hl7)$)|((^|/)\.env(?!\.(example|sample|template|dist|defaults)$)[^/]*$)|((^|/)packages/(.*/)?globals/)'::text AS re
)
SELECT 'repositories.graph_json nodes' AS place,
       count(*) AS rows_matching
  FROM repositories r, rule, jsonb_array_elements(COALESCE(r.graph_json->'nodes', '[]'::jsonb)) n
 WHERE n->>'sourceFile' ~* rule.re
UNION ALL
SELECT 'repositories with such graph nodes', count(DISTINCT r.id)
  FROM repositories r, rule, jsonb_array_elements(COALESCE(r.graph_json->'nodes', '[]'::jsonb)) n
 WHERE n->>'sourceFile' ~* rule.re
UNION ALL
SELECT 'suggestion_files.file_path', count(*) FROM suggestion_files, rule WHERE file_path ~* rule.re
UNION ALL
SELECT 'suggestion_files.file_path with content stored', count(*)
  FROM suggestion_files, rule WHERE file_path ~* rule.re AND content <> ''
UNION ALL
SELECT 'change_plan_files.file_path', count(*) FROM change_plan_files, rule WHERE file_path ~* rule.re
UNION ALL
SELECT 'change_plans.candidate_files', count(*)
  FROM change_plans c, rule, jsonb_array_elements(COALESCE(c.candidate_files, '[]'::jsonb)) f
 WHERE f->>'path' ~* rule.re
UNION ALL
SELECT 'baseline_scans.file_paths', count(*)
  FROM baseline_scans b, rule, jsonb_array_elements_text(COALESCE(b.file_paths, '[]'::jsonb)) p
 WHERE p ~* rule.re
UNION ALL
SELECT 'baseline_findings.file_path', count(*) FROM baseline_findings, rule WHERE file_path ~* rule.re
UNION ALL
SELECT 'review_scans.file_paths', count(*)
  FROM review_scans s, rule, jsonb_array_elements_text(COALESCE(s.file_paths, '[]'::jsonb)) p
 WHERE p ~* rule.re
UNION ALL
SELECT 'review_findings.file_path', count(*) FROM review_findings, rule WHERE file_path ~* rule.re
UNION ALL
SELECT 'runs.security_scan findings', count(*)
  FROM runs r, rule, jsonb_array_elements(COALESCE(r.security_scan->'findings', '[]'::jsonb)) f
 WHERE f->>'filePath' ~* rule.re
UNION ALL
SELECT 'aegis_overrides.findings_snapshot', count(*)
  FROM aegis_overrides a, rule, jsonb_array_elements(CASE WHEN jsonb_typeof(a.findings_snapshot) = 'array' THEN a.findings_snapshot ELSE '[]'::jsonb END) f
 WHERE f->>'filePath' ~* rule.re
UNION ALL
SELECT 'run_events.data (path fields)', count(*)
  FROM run_events e, rule, jsonb_each_text(COALESCE(e.data, '{}'::jsonb)) kv
 WHERE kv.value ~* rule.re
UNION ALL
SELECT 'dependency_snapshots.manifests', count(*)
  FROM dependency_snapshots d, rule, jsonb_array_elements(COALESCE(d.manifests, '[]'::jsonb)) m
 WHERE m->>'path' ~* rule.re
UNION ALL
SELECT 'repository_dependencies.manifest_path', count(*) FROM repository_dependencies, rule WHERE manifest_path ~* rule.re
UNION ALL
SELECT 'ui_style_profiles.exemplars', count(*)
  FROM ui_style_profiles u, rule, jsonb_array_elements(CASE WHEN jsonb_typeof(u.exemplars) = 'array' THEN u.exemplars ELSE '[]'::jsonb END) x
 WHERE x->>'path' ~* rule.re
UNION ALL
SELECT 'domain_rule_evidence.file_path', count(*) FROM domain_rule_evidence, rule WHERE file_path ~* rule.re
UNION ALL
SELECT 'sequence_checks.facts (any path in the text)', count(*)
  FROM sequence_checks s, rule WHERE s.facts::text ~* '\.(zwr|kid|hl7|gld|mjl)"|/\.env(?!\.(example|sample|template|dist|defaults)")'
UNION ALL
SELECT 'knowledge_sources.file_name (uploads)', count(*) FROM knowledge_sources, rule WHERE file_name ~* rule.re
UNION ALL
SELECT 'suggestion_files.content: HL7 header on line 1', count(*)
  FROM suggestion_files WHERE content ~ '^(\uFEFF|\x0B)?(MSH|FHS|BHS)[^A-Za-z0-9[:space:]][^A-Za-z0-9[:space:]]{3,5}'
UNION ALL
SELECT 'suggestion_files.content: ZWR stamp in lines 1-3', count(*)
  FROM suggestion_files WHERE substring(content from 1 for 400) ~* '(^|\n)\s*\d{1,2}-[A-Za-z]{3}-\d{2,4}\s+\d{1,2}:\d{2}(:\d{2})?\s+ZWR\s*(\n|$)';
