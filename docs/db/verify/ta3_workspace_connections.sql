-- Read-only. Per workspace, each connection Kandryn uses: whether the workspace
-- itself holds it, how many of its members hold it only as a personal
-- credential, and whether the workspace's shared projects need it.
-- Names of connections and counts only. No credential value is selected.
--
-- A connection counts as held only when every field it needs is non-empty.
-- After TA-3, a shared project uses the workspace's connection and nothing
-- else, so any row reading 'missing' with needed_by_projects > 0 stops working
-- at deploy unless an admin connects it first.
WITH conn(connection, kind, keys) AS (VALUES
  ('anthropic',    'model',         ARRAY['ANTHROPIC_API_KEY']),
  ('openai',       'model',         ARRAY['OPENAI_API_KEY']),
  ('github',       'repository',    ARRAY['GITHUB_TOKEN']),
  ('azure_repos',  'repository',    ARRAY['AZURE_REPOS_TOKEN']),
  ('jira',         'tracker',       ARRAY['JIRA_DOMAIN','JIRA_EMAIL','JIRA_API_TOKEN']),
  ('azure_devops', 'tracker',       ARRAY['AZURE_DEVOPS_ORG','AZURE_DEVOPS_PAT']),
  ('confluence',   'documentation', ARRAY['CONFLUENCE_DOMAIN','CONFLUENCE_EMAIL','CONFLUENCE_API_TOKEN','CONFLUENCE_SPACE_KEY']),
  ('notion',       'documentation', ARRAY['NOTION_API_TOKEN','NOTION_PARENT_PAGE'])
),
team_held AS (
  SELECT ti.team_id, c.connection
  FROM conn c JOIN team_integrations ti ON ti.key = ANY (c.keys) AND ti.value <> ''
  GROUP BY ti.team_id, c.connection, c.keys
  HAVING count(DISTINCT ti.key) = cardinality(c.keys)
),
user_held AS (
  SELECT ic.user_id, c.connection
  FROM conn c JOIN integration_configs ic ON ic.key = ANY (c.keys) AND ic.value <> ''
  GROUP BY ic.user_id, c.connection, c.keys
  HAVING count(DISTINCT ic.key) = cardinality(c.keys)
),
member_held AS (
  SELECT tm.team_id, uh.connection,
         count(*) AS members,
         count(*) FILTER (WHERE tm.role = 'admin') AS admins
  FROM user_held uh JOIN team_members tm ON tm.user_id = uh.user_id
  GROUP BY tm.team_id, uh.connection
),
shared AS (
  SELECT p.id, p.team_id, p.plm_provider FROM projects p
  WHERE p.visibility = 'team' AND p.team_id IS NOT NULL
),
needed AS (
  -- Agents: every shared project runs them, unless the workspace uses Kandryn Agents.
  SELECT s.team_id, c.connection, count(*) AS projects
  FROM shared s JOIN teams t ON t.id = s.team_id
  CROSS JOIN (VALUES ('anthropic'), ('openai')) c(connection)
  WHERE coalesce(t.agent_key_source, 'workspace_keys') <> 'kandryn'
  GROUP BY s.team_id, c.connection
  UNION ALL
  -- Repository host: from the repositories bound to shared projects.
  SELECT s.team_id, CASE r.provider WHEN 'azure-repos' THEN 'azure_repos' ELSE 'github' END, count(DISTINCT s.id)
  FROM shared s JOIN repositories r ON r.project_id = s.id
  GROUP BY 1, 2
  UNION ALL
  -- Tracker: the project's own binding.
  SELECT s.team_id, CASE s.plm_provider WHEN 'azure-devops' THEN 'azure_devops' ELSE 'jira' END, count(*)
  FROM shared s
  GROUP BY 1, 2
  UNION ALL
  -- Documentation: only where a runbook has been pushed there before.
  SELECT s.team_id, r.runbook_target, count(DISTINCT s.id)
  FROM shared s JOIN runs r ON r.project_id = s.id
  WHERE r.runbook_target IN ('confluence', 'notion')
  GROUP BY 1, 2
)
SELECT t.id AS team_id,
       t.name AS workspace,
       c.kind,
       c.connection,
       coalesce(n.projects, 0) AS needed_by_projects,
       (th.team_id IS NOT NULL) AS workspace_has_it,
       coalesce(mh.members, 0) AS members_with_personal,
       coalesce(mh.admins, 0) AS admins_with_personal,
       CASE
         WHEN th.team_id IS NOT NULL THEN 'ok'
         WHEN coalesce(n.projects, 0) = 0 THEN 'not needed yet'
         WHEN coalesce(mh.admins, 0) > 0 THEN 'missing: an admin can move theirs'
         WHEN coalesce(mh.members, 0) > 0 THEN 'missing: only a member has one'
         ELSE 'missing: nobody has one'
       END AS status
FROM teams t
CROSS JOIN conn c
LEFT JOIN team_held th ON th.team_id = t.id AND th.connection = c.connection
LEFT JOIN member_held mh ON mh.team_id = t.id AND mh.connection = c.connection
LEFT JOIN (SELECT team_id, connection, sum(projects) AS projects FROM needed GROUP BY 1, 2) n
  ON n.team_id = t.id AND n.connection = c.connection
ORDER BY t.id, (th.team_id IS NULL AND coalesce(n.projects, 0) > 0) DESC, c.kind, c.connection;
