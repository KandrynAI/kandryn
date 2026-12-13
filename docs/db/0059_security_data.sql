-- PROPOSED 0059_security_data.sql  (SD-1a) — platform tables, no tenant ids (like 0055)
CREATE TABLE IF NOT EXISTS security_advisories (
  id serial PRIMARY KEY,
  advisory_id text NOT NULL UNIQUE,              -- e.g. GHSA-…, PYSEC-…, MAL-…
  source text NOT NULL,                          -- 'osv'
  is_malicious boolean NOT NULL DEFAULT false,
  aliases text[] NOT NULL DEFAULT '{}',          -- CVE ids join KEV/EPSS
  summary text,                                  -- ≤200 chars, untrusted
  severity text,                                 -- source label, e.g. HIGH
  cvss_vector text,
  cwe_ids text[] NOT NULL DEFAULT '{}',
  published_at timestamptz,
  modified_at timestamptz NOT NULL,
  withdrawn_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS security_advisories_aliases_gin ON security_advisories USING gin (aliases);

CREATE TABLE IF NOT EXISTS security_advisory_packages (
  id serial PRIMARY KEY,
  advisory_id integer NOT NULL REFERENCES security_advisories(id) ON DELETE CASCADE,
  ecosystem text NOT NULL CHECK (ecosystem IN ('npm','NuGet','Maven','PyPI','Go')),
  name text NOT NULL,
  ranges jsonb NOT NULL DEFAULT '[]'::jsonb,     -- OSV events, as given
  versions text[] NOT NULL DEFAULT '{}',         -- OSV enumerated versions, when present
  seq integer NOT NULL DEFAULT 0,
  UNIQUE (advisory_id, ecosystem, name, seq)
);
CREATE INDEX IF NOT EXISTS security_advisory_packages_lookup ON security_advisory_packages (ecosystem, name);

CREATE TABLE IF NOT EXISTS security_kev (
  id serial PRIMARY KEY,
  cve_id text NOT NULL UNIQUE,
  date_added date NOT NULL,
  due_date date,
  ransomware_use text,
  cwe_ids text[] NOT NULL DEFAULT '{}',
  catalog_version text NOT NULL
);

CREATE TABLE IF NOT EXISTS security_epss (
  id serial PRIMARY KEY,
  cve_id text NOT NULL UNIQUE,
  score numeric(6,5) NOT NULL,
  percentile numeric(6,5) NOT NULL,
  as_of date NOT NULL
);

CREATE TABLE IF NOT EXISTS security_lifecycle (
  id serial PRIMARY KEY,
  product text NOT NULL,                         -- endoflife.date product slug
  cycle text NOT NULL,
  release_date date,
  support_until date,
  eol_date date,
  eol_flag boolean,                              -- when the source gives true/false, not a date
  latest text,
  lts boolean,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product, cycle)
);

CREATE TABLE IF NOT EXISTS security_data_state (
  source text PRIMARY KEY,                       -- 'osv:npm','osv:NuGet',…,'kev','epss','eol'
  cursor text,                                   -- last modified timestamp consumed
  record_count integer NOT NULL DEFAULT 0,
  last_success_at timestamptz,                   -- what "data as of" reads
  last_attempt_at timestamptz,
  last_error_code text,                          -- a failureCopy code, never raw text
  claimed_at timestamptz
);

CREATE TABLE IF NOT EXISTS security_data_change_log (
  id serial PRIMARY KEY,
  source text NOT NULL,
  change text NOT NULL CHECK (change IN ('added','modified','withdrawn')),
  record_id text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS security_data_change_log_at ON security_data_change_log (at);
