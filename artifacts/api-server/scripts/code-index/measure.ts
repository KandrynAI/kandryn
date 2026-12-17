/**
 * The routine index, measured (M-2a, M-2c). Kept out of the test run.
 *
 * Builds a real index, through the real build service and the real tables,
 * from a scratch checkout of an M repository OUTSIDE this repository, then
 * runs the finder on every task of docs/measurement/m-v1/tasks.json using
 * only the task's title and description, and reports, by task group, how
 * often every expected routine (the task's `touches` and `callers`) is in the
 * top 5, 10 and 20, whether the task's package is ranked first and in the
 * top three, and (M-2c) whether every expected routine is in the planner's
 * routine catalog. It does that for the finder without package-first ranking,
 * with it, with owned packages set to the four measured packages, and with
 * owned packages set to each task's own package. Also reports the stored size
 * with indexes, the build's time, and the requests a GitHub build would make
 * (the same batching code, counting queries against the checkout instead of
 * the network). `--reuse` skips the build and measures the index already in
 * the database.
 *
 * It prints counts, routine names from the task file and the finder's
 * reasons; never routine text.
 *
 *   git clone --depth 1 <public VistA-M> /tmp/vista/full
 *   DATABASE_URL=postgres://<throwaway> pnpm exec tsx scripts/code-index/measure.ts \
 *     /tmp/vista/full ../../docs/measurement/m-v1/tasks.json
 *
 * Writes into the database it is given: use a throwaway one. Creates one
 * workspace, project and repository prefixed `ci-measure-` and leaves them,
 * so the size can be read again afterwards.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import type { FindOptions } from "../../src/services/mIndex/finder.js";

const reuse = process.argv.includes("--reuse");
const [root, tasksPath] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!root || !tasksPath) {
  console.log("Usage: measure.ts <checkout> <tasks.json>");
  process.exit(2);
}

function listFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === ".git") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) listFiles(full, out);
    else out.push(relative(root, full).split(sep).join("/"));
  }
  return out;
}

async function main() {
  async function buildIndex(): Promise<number> {
    await db.execute(sql`DELETE FROM repositories WHERE name = 'ci-measure-repo'`);
    await db.execute(sql`DELETE FROM projects WHERE name = 'ci-measure-project'`);
    await db.execute(sql`DELETE FROM team_members WHERE user_id = 'user_cimeasure'`);
    await db.execute(sql`DELETE FROM teams WHERE name = 'ci-measure-team'`);
    const team = await db.execute<{ id: number }>(sql`
      INSERT INTO teams (name, owner_user_id, edition) VALUES ('ci-measure-team', 'user_cimeasure', 'vista') RETURNING id`);
    const teamId = team.rows[0].id;
    await db.execute(sql`INSERT INTO team_members (team_id, user_id, role) VALUES (${teamId}, 'user_cimeasure', 'admin')`);
    const project = await db.execute<{ id: number }>(sql`
      INSERT INTO projects (user_id, name, plm_provider, plm_project_key, team_id, visibility)
      VALUES ('user_cimeasure', 'ci-measure-project', 'jira', 'CIM', ${teamId}, 'team') RETURNING id`);
    const repo = await db.execute<{ id: number }>(sql`
      INSERT INTO repositories (user_id, name, provider, url, default_branch, project_id, stack_profile)
      VALUES ('user_cimeasure', 'ci-measure-repo', 'github', 'https://github.com/example/m', 'main', ${project.rows[0].id},
              '{"language":"m"}'::jsonb) RETURNING id`);
    const repoId = repo.rows[0].id;

    const started = Date.now();
    const queued = await svc.queueBuild(repoId, "admin");
    if (!queued) throw new Error("not queued");
    let ticks = 0;
    let status = "building";
    while (status === "building") {
      ticks++;
      const claimed = await svc.claimBuild(queued.buildId);
      if (!claimed) throw new Error("not claimed");
      // One dispatcher tick's budget for this step, as in production.
      status = await svc.runBuild(claimed, Date.now() + 150_000, async () => source);
    }
    const buildMs = Date.now() - started;
    const build = (
      await db.execute<{ units_indexed: number; units_failed: number; not_units: number; requests: number; paths: number }>(sql`
        SELECT units_indexed, units_failed, not_units, requests, jsonb_array_length(paths) AS paths
          FROM code_index_builds WHERE id = ${queued.buildId}`)
    ).rows[0];
    const sizes = (
      await db.execute<{ t: string; total: string; data: string; idx: string }>(sql`
        SELECT c.relname AS t, pg_total_relation_size(c.oid)::bigint AS total,
               pg_relation_size(c.oid)::bigint AS data, pg_indexes_size(c.oid)::bigint AS idx
          FROM pg_class c WHERE c.relname IN ('code_units','code_packages','code_index_builds')`)
    ).rows;
    const mb = (n: number) => (n / 1024 / 1024).toFixed(1);
    const total = sizes.reduce((s, r) => s + Number(r.total), 0);

    console.log("BUILD");
    console.log(`  status ${status}, ${build.units_indexed} routines, ${build.units_failed} unreadable, ${build.not_units} not routines, of ${build.paths} .m files`);
    console.log(`  ${ticks} tick(s), ${(buildMs / 1000).toFixed(1)} s locally (no network)`);
    console.log(`  requests a GitHub build makes: ${build.requests} file reads (${queries} GraphQL queries) + 1 head + 1 tree`);
    console.log("SIZE");
    for (const r of sizes) console.log(`  ${r.t}: ${mb(Number(r.total))} MB total (${mb(Number(r.data))} MB rows, ${mb(Number(r.idx))} MB indexes)`);
    console.log(`  all three: ${mb(total)} MB`);
    return repoId;
  }

  const svc = await import("../../src/services/codeIndexService.js");
  const { githubReadMany } = await import("../../src/services/readMany.js");
  const { find } = await import("../../src/services/mIndex/finder.js");
  const { buildRoutineCatalog } = await import("../../src/services/mIndex/catalog.js");

  const paths = listFiles(root);
  // The same batching a GitHub build uses, answered from the checkout.
  let queries = 0;
  const graphql = async (_q: string, vars: Record<string, string>) => {
    queries++;
    const repository: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(vars)) {
      if (!/^e\d+$/.test(k)) continue;
      const p = v.slice(v.indexOf(":") + 1);
      try {
        const text = readFileSync(join(root, p), "latin1");
        repository[`f${k.slice(1)}`] = { text, isBinary: false, isTruncated: false, byteSize: Buffer.byteLength(text) };
      } catch {
        repository[`f${k.slice(1)}`] = null;
      }
    }
    return { repository };
  };
  const source = {
    head: async () => "checkout",
    treeAt: async () => ({ paths, truncated: false }),
    readManyAt: (ps: string[], sha: string) =>
      githubReadMany(graphql, "owner", "name", sha, ps, async (p) => ({ content: readFileSync(join(root, p), "latin1") })),
  };

  let repoId: number;
  if (reuse) {
    const r = await db.execute<{ id: number }>(sql`SELECT id FROM repositories WHERE name = 'ci-measure-repo' ORDER BY id DESC LIMIT 1`);
    if (!r.rows[0]) throw new Error("nothing to reuse: run once without --reuse");
    repoId = r.rows[0].id;
  } else {
    repoId = await buildIndex();
  }
  const t0 = Date.now();
  const index = await svc.loadFinderIndex(repoId, "user_cimeasure");
  const loadMs = Date.now() - t0;
  if (!index) throw new Error("no index");
  console.log(`  finder view loaded in ${loadMs} ms`);

  type Task = {
    id: string;
    group: string;
    package: string;
    title: string;
    description: string;
    touches?: { routine: string }[];
    callers?: { routine: string }[];
  };
  const tasks = (JSON.parse(readFileSync(tasksPath, "utf8")) as { tasks: Task[] }).tasks;
  // A task names its package by folder; the index by the package list's name.
  const folders = await db.execute<{ name: string; folder: string | null }>(sql`
    SELECT p.name, p.folder FROM code_packages p
      JOIN code_index_builds b ON b.id = p.build_id
     WHERE b.repository_id = ${repoId} AND b.status IN ('built','partial')`);
  const packageOfFolder = new Map(folders.rows.filter((r) => r.folder).map((r) => [r.folder!.toLowerCase(), r.name]));
  const indexPackage = (t: Task) => packageOfFolder.get(t.package.toLowerCase()) ?? t.package;
  const measured = [...new Set(tasks.map(indexPackage))];

  const tokenRange = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? `smallest ${s[0]}, median ${s[Math.floor((s.length - 1) / 2)]}, largest ${s[s.length - 1]}` : "-";
  };
  type Row = { n: number; t5: number; t10: number; t20: number; pkg1: number; pkg3: number; cat: number; ms: number; misses: string[]; catMisses: string[] };
  const run = (label: string, opts: (t: Task) => FindOptions, withCatalog: boolean): Row => {
    const row: Row = { n: 0, t5: 0, t10: 0, t20: 0, pkg1: 0, pkg3: 0, cat: 0, ms: 0, misses: [], catMisses: [] };
    const catTokens: number[] = [];
    for (const t of tasks) {
      const expected = [...new Set([...(t.touches ?? []), ...(t.callers ?? [])].map((x) => x.routine).filter(Boolean))];
      if (expected.length === 0) continue;
      row.n++;
      const s = Date.now();
      const result = find(`${t.title}\n${t.description}`, index, 20, opts(t));
      row.ms += Date.now() - s;
      const found = result.routines;
      const rank = (name: string) => found.findIndex((f) => f.name === name) + 1 || null;
      const ranks = expected.map((e) => ({ e, r: rank(e) }));
      const all = (k: number) => ranks.every((x) => x.r !== null && x.r <= k);
      if (all(5)) row.t5++;
      if (all(10)) row.t10++;
      if (all(20)) row.t20++;
      const want = indexPackage(t);
      const pkgRank = result.packages.findIndex((p) => p.name === want) + 1 || null;
      if (pkgRank === 1) row.pkg1++;
      if (pkgRank !== null && pkgRank <= 3) row.pkg3++;
      const top = found.slice(0, 3).map((f) => `${f.name}[${[...new Set(f.reasons.map((r) => r.kind))].join("+")}]`).join(", ");
      const pk = result.packages.slice(0, 3).map((p) => p.name).join("; ");
      if (!all(20)) row.misses.push(`  ${t.id} (${t.group}) expected ${ranks.map((x) => `${x.e}:${x.r ?? "-"}`).join(" ")} | package ${pkgRank ?? "-"} | top: ${top} | packages: ${pk}`);
      if (withCatalog) {
        const catalog = buildRoutineCatalog(result, index);
        catTokens.push(catalog.approxTokens);
        const listed = new Set([...catalog.entries.map((e) => e.name), ...catalog.names.map((n) => n.name)]);
        const missing = expected.filter((e) => !listed.has(e));
        if (missing.length === 0) row.cat++;
        else row.catMisses.push(`  ${t.id} (${t.group}) not in catalog: ${missing.join(" ")} | package ${pkgRank ?? "-"} | catalog packages: ${catalog.packages.join("; ")} | ${catalog.entries.length} in full, ${catalog.names.length} by name`);
      }
    }
    const pct = (x: number) => `${x} (${Math.round((100 * x) / Math.max(row.n, 1))}%)`;
    console.log(
      `  ${label.padEnd(44)} ${pct(row.t5).padStart(9)} ${pct(row.t10).padStart(9)} ${pct(row.t20).padStart(9)} ${pct(row.pkg1).padStart(9)} ${pct(row.pkg3).padStart(9)}` +
        (withCatalog ? `   catalog ${pct(row.cat)}, tokens ${tokenRange(catTokens)}` : ""),
    );
    return row;
  };
  console.log(`FINDER (${tasks.length} tasks; every expected routine in the top N; title and description only)`);
  console.log(`  ${"".padEnd(44)} ${"top 5".padStart(9)} ${"top 10".padStart(9)} ${"top 20".padStart(9)} ${"pkg 1st".padStart(9)} ${"pkg top3".padStart(9)}`);
  run("b. comments and extra signals", () => ({ packageFirst: false }), false);
  const c = run("c. + package-first ranking", () => ({}), true);
  const d = run("d. + owned = the four measured packages", () => ({ owned: { packages: measured, prefixes: [] } }), true);
  const e = run("e. owned = the task's own package only", (t) => ({ owned: { packages: [indexPackage(t)], prefixes: [] } }), true);
  console.log(`  tasks with an expected routine: ${c.n}; ${(c.ms / Math.max(c.n, 1)).toFixed(0)} ms per task (c)`);
  for (const [name, row] of [["c", c], ["d", d], ["e", e]] as const) {
    console.log(`MISSED in row ${name} (not every expected routine in the top 20)`);
    for (const m of row.misses) console.log(m);
    console.log(`NOT IN THE CATALOG, row ${name}`);
    for (const m of row.catMisses) console.log(m);
  }
  await pool.end();
}

main().catch(async (err) => {
  console.error(err);
  await pool.end().catch(() => undefined);
  process.exit(1);
});
