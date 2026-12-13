/**
 * When the security data job emails the platform operator (SD-1a). Pure.
 *
 * Only for a source that has gone stale (it loaded once and is now older than
 * its limit) or has failed several times in a row, and at most once a day per
 * source: a success clears `alerted_at`, so the next problem is reported at
 * once. Normal success never alerts, and a source nobody has tried to load
 * yet (npm before its seed) does not alert either.
 */
import { freshness } from "./freshness.js";
import type { SecurityDataSource } from "./sources.js";

export const ALERT_AFTER_FAILURES = 3;
export const ALERT_REPEAT_MS = 24 * 60 * 60 * 1000;

export interface AlertableState {
  source: string;
  lastSuccessAt: Date | null;
  consecutiveFailures: number;
  alertedAt: Date | null;
  lastErrorCode: string | null;
}

export interface SourceAlert {
  source: SecurityDataSource;
  reason: "stale" | "failing";
}

export function sourcesToAlert(states: readonly AlertableState[], now: Date): SourceAlert[] {
  const out: SourceAlert[] = [];
  for (const s of states) {
    const source = s.source as SecurityDataSource;
    if (s.alertedAt && now.getTime() - s.alertedAt.getTime() < ALERT_REPEAT_MS) continue;
    if (s.consecutiveFailures >= ALERT_AFTER_FAILURES) out.push({ source, reason: "failing" });
    else if (freshness(source, s.lastSuccessAt, now) === "stale") out.push({ source, reason: "stale" });
  }
  return out;
}

/** The one email a tick may send. Goes to the platform operator only, never to a customer. */
export function alertMessage(alerts: readonly SourceAlert[], states: readonly AlertableState[]): { subject: string; text: string } {
  const bySource = new Map(states.map((s) => [s.source, s]));
  const lines = alerts.map((a) => {
    const s = bySource.get(a.source);
    const last = s?.lastSuccessAt ? s.lastSuccessAt.toISOString() : "never";
    const why = a.reason === "failing" ? `failed ${s?.consecutiveFailures ?? 0} times in a row` : "older than its freshness limit";
    return `- ${a.source}: ${why}. Last loaded: ${last}. Error code: ${s?.lastErrorCode ?? "none"}.`;
  });
  return {
    subject: `Kandryn security data: ${alerts.length} source${alerts.length === 1 ? "" : "s"} need attention`,
    text: [
      "The daily vulnerability data refresh needs attention.",
      "",
      ...lines,
      "",
      "Stored data is left as it was. Details are in the server log under the source name, and GET /api/internal/security-data shows every source.",
    ].join("\n"),
  };
}
