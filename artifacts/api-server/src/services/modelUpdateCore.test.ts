import { test } from "node:test";
import assert from "node:assert/strict";
import {
  alertText,
  checkPurpose,
  familyOf,
  isDue,
  needsAlert,
  nextFallbacks,
  orderForCheck,
  parseClaudeId,
  updateCandidates,
  type SettingRow,
} from "./modelUpdateCore.js";
import { NEVER_AUTO_UPDATE } from "./modelIds.js";

// Exempt from modelIds.guard.test.ts: the family rule is a rule about the SHAPE
// of real ids, and testing it needs ids written out.

const LISTED = new Set([
  "claude-sonnet-5",
  "claude-sonnet-5-5",
  "claude-sonnet-6",
  "claude-sonnet-6-1",
  "claude-sonnet-7-20271101",
  "claude-sonnet-8-preview",
  "claude-opus-7",
  "claude-haiku-6",
  "claude-fable-5",
  "claude-fable-5-1",
  "claude-opus-5",
  "gpt-4o",
  "gpt-4.1",
  "gpt-4o-2024-11-20",
]);

function row(over: Partial<SettingRow> = {}): SettingRow {
  return {
    purpose: "ranking",
    provider: "anthropic",
    modelId: "claude-sonnet-5-5",
    fallbackIds: [],
    family: "sonnet",
    autoUpdate: true,
    status: "ok",
    lastCheckedAt: null,
    ...over,
  };
}

const passing = (ids: string[]) => async (id: string) => ids.includes(id);

test("an id is read by its shape", () => {
  assert.deepEqual(parseClaudeId("claude-sonnet-5-5"), { line: "sonnet", major: 5, minor: 5, dated: false });
  assert.deepEqual(parseClaudeId("claude-opus-5"), { line: "opus", major: 5, minor: 0, dated: false });
  assert.deepEqual(parseClaudeId("claude-haiku-4-5-20251001"), { line: "haiku", major: 4, minor: 5, dated: true });
  assert.deepEqual(parseClaudeId("claude-sonnet-5-20261001"), { line: "sonnet", major: 5, minor: 0, dated: true });
  for (const id of ["claude-3-5-sonnet-20241022", "claude-mythos-preview", "claude-sonnet-8-preview", "claude-sonnet-latest", "gpt-4o", "claude-code"]) {
    assert.equal(parseClaudeId(id), null, id);
  }
});

test("the family is the line for Claude and the undated alias for OpenAI", () => {
  assert.equal(familyOf("anthropic", "claude-sonnet-5-5"), "sonnet");
  assert.equal(familyOf("anthropic", "claude-fable-5"), "fable");
  assert.equal(familyOf("openai", "gpt-4o"), "gpt-4o");
  assert.equal(familyOf("openai", "gpt-4o-2024-11-20"), "gpt-4o");
});

test("update candidates: same family, newer, undated, not a preview; newest first", () => {
  assert.deepEqual(updateCandidates(row(), LISTED), ["claude-sonnet-6-1", "claude-sonnet-6"]);
  // Never crosses family: opus 7 and haiku 6 are newer by number and never offered.
  assert.ok(!updateCandidates(row(), LISTED).some((id) => !id.startsWith("claude-sonnet-")));
  // Nothing newer than the newest.
  assert.deepEqual(updateCandidates(row({ modelId: "claude-sonnet-6-1" }), LISTED), []);
  // OpenAI never has a candidate.
  assert.deepEqual(updateCandidates(row({ provider: "openai", modelId: "gpt-4o", family: "gpt-4o" }), LISTED), []);
  // A row whose family disagrees with its own id is left alone rather than guessed at.
  assert.deepEqual(updateCandidates(row({ family: "opus" }), LISTED), []);
});

test("worked examples of the newer rule", () => {
  // 1. Sonnet 5.5 with Sonnet 6 and 6.1 listed: 6.1 first.
  assert.equal(updateCandidates(row(), LISTED)[0], "claude-sonnet-6-1");
  // 2. Fable 5 with Fable 5.1 listed: a candidate, but only for a row that updates.
  assert.deepEqual(updateCandidates(row({ modelId: "claude-fable-5", family: "fable" }), LISTED), ["claude-fable-5-1"]);
  // 3. Sonnet 6.1 with a dated Sonnet 7 and a Sonnet 8 preview listed: neither.
  assert.deepEqual(updateCandidates(row({ modelId: "claude-sonnet-6-1" }), LISTED), []);
});

