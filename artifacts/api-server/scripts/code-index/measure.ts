/**
 * The routine index, measured (M-2a). Kept out of the test run.
 *
 * Builds a real index, through the real build service and the real tables,
 * from a scratch checkout of an M repository OUTSIDE this repository, then
 * runs the finder on every task of docs/measurement/m-v1/tasks.json using
 * only the task's title and description, and reports, by task group, how
 * often every expected routine (the task's `touches` and `callers`) is in the
 * top 5, 10 and 20. Also reports the stored size with indexes, the build's
 * time, and the requests a GitHub build would make (the same batching code,
 * counting queries against the checkout instead of the network).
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

const [root, tasksPath] = process.argv.slice(2);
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
  const svc = await import("../../src/services/codeIndexService.js");
  const { githubReadMany } = await import("../../src/services/readMany.js");
  const { findRoutines } = await import("../../src/services/mIndex/finder.js");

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

  const t0 = Date.now();
  const index = await svc.loadFinderIndex(repoId, "user_cimeasure");
  const loadMs = Date.now() - t0;
  if (!index) throw new Error("no index");
  console.log(`  finder view loaded in ${loadMs} ms`);

  type Task = { id: string; group: string; title: string; description: string; touches?: { routine: string }[]; callers?: { routine: string }[] };
  const tasks = (JSON.parse(readFileSync(tasksPath, "utf8")) as { tasks: Task[] }).tasks;
  const groups = new Map<string, { n: number; t5: number; t10: number; t20: number; na: number }>();
  const misses: string[] = [];
  let findMs = 0;
  for (const t of tasks) {
    const g = groups.get(t.group) ?? { n: 0, t5: 0, t10: 0, t20: 0, na: 0 };
    groups.set(t.group, g);
    const expected = [...new Set([...(t.touches ?? []), ...(t.callers ?? [])].map((x) => x.routine).filter(Boolean))];
    if (expected.length === 0) {
      g.na++;
      continue;
    }
    g.n++;
    const s = Date.now();
    const found = findRoutines(`${t.title}\n${t.description}`, index, 20);
    findMs += Date.now() - s;
    const rank = (name: string) => found.findIndex((f) => f.name === name) + 1 || null;
    const ranks = expected.map((e) => ({ e, r: rank(e) }));
    const all = (k: number) => ranks.every((x) => x.r !== null && x.r <= k);
    if (all(5)) g.t5++;
    if (all(10)) g.t10++;
    if (all(20)) g.t20++;
    if (!all(20)) {
      const top = found.slice(0, 3).map((f) => `${f.name}[${f.reasons.map((r) => r.kind).join("+")}]`).join(", ");
      misses.push(`  ${t.id} (${t.group}) expected ${ranks.map((x) => `${x.e}:${x.r ?? "-"}`).join(" ")} | top: ${top}`);
    }
  }
  console.log("FINDER (every expected routine in the top N; title and description only)");
  console.log("  group          tasks  top5  top10  top20  no expected routine");
  let n = 0, a = 0, b = 0, c = 0;
  for (const [name, g] of groups) {
    console.log(`  ${name.padEnd(14)} ${String(g.n).padStart(5)} ${String(g.t5).padStart(5)} ${String(g.t10).padStart(6)} ${String(g.t20).padStart(6)}  ${g.na}`);
    n += g.n; a += g.t5; b += g.t10; c += g.t20;
  }
  console.log(`  ${"all".padEnd(14)} ${String(n).padStart(5)} ${String(a).padStart(5)} ${String(b).padStart(6)} ${String(c).padStart(6)}`);
  console.log(`  ${(findMs / Math.max(n, 1)).toFixed(0)} ms per task`);
  console.log("MISSED (not every expected routine in the top 20)");
  for (const m of misses) console.log(m);
  await pool.end();
}

main().catch(async (err) => {
  console.error(err);
  await pool.end().catch(() => undefined);
  process.exit(1);
});
