import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ADMIN_CHECK_CALLS, ROUTE_ACCESS } from "./routeAccess.js";

/**
 * Every route classified `admin` makes an admin check (TA-3). Source-level,
 * beside routeAccess.guard.test.ts, which this does not change: a settings
 * route moved to `admin` in the table but left with a member's check, or a
 * new one that checks nothing, fails the build.
 */

const ROUTES = fileURLToPath(new URL(".", import.meta.url));
const DECL = /^\s*router\.(get|post|put|patch|delete)\(\s*"([^"]+)"/;

function declaredRoutes(): Array<{ key: string; body: string }> {
  const out: Array<{ key: string; body: string }> = [];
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
      out.push({ key: s.key, body: lines.slice(s.line, end).join("\n") });
    });
  }
  return out;
}

export function adminRoutesWithoutCheck(routes: Array<{ key: string; body: string }>): string[] {
  return routes
    .filter((d) => ROUTE_ACCESS[d.key] === "admin")
    .filter((d) => !ADMIN_CHECK_CALLS.some((call) => d.body.includes(call)))
    .map((d) => d.key);
}

test("every admin route makes an admin check", () => {
  const routes = declaredRoutes();
  assert.ok(routes.filter((d) => ROUTE_ACCESS[d.key] === "admin").length > 40, "found too few admin routes to trust the scan");
  assert.deepEqual(adminRoutesWithoutCheck(routes), []);
});

test("the settings routes TA-3 moved are admin", () => {
  for (const key of [
    "PATCH /projects/:id",
    "DELETE /projects/:id",
    "POST /projects/:id/knowledge/uploads",
    "PATCH /projects/:id/ui-style",
    "POST /projects/:id/domain/extract",
    "POST /repositories",
    "PATCH /repositories/:id",
    "POST /repositories/:repoId/graph/rebuild",
    "POST /teams/:teamId/integrations",
    "POST /teams/:teamId/connections/:connection/move",
    "PATCH /teams/:teamId/settings",
  ]) {
    assert.equal(ROUTE_ACCESS[key], "admin", key);
  }
});

test("the check is caught when it is missing (planted)", () => {
  const planted = [{ key: "PATCH /projects/:id", body: 'router.patch("/projects/:id", async (req, res) => { const access = await projectAccess(req.userId, 1); })' }];
  assert.deepEqual(adminRoutesWithoutCheck(planted), ["PATCH /projects/:id"]);
});
