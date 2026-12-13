-- 0063_security_data_alerts.sql  (SD-1a follow-up to 0059)
-- The daily security data job alerts only when a source has gone stale or has
-- failed several times in a row, and at most once a day per source. 0059's
-- security_data_state cannot tell "failed once" from "failed six times", and
-- has nowhere to remember that an alert was already sent, so without these
-- two columns a stale source would email on every five-minute tick.
-- Safe to run again.
ALTER TABLE security_data_state ADD COLUMN IF NOT EXISTS consecutive_failures integer NOT NULL DEFAULT 0;
ALTER TABLE security_data_state ADD COLUMN IF NOT EXISTS alerted_at timestamptz;
