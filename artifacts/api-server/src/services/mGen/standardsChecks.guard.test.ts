/**
 * M-4: the standards checker is advice and never a gate.
 *
 * The commit, the auto-commit choice, the security gate and its status, the
 * override and the run-order gate behave exactly as before. Types cannot hold
 * that, so this does:
 *
 * 1. Only the files that write, rank, count or show the findings may name
 *    them, and only `standardsChecks.ts` may import the checker itself.
 * 2. The commit and gate files never mention them, and neither do the commit
 *    function, the auto-commit choice or the commit and security routes inside
 *    the larger files that are allowed to name them elsewhere.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(new URL(".", import.meta.url).pathname, "..", "..");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return files(p);
    return n.endsWith(".ts") && !n.endsWith(".test.ts") ? [p] : [];
  });
}

/** Any way of reaching the findings or the checker. */
const REACH = /mCheck\b|mCheck\/|standardsChecks|mStandards|StoredMCheck|StoredMFinding|applyStandardsChecks/;
const CHECKER = /mCheck\/|from "\.\/checkRoutine/;

const ALLOWED = new Set([
  "services/mGen/standardsChecks.ts", // runs the checker, stores and reads its findings
  "services/aiService.ts", // calls it after the M rules; the M ranking line
  "services/runService.ts", // the per-run counts on the manifest
  "services/mGen/personChecks.ts", // the run page section, inside the M view
  "routes/runs.ts", // serves the section, the counts and the runbook list
]);

/** Whole files on the commit and gate paths. */
const GATE_FILES = [
  "services/pinnedCommit.ts",
  "services/commitResolver.ts",
  "services/sequenceGate.ts",
  "services/aegisService.ts",
  "services/aegisRegions.ts",
  "services/aegisOverrideService.ts",
  "services/securityStatus.ts",
  "services/postCommitClaim.ts",
  "services/scheduledDispatch.ts",
  "services/gitService.ts",
];

/** The source of one top-level function or route, from its start to the next top-level declaration. */
function slice(rel: string, start: string): string {
  const text = readFileSync(join(SRC, rel), "utf8");
  const at = text.indexOf(start);
  assert.ok(at >= 0, `${rel}: ${start} not found`);
  const rest = text.slice(at + start.length);
  const next = rest.search(/\n(\/\*\*|export |async function |function |router\.(get|post|put|patch|delete)\()/);
  return start + (next === -1 ? rest : rest.slice(0, next));
}

const SLICES: [string, string][] = [
  ["services/runService.ts", "export async function commitFromSuggestion("],
  ["services/aiService.ts", "export function pickAutoCommit("],
  ["routes/runs.ts", 'router.post("/runs/:id/commit"'],
  ["routes/runs.ts", 'router.post("/runs/:id/security"'],
  ["routes/runs.ts", 'router.post("/runs/:id/security/override"'],
];

test("only the files that write, rank, count or show the findings name them", () => {
  for (const f of files(SRC)) {
    const rel = relative(SRC, f).split("\\").join("/");
    if (ALLOWED.has(rel) || rel.startsWith("services/mCheck/")) continue;
    assert.ok(!REACH.test(readFileSync(f, "utf8")), `${rel} reaches the M standards findings`);
  }
});

test("only standardsChecks.ts imports the checker", () => {
  for (const f of files(SRC)) {
    const rel = relative(SRC, f).split("\\").join("/");
    if (rel === "services/mGen/standardsChecks.ts" || rel.startsWith("services/mCheck/")) continue;
    assert.ok(!CHECKER.test(readFileSync(f, "utf8")), `${rel} imports the M standards checker`);
  }
});

test("the commit and gate code never reads the findings", () => {
  for (const rel of GATE_FILES) {
    assert.ok(!REACH.test(readFileSync(join(SRC, rel), "utf8")), `${rel} reads the M standards findings`);
  }
  for (const [rel, start] of SLICES) {
    assert.ok(!REACH.test(slice(rel, start)), `${rel} ${start} reads the M standards findings`);
  }
});
