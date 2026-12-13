/**
 * How fresh each source's local copy is (SD-1a). Pure.
 *
 * Reads ONLY `last_success_at`, the time a load actually finished, so the
 * data can never claim to be fresher than it is: an attempt that failed, or a
 * load that is still part-way through, moves nothing here.
 */
import type { FailureCode } from "../failureCopy.js";
import type { SecurityDataSource } from "./sources.js";

export type Freshness = "fresh" | "stale" | "unavailable";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Beyond these ages a source reads stale. */
export const FRESHNESS_LIMIT_MS = {
  osv: 48 * HOUR,
  kev: 7 * DAY,
  epss: 3 * DAY,
  eol: 14 * DAY,
} as const;

export function freshnessLimitMs(source: SecurityDataSource): number {
  return source.startsWith("osv:") ? FRESHNESS_LIMIT_MS.osv : FRESHNESS_LIMIT_MS[source as "kev" | "epss" | "eol"];
}

/** Never loaded is unavailable; older than its limit is stale. */
export function freshness(source: SecurityDataSource, lastSuccessAt: Date | null, now: Date): Freshness {
  if (!lastSuccessAt) return "unavailable";
  return now.getTime() - lastSuccessAt.getTime() > freshnessLimitMs(source) ? "stale" : "fresh";
}

/** The failureCopy code a reader shows for a state, or null when fresh. */
export function freshnessCode(f: Freshness): FailureCode | null {
  return f === "fresh" ? null : f === "stale" ? "security_data_stale" : "security_data_unavailable";
}
