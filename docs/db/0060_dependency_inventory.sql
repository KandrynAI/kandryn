-- PROPOSED 0060_dependency_inventory.sql  (SD-1b/1c) — tenant tables
CREATE TABLE IF NOT EXISTS dependency_snapshots (
  id serial PRIMARY KEY,
  user_id text NOT NULL,
  repository_id integer NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  source_ref text,                               -- commit read
  status text NOT NULL CHECK (status IN ('reading','ready','partial','failed')),
  manifests jsonb NOT NULL DEFAULT '[]'::jsonb,  -- [{path, kind, parsed, entries, reason}]
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dependency_snapshots_repo ON dependency_snapshots (repository_id, created_at DESC);

CREATE TABLE IF NOT EXISTS repository_dependencies (
  id serial PRIMARY KEY,
  snapshot_id integer NOT NULL REFERENCES dependency_snapshots(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  repository_id integer NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  ecosystem text NOT NULL CHECK (ecosystem IN ('npm','NuGet','Maven','PyPI','Go')),
  name text NOT NULL,
  version text NOT NULL,
  version_exact boolean NOT NULL,                -- false = a range from a manifest
  manifest_path text NOT NULL,
  line integer,
  direct boolean,
  UNIQUE (snapshot_id, ecosystem, name, version, manifest_path)
);
CREATE INDEX IF NOT EXISTS repository_dependencies_pkg ON repository_dependencies (ecosystem, name);

CREATE TABLE IF NOT EXISTS dependency_alerts (
  id serial PRIMARY KEY,
  user_id text NOT NULL,
  repository_id integer NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  advisory_id integer NOT NULL REFERENCES security_advisories(id) ON DELETE CASCADE,
  ecosystem text NOT NULL,
  name text NOT NULL,
  version text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  notified_at timestamptz,
  UNIQUE (repository_id, advisory_id, ecosystem, name, version)
);
