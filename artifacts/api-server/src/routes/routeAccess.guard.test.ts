import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ROUTE_ACCESS, SHARED_CHECK_CALLS, type RouteClass } from "./routeAccess.js";

/**
 * Every route is classified, and every project read calls the shared check
 * (TA-1). Source-level, like the other guards: a route added without a class,
 * or a project read that loads a project by hand, fails the build.
 */

const ROUTES = fileURLToPath(new URL(".", import.meta.url));
const DECL = /^\s*router\.(get|post|put|patch|delete)\(\s*"([^"]+)"/;

interface Declared {
  key: string;
  file: string;
  body: string;
}

/** Each route declaration with the source from it to the next one. */
function declaredRoutes(): Declared[] {
  const out: Declared[] = [];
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
      out.push({ key: s.key, file: name, body: lines.slice(s.line, end).join("\n") });
    });
  }
  return out;
}

/** Route files mounted before `requireAuth` in routes/index.ts. */
function filesMountedBeforeAuth(): Set<string> {
  const index = readFileSync(join(ROUTES, "index.ts"), "utf8");
  const importOf = new Map<string, string>();
  for (const m of index.matchAll(/import (\w+) from "\.\/(\w+)\.js";/g)) importOf.set(m[1], `${m[2]}.ts`);
  const before = index.slice(0, index.indexOf("router.use(requireAuth)"));
  const files = new Set<string>();
  for (const m of before.matchAll(/router\.use\((\w+)\)/g)) {
    const file = importOf.get(m[1]);
    if (file) files.add(file);
  }
  return files;
}

test("every route is classified, and every classified route exists", () => {
  const declared = declaredRoutes();
  const keys = declared.map((d) => d.key);
  assert.equal(new Set(keys).size, keys.length, "a route is declared twice");
  const missing = keys.filter((k) => !(k in ROUTE_ACCESS));
  assert.deepEqual(missing, [], `routes with no class in routes/routeAccess.ts: ${missing.join(", ")}`);
  const stale = Object.keys(ROUTE_ACCESS).filter((k) => !keys.includes(k));
  assert.deepEqual(stale, [], `classified routes that no longer exist: ${stale.join(", ")}`);
});

test("public and internal routes, and only they, are mounted before requireAuth", () => {
  const early = filesMountedBeforeAuth();
  assert.ok(early.size > 0, "could not read the mount order in routes/index.ts");
  const wrong: string[] = [];
  for (const d of declaredRoutes()) {
    const cls: RouteClass = ROUTE_ACCESS[d.key];
    const unauthenticated = cls === "public" || cls === "internal";
    if (unauthenticated !== early.has(d.file)) wrong.push(`${d.key} (${cls}, ${d.file})`);
  }
  assert.deepEqual(wrong, []);
});

test("every project read calls the shared check", () => {
  const skipped = declaredRoutes()
    .filter((d) => ROUTE_ACCESS[d.key] === "project-read")
    .filter((d) => !SHARED_CHECK_CALLS.some((call) => d.body.includes(call)))
    .map((d) => d.key);
  assert.deepEqual(skipped, [], `project reads that skip services/access.ts: ${skipped.join(", ")}`);
});

test("no project read decides access from the caller's active workspace", () => {
  // The pre-TA-1 shapes: a project matched against req.teamId, or a project
  // or work item filtered to the caller. (A repository with no project is
  // still its connector's alone, so that one predicate is allowed.) Capabilities may still read req.teamId; the read
  // decision may not.
  const forbidden = [
    /project\??\.teamId === req\.teamId/,
    /eq\(projectsTable\.teamId, req\.teamId/,
    /eq\(projectsTable\.userId, req\.userId\)/,
    /eq\(tasksTable\.userId, req\.userId\)/,
  ];
  const offenders = declaredRoutes()
    .filter((d) => ROUTE_ACCESS[d.key] === "project-read")
    .filter((d) => forbidden.some((re) => re.test(d.body)))
    .map((d) => d.key);
  assert.deepEqual(offenders, []);
});
