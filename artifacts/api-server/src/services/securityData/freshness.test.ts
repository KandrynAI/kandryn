import { test } from "node:test";
import assert from "node:assert/strict";
import { FRESHNESS_LIMIT_MS, freshness, freshnessCode } from "./freshness.js";
import { ALERT_AFTER_FAILURES, alertMessage, sourcesToAlert, type AlertableState } from "./alerts.js";
import { describeFailure } from "../failureCopy.js";

const HOUR = 3_600_000;
const now = new Date("2026-12-13T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

test("each source has its own limit, and only a finished load counts", () => {
  assert.equal(FRESHNESS_LIMIT_MS.osv, 48 * HOUR);
  assert.equal(FRESHNESS_LIMIT_MS.kev, 7 * 24 * HOUR);
  assert.equal(FRESHNESS_LIMIT_MS.epss, 3 * 24 * HOUR);
  assert.equal(FRESHNESS_LIMIT_MS.eol, 14 * 24 * HOUR);

  assert.equal(freshness("osv:npm", null, now), "unavailable");
  assert.equal(freshness("osv:npm", ago(48 * HOUR), now), "fresh");
  assert.equal(freshness("osv:npm", ago(48 * HOUR + 1), now), "stale");
  assert.equal(freshness("kev", ago(7 * 24 * HOUR - 1), now), "fresh");
  assert.equal(freshness("kev", ago(7 * 24 * HOUR + 1), now), "stale");
  assert.equal(freshness("epss", ago(3 * 24 * HOUR + 1), now), "stale");
  assert.equal(freshness("eol", ago(13 * 24 * HOUR), now), "fresh");
  assert.equal(freshness("eol", ago(15 * 24 * HOUR), now), "stale");
});

test("stale and unavailable read through failureCopy, with the report's wording", () => {
  assert.equal(freshnessCode("fresh"), null);
  const stale = describeFailure(freshnessCode("stale")!);
  const missing = describeFailure(freshnessCode("unavailable")!);
  assert.equal(stale.code, "security_data_stale");
  assert.equal(stale.sentence, "Vulnerability data is older than usual. Recent advisories may be missing.");
  assert.equal(missing.code, "security_data_unavailable");
  assert.equal(missing.sentence, "Dependency results could not be checked: vulnerability data has not loaded.");
  for (const c of [stale, missing]) assert.equal(c.action, "Kandryn retries automatically.");
});

const state = (over: Partial<AlertableState>): AlertableState => ({
  source: "kev",
  lastSuccessAt: ago(HOUR),
  consecutiveFailures: 0,
  alertedAt: null,
  lastErrorCode: null,
  ...over,
});

test("alerts only for a source gone stale or failing several times, at most once a day", () => {
  assert.deepEqual(sourcesToAlert([state({})], now), []);
  // Never tried (npm before its seed): no alert.
  assert.deepEqual(sourcesToAlert([state({ source: "osv:npm", lastSuccessAt: null })], now), []);
  // One or two failures: still quiet.
  assert.deepEqual(sourcesToAlert([state({ consecutiveFailures: ALERT_AFTER_FAILURES - 1 })], now), []);
  assert.deepEqual(sourcesToAlert([state({ consecutiveFailures: ALERT_AFTER_FAILURES })], now), [{ source: "kev", reason: "failing" }]);
  assert.deepEqual(sourcesToAlert([state({ source: "osv:Go", lastSuccessAt: ago(49 * HOUR) })], now), [{ source: "osv:Go", reason: "stale" }]);
  // Already alerted today: quiet. A day later: again.
  assert.deepEqual(sourcesToAlert([state({ consecutiveFailures: 5, alertedAt: ago(HOUR) })], now), []);
  assert.equal(sourcesToAlert([state({ consecutiveFailures: 5, alertedAt: ago(25 * HOUR) })], now).length, 1);
});

test("the alert names sources and codes, never raw errors", () => {
  const states = [state({ consecutiveFailures: 3, lastErrorCode: "security_data_unavailable" })];
  const m = alertMessage(sourcesToAlert(states, now), states);
  assert.equal(m.subject, "Kandryn security data: 1 source need attention");
  assert.match(m.text, /kev: failed 3 times in a row/);
  assert.match(m.text, /security_data_unavailable/);
});
