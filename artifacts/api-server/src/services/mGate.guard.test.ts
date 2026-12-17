/**
 * M-1: every route that would send a repository's code to a model asks the M
 * generation gate first, and every service that starts such work checks it
 * again. Text-level, like the other guards: the gate's behaviour is tested
 * against real routes in scripts/m1-verify.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

/** Route file, then the routes in it that must call the gate. */
const GATED: Record<string, string[]> = {
  "../routes/runs.ts": [
    "/work-items/:id/runs",
    "/runs/:id/execute",
    "/runs/:id/plan/revise",
    "/runs/:id/plan/regenerate",
    "/runs/:id/plan/approve",
    "/runs/:runId/suggestions/:suggestionId/screen-mockup",
    "/runs/:runId/suggestions/:suggestionId/behavior-table",
    "/runs/:id/review",
    "/runs/:id/remediation-draft",
    "/runs/:id/security",
    "/runs/:id/runbook",
    "/runs/:id/security/remediate",
  ],
  "../routes/tests.ts": ["/work-items/:id/tests/generate"],
  "../routes/baseline.ts": ["/repositories/:repoId/baseline", "/repositories/:repoId/baseline/estimate"],
  "../routes/review.ts": ["/repositories/:repoId/review", "/repositories/:repoId/review/estimate"],
};

/** The handler's text: from its `router.<verb>("path",` to the next route. */
function handler(src: string, path: string): string | null {
  const re = new RegExp(`router\\.(get|post|put|patch|delete)\\("${path.replace(/[/:]/g, (c) => `\\${c}`)}",`);
  const m = re.exec(src);
  if (!m) return null;
  const rest = src.slice(m.index + 1);
  const next = rest.search(/\nrouter\.(get|post|put|patch|delete)\(/);
  return next < 0 ? rest : rest.slice(0, next);
}

test("every model-calling route asks the M generation gate", () => {
  for (const [file, paths] of Object.entries(GATED)) {
    const src = read(file);
    for (const path of paths) {
      const body = handler(src, path);
      assert.ok(body, `${file} has no route ${path}`);
      assert.match(body!, /refuseMGeneration(ForRun)?\(res,/, `${file} ${path} does not call the M generation gate`);
    }
  }
});

test("the services that start model work check the gate again", () => {
  const run = read("./runService.ts");
  assert.equal(
    (run.match(/mGenerationRefusal\(run\.projectId, repo\.stackProfile, "generation"\)/g) ?? []).length,
    2,
    "executeRun and regenerateFromPlan",
  );
  const scans: Record<string, string> = {
    "./baselineScanService.ts": "repository_security_scan",
    "./reviewScanService.ts": "repository_code_review",
  };
  for (const [f, action] of Object.entries(scans)) {
    const re = new RegExp(
      `mGenerationRefusal\\(target\\.project\\?\\.id \\?\\? target\\.repo\\.projectId, target\\.repo\\.stackProfile, "${action}"\\)`,
    );
    assert.match(read(f), re, f);
  }
});

test("each gated route names the action it asks about (M-3a)", () => {
  // Refused for M even with the operator switch on: these must name their own
  // action, never "generation", or the switch would let them through.
  const refused: Array<[string, string, string]> = [
    ["../routes/tests.ts", "/work-items/:id/tests/generate", "test_generation"],
    ["../routes/baseline.ts", "/repositories/:repoId/baseline", "repository_security_scan"],
    ["../routes/review.ts", "/repositories/:repoId/review", "repository_code_review"],
    ["../routes/runs.ts", "/runs/:runId/suggestions/:suggestionId/screen-mockup", "screen_mockup"],
    ["../routes/runs.ts", "/runs/:runId/suggestions/:suggestionId/behavior-table", "behavior_table"],
    ["../routes/runs.ts", "/runs/:id/remediation-draft", "remediation"],
    ["../routes/runs.ts", "/runs/:id/security/remediate", "remediation"],
  ];
  for (const [file, path, action] of refused) {
    assert.match(handler(read(file), path)!, new RegExp(`refuseMGeneration(ForRun)?\\(res,[^;]*"${action}"\\)`), `${path} asks about ${action}`);
  }
});

test("the switch is one constant in the shared edition module, off", () => {
  const src = read("../../../../shared/types/edition.ts");
  assert.match(src, /export const M_GENERATION_READY: boolean = false;/);
});