test("failover takes the first listed fallback that passes, and keeps the old id first", async () => {
  const r = row({ modelId: "claude-sonnet-4-5", fallbackIds: ["claude-sonnet-9", "claude-sonnet-5", "claude-sonnet-5-5"], autoUpdate: false });
  const out = await checkPurpose(r, LISTED, passing(["claude-sonnet-5-5"]), { neverAutoUpdate: false });
  assert.equal(out.to, "claude-sonnet-5-5");
  assert.equal(out.reason, "failover");
  assert.equal(out.status, "ok");
  // Unlisted first fallback is skipped without a call; the listed one that failed is recorded.
  assert.deepEqual(out.tried, [
    { id: "claude-sonnet-5", passed: false },
    { id: "claude-sonnet-5-5", passed: true },
  ]);
  assert.deepEqual(out.fallbackIds, ["claude-sonnet-4-5", "claude-sonnet-9", "claude-sonnet-5"]);
});

test("failover with no passing fallback changes nothing and reports failing", async () => {
  const r = row({ modelId: "claude-sonnet-4-5", fallbackIds: ["claude-sonnet-5"], autoUpdate: false });
  const out = await checkPurpose(r, LISTED, passing([]), { neverAutoUpdate: false });
  assert.equal(out.to, null);
  assert.equal(out.status, "failing");
  assert.ok(out.problem);
  assert.deepEqual(out.fallbackIds, ["claude-sonnet-5"]);
});

test("a smoke test that throws counts as a failure, never as a pass", async () => {
  const r = row({ modelId: "claude-sonnet-4-5", fallbackIds: ["claude-sonnet-5"], autoUpdate: false });
  const out = await checkPurpose(r, LISTED, async () => { throw new Error("boom"); }, { neverAutoUpdate: false });
  assert.equal(out.to, null);
  assert.deepEqual(out.tried, [{ id: "claude-sonnet-5", passed: false }]);
});

test("update takes the newest candidate that passes, skipping one that fails", async () => {
  const out = await checkPurpose(row(), LISTED, passing(["claude-sonnet-6"]), { neverAutoUpdate: false });
  assert.equal(out.to, "claude-sonnet-6");
  assert.equal(out.reason, "update");
  assert.deepEqual(out.tried, [
    { id: "claude-sonnet-6-1", passed: false },
    { id: "claude-sonnet-6", passed: true },
  ]);
  assert.deepEqual(out.fallbackIds, ["claude-sonnet-5-5"]);
});

test("update is off when the row says so, and never runs for the zero-retention purpose", async () => {
  let calls = 0;
  const count = async () => { calls++; return true; };
  const off = await checkPurpose(row({ autoUpdate: false }), LISTED, count, { neverAutoUpdate: false });
  assert.equal(off.to, null);
  const zdr = await checkPurpose(
    row({ purpose: "aegis_zdr", modelId: "claude-fable-5", family: "fable", autoUpdate: true }),
    LISTED,
    count,
    { neverAutoUpdate: true },
  );
  assert.equal(zdr.to, null);
  assert.equal(zdr.status, "ok");
  assert.equal(calls, 0);
});

test("neither security purpose ever auto-updates, whatever its settings row says (SEC-1)", async () => {
  assert.ok(NEVER_AUTO_UPDATE.has("aegis"));
  assert.ok(NEVER_AUTO_UPDATE.has("aegis_zdr"));
  for (const purpose of ["aegis", "aegis_zdr"] as const) {
    let calls = 0;
    const out = await checkPurpose(
      row({ purpose, modelId: "claude-fable-5", family: "fable", autoUpdate: true }),
      LISTED,
      async () => { calls++; return true; },
      { neverAutoUpdate: NEVER_AUTO_UPDATE.has(purpose) },
    );
    assert.equal(out.to, null, purpose);
    assert.equal(out.reason, null, purpose);
    assert.equal(calls, 0, purpose);
  }
  // Without the lock the same row would move, so the lock is what holds it.
  const unlocked = await checkPurpose(
    row({ purpose: "aegis", modelId: "claude-fable-5", family: "fable", autoUpdate: true }),
    LISTED,
    async () => true,
    { neverAutoUpdate: false },
  );
  assert.notEqual(unlocked.to, null);
});

