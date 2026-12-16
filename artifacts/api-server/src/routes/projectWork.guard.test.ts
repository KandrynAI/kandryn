import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ROUTE_ACCESS, WORK_CHECK_CALLS } from "./routeAccess.js";

/**
 * Every project-work route (TA-4, TA-5) decides access from the project being
 * acted on, through services/projectWork.ts, and reads work items and runs by
 * project, never by the caller. Source-level, like the other route guards.
 */

const ROUTES = fileURLToPath(new URL(".", import.meta.url));
const DECL = /^\s*router\.(get|post|put|patch|delete)\(\s*"([^"]+)"/;

function bodies(): Map<string, string> {
  const out = new Map<string, string>();
  for (const name of readdirSync(ROUTES)) {
    if (!name.endsWith(".ts") || name.endsWith(".test.ts") || name === "index.ts" || name === "routeAccess.ts") continue;
    const lines = readFileSync(join(ROUTES, name), "utf8").split("\n");
    const starts: Array<{ line: number; key: string }> = [];
    lines.forEach((l, i) => {
      const m = DECL.exec(l);
      if (m) starts.push({ line: i, key: `${m[1].toUpperCase()} ${m[2]}` });
    });
    starts.forEach((s, i) => {
      const end = i + 1 < starts.length ? starts[i + 1].line : lines.length;
      out.set(s.key, lines.slice(s.line, end).join("\n"));
    });
  }
  return out;
}

const FORBIDDEN = [
  /eq\(tasksTable\.userId, req\.userId\)/,
  /eq\(projectsTable\.userId, req\.userId\)/,
  /project\??\.teamId === req\.teamId/,
  /eq\(projectsTable\.teamId, req\.teamId/,
  /eq\(runsTable\.userId, req\.userId\)/,
];

/** The offenders among the given route bodies. */
function offenders(routes: Map<string, string>, keys: string[]): string[] {
  return keys.filter((k) => {
    const body = routes.get(k) ?? "";
    return !WORK_CHECK_CALLS.some((c) => body.includes(c)) || FORBIDDEN.some((re) => re.test(body));
  });
}

const workRoutes = Object.entries(ROUTE_ACCESS)
  .filter(([, c]) => c === "project-work")
  .map(([k]) => k);

test("the daily delivery routes are classified project-work", () => {
  for (const key of [
    "POST /projects/:id/sync",
    "POST /projects/:id/work-items",
    "PATCH /work-items/:id",
    "POST /work-items/:id/breakdown",
    "POST /work-items/:id/push-to-plm",
  ]) {
    assert.equal(ROUTE_ACCESS[key], "project-work", key);
  }
});

test("the delivery work on a run is classified project-work (TA-5)", () => {
  for (const key of [
    "POST /work-items/:id/runs",
    "POST /runs/:id/execute",
    "GET /runs/:id/tree",
    "POST /runs/:id/plan/revise",
    "POST /runs/:id/plan/regenerate",
    "POST /runs/:id/plan/approve",
    "POST /runs/:id/plan/reject",
    "POST /runs/:id/cancel",
    "POST /runs/:id/commit",
    "POST /runs/:id/review",
    "POST /runs/:id/remediation-draft",
    "POST /runs/:id/security",
    "POST /runs/:id/runbook",
    "POST /runs/:id/security/remediate",
    "POST /runs/:runId/suggestions/:suggestionId/screen-mockup",
    "POST /runs/:runId/suggestions/:suggestionId/behavior-table",
    "POST /work-items/:id/sequence-check",
    "POST /work-items/:id/sequence-check/:checkId/impact",
    "POST /work-items/:id/sequence-check/:checkId/event",
    "POST /work-items/:id/tests/generate",
    "POST /work-items/:id/tests/commit-script",
    "POST /work-items/:id/tests/push",
  ]) {
    assert.equal(ROUTE_ACCESS[key], "project-work", key);
  }
  // The gate override keeps its own policy.
  assert.equal(ROUTE_ACCESS["POST /runs/:id/security/override"], "project-write");
});

test("every project-work route uses the project check and reads items by project", () => {
  assert.deepEqual(offenders(bodies(), workRoutes), []);
});

test("the guard catches a route that skips the check or filters by the caller", () => {
  const planted = new Map([
    ["A", `router.patch("/x", async (req, res) => { await db.select().from(tasksTable); })`],
    ["B", `router.patch("/y", async (req, res) => { await requireWorkItemWork(req.userId, res, 1); and(eq(tasksTable.userId, req.userId)); })`],
    ["C", `router.patch("/z", async (req, res) => { await requireWorkItemWork(req.userId, res, 1); })`],
    ["D", `router.post("/r", async (req, res) => { await requireRunWork(req.userId, res, 1); and(eq(runsTable.userId, req.userId)); })`],
    ["E", `router.post("/s", async (req, res) => { await requireRunWork(req.userId, res, 1); })`],
  ]);
  assert.deepEqual(offenders(planted, ["A", "B", "C", "D", "E"]), ["A", "B", "D"]);
});
