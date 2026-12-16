/**
 * SD-1c: dependency findings never reach the security gate.
 *
 * The kandryn/security status, the scan's finding counts, the override and
 * the commit path stay exactly as they were: dependency results are shown
 * beside them, in their own table, and decide nothing. Types cannot hold
 * that, so this does:
 *
 * 1. Only the files that write or serve the findings may name them: the
 *    match service, its dispatcher step and its route. Anything else that
 *    imports the service, the table or the matcher fails the build.
 * 2. The gate, status, override, scan and commit files never mention them,
 *    by import or by SQL, whatever the list in (1) says.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(new URL(".", import.meta.url).pathname, "..");
const SHARED = join(SRC, "..", "..", "..", "shared", "types");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return files(p);
    return n.endsWith(".ts") && !n.endsWith(".test.ts") ? [p] : [];
  });
}

/**
 * Any way of reaching the findings: the service, the table (by either name)
 * or the matcher. SD-2: the secrets check's results sit beside them under the
 * same rule, so its modules and functions are named here too.
 */
const REACH =
  /dependencyMatchService|dependencyFindingsTable|dependency_findings|dependencies\/matchCore|findingCounts\s*\(|dependencyFindings\s*\(|secretsCheck(?:Service)?\b|secretsForRun|checkAddedLines/;

const ALLOWED = new Set([
  "services/dependencyMatchService.ts",
  "routes/dependencies.ts",
  "routes/internal.ts",
  // SD-2: the secrets check, its database half and its own route.
  "services/secretsCheck.ts",
  "services/secretsCheckService.ts",
  "routes/runSecrets.ts",
]);

/** The gate, its status, its override, the scan and the commit path. */
const GATE_FILES = [
  "services/aegisService.ts",
  "services/aegisRegions.ts",
  "services/aegisOverrideService.ts",
  "services/aegisPlmService.ts",
  "services/securityStatus.ts",
  "services/postCommitClaim.ts",
  "services/pinnedCommit.ts",
  "services/commitResolver.ts",
  "services/runService.ts",
  "routes/runs.ts",
];

test("only the match service, its dispatcher step and its route reach dependency findings", () => {
  for (const f of files(SRC)) {
    const rel = relative(SRC, f).split("\\").join("/");
    if (ALLOWED.has(rel)) continue;
    assert.ok(!REACH.test(readFileSync(f, "utf8")), `${rel} reaches dependency findings`);
  }
});

test("the gate, status, override, scan and commit files never mention dependency findings", () => {
  for (const rel of GATE_FILES) {
    const text = readFileSync(join(SRC, rel), "utf8");
    assert.ok(!REACH.test(text), `${rel} reaches dependency findings`);
    assert.ok(!/dependencyInventoryService|repository_dependencies|repositoryDependenciesTable/.test(text), `${rel} reads the dependency inventory`);
  }
  for (const n of ["aegisCounts.ts", "aegisResult.ts"]) {
    assert.ok(!REACH.test(readFileSync(join(SHARED, n), "utf8")), `shared/types/${n} reaches dependency findings`);
  }
});
