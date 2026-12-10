-- 0055_model_settings.sql
--
-- Models from settings, with automatic update.
--
-- Three PLATFORM tables. They hold no user, team or project id and describe the
-- deployment, not a customer. Only the server's model settings module, the
-- model update job and the CRON_SECRET-guarded internal routes touch them; no
-- route behind requireAuth reads or writes them.
--
-- Additive and idempotent. Apply in the Supabase SQL editor BEFORE deploying.
-- Without the tables every read falls back to the defaults in code (logged
-- once per instance) and the scheduled check fails quietly, so nothing breaks,
-- but nothing is managed either.
--
-- No rows are inserted here. The scheduled job seeds model_settings from the
-- defaults in code on its first run, so the ids live in one place.

CREATE TABLE IF NOT EXISTS model_settings (
  purpose          text PRIMARY KEY,
  provider         text NOT NULL,
  model_id         text NOT NULL,
  fallback_ids     jsonb NOT NULL DEFAULT '[]'::jsonb,
  family           text NOT NULL,
  auto_update      boolean NOT NULL DEFAULT true,
  status           text NOT NULL DEFAULT 'unchecked',
  last_checked_at  timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       text NOT NULL DEFAULT 'seed',
  CONSTRAINT model_settings_provider_valid CHECK (provider IN ('anthropic', 'openai')),
  CONSTRAINT model_settings_status_valid CHECK (status IN ('ok', 'missing', 'failing', 'unchecked')),
  CONSTRAINT model_settings_updated_by_valid CHECK (updated_by IN ('system', 'admin', 'seed'))
);

-- Append only. One row per change of a purpose's model.
CREATE TABLE IF NOT EXISTS model_change_log (
  id          serial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  purpose     text NOT NULL,
  from_model  text,
  to_model    text NOT NULL,
  reason      text NOT NULL,
  actor       text NOT NULL,
  detail      jsonb
);
CREATE INDEX IF NOT EXISTS model_change_log_at_idx ON model_change_log (at);

-- One row per provider: the last model list, and the check's claim.
CREATE TABLE IF NOT EXISTS model_provider_state (
  provider    text PRIMARY KEY,
  listed_ids  jsonb,
  listed_at   timestamptz,
  claimed_at  timestamptz
);