test("the zero-retention purpose still fails over within its fallbacks", async () => {
  const zdr = row({ purpose: "aegis_zdr", modelId: "claude-opus-4-1", family: "opus", fallbackIds: ["claude-opus-5"], autoUpdate: false });
  const out = await checkPurpose(zdr, LISTED, passing(["claude-opus-5", "claude-opus-7"]), { neverAutoUpdate: true });
  assert.equal(out.to, "claude-opus-5");
  assert.equal(out.reason, "failover");
});

test("a flagged purpose whose model passes for Kandryn's key goes back to ok, unchanged", async () => {
  const out = await checkPurpose(row({ status: "failing", autoUpdate: false }), LISTED, passing(["claude-sonnet-5-5"]), {
    neverAutoUpdate: false,
  });
  assert.equal(out.to, null);
  assert.equal(out.status, "ok");
  assert.equal(out.problem, null);
});

test("a flagged purpose whose model fails its smoke test fails over", async () => {
  const out = await checkPurpose(
    row({ status: "failing", fallbackIds: ["claude-sonnet-5"], autoUpdate: false }),
    LISTED,
    passing(["claude-sonnet-5"]),
    { neverAutoUpdate: false },
  );
  assert.equal(out.to, "claude-sonnet-5");
  assert.equal(out.reason, "failover");
});

test("a missing model with no fallback is rescued by an update when the row allows one", async () => {
  const out = await checkPurpose(row({ modelId: "claude-sonnet-5-2" }), LISTED, passing(["claude-sonnet-6-1"]), {
    neverAutoUpdate: false,
  });
  assert.equal(out.to, "claude-sonnet-6-1");
  assert.equal(out.reason, "update");
});

test("due means never checked, flagged, or checked a day ago", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  assert.equal(isDue({ lastCheckedAt: null }, now), true);
  assert.equal(isDue({ lastCheckedAt: new Date("2026-12-10T00:00:00Z") }, now), false);
  assert.equal(isDue({ lastCheckedAt: new Date("2026-12-09T12:00:00Z") }, now), true);
});

test("missing purposes are checked first, then flagged ones, and recent ones not at all", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const old = new Date("2026-12-08T00:00:00Z");
  const recent = new Date("2026-12-10T11:00:00Z");
  const rows = [
    row({ purpose: "a", lastCheckedAt: old }),
    row({ purpose: "b", status: "failing", lastCheckedAt: null }),
    row({ purpose: "c", modelId: "claude-sonnet-4-5", lastCheckedAt: old }),
    row({ purpose: "d", lastCheckedAt: recent }),
  ];
  assert.deepEqual(orderForCheck(rows, LISTED, now).map((r) => r.purpose), ["c", "b", "a"]);
});

test("nextFallbacks puts the previous id first and drops duplicates of either", () => {
  assert.deepEqual(nextFallbacks("x", "y", ["y", "z", "x"]), ["x", "z"]);
});

test("an alert goes out for a change, or for a problem that is new, not for one already reported", () => {
  const changed = { purpose: "ranking", from: "a", to: "b", reason: "update" as const, status: "ok" as const, fallbackIds: [], tried: [{ id: "b", passed: true }], problem: null };
  const stillFailing = { purpose: "review", from: "a", to: null, reason: null, status: "failing" as const, fallbackIds: [], tried: [], problem: "gone" };
  assert.equal(needsAlert([changed], new Map()), true);
  assert.equal(needsAlert([stillFailing], new Map([["review", "ok"]])), true);
  assert.equal(needsAlert([stillFailing], new Map([["review", "failing"]])), false);

  const { subject, text } = alertText([changed, stillFailing], "anthropic");
  assert.match(subject, /1 changed, 1 need attention/);
  assert.match(text, /ranking: a -> b \(reason: update; smoke test passed\)/);
  assert.match(text, /review: a, status failing\. gone/);
});
