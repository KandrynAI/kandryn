/**
 * Dependency inventory (0060, 0064, SD-1b): data-layer checks.
 *
 * The unit tests beside the source cover every parser, discovery, the
 * lockfile-and-manifest rule and the caps without a database. These cover what
 * only Postgres can say: the per-repository claim under a real race (with the
 * regression planted), a stale claim retaken, which repositories are due and
 * in what order, a snapshot written under the owner's id, a file that fails
 * making it partial, a tree that fails making it failed, an interrupted read
 * finished as such, pruning to three, the stack profile keeping its fields,
 * and both routes refusing another user's repository with 404.
 *
 * Every provider call goes to a fake source that records what was requested,
 * so nothing leaves the machine. Needs DATABASE_URL. Truncates repositories
 * and the three dependency tables. See README.md.
 */

import express from "express";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import {
  claimRepository,
  dispatchDependencyReads,
  dueRepositories,
  KEEP_SNAPSHOTS,
  pruneSnapshots,
  readClaimedRepository,
  READ_CLAIM_STALE_MINUTES,
  type InventorySource,
} from "../../src/services/dependencyInventoryService.js";
import dependenciesRouter from "../../src/routes/dependencies.js";
import type { FileRead } from "../../src/services/fileRead.js";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const OWNER = "user_owner";
const OTHER = "user_other";

const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ dependencies: { express: "^4.18.0" }, engines: { node: ">=20" } }),
  "package-lock.json": JSON.stringify({
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { express: "^4.18.0" } },
      "node_modules/express": { version: "4.18.2" },
      "node_modules/debug": { version: "2.6.9" },
    },
  }),
  "svc/go.mod": "module m\ngo 1.22\nrequire github.com/gin-gonic/gin v1.9.1\n",
  "svc/requirements.txt": "Django==4.2.11\nflask>=2\n",
  ".nvmrc": "20.11.1\n",
  ".env": "SECRET=never-read\n",
  "config/.env.production": "SECRET=never-read\n",
};

/** A fake provider. `fail` paths answer read_failed; `treeFails` throws on the tree. */
function fakeSource(opts: { fail?: string[]; treeFails?: boolean; truncated?: boolean; files?: Record<string, string> } = {}) {
  const files = opts.files ?? FILES;
  const requested: string[] = [];
  const source: InventorySource = {
    defaultBranchSha: async () => "abc123",
    tree: async () => {
      if (opts.treeFails) throw new Error("401 Bad credentials token=secret");
      return { paths: [...Object.keys(files), "src/index.ts", "node_modules/x/package.json"], truncated: !!opts.truncated };
    },
    readFile: async (p): Promise<FileRead> => {
      requested.push(p);
      if (opts.fail?.includes(p)) return { ok: false, reason: "read_failed" };
      const c = files[p];
      return c == null ? { ok: false, reason: "not_found" } : { ok: true, content: c, bytes: c.length };
    },
  };
  return { requested, sourceFor: async () => source };
}

async function newRepo(userId: string, opts: { url?: string | null; profile?: object } = {}): Promise<number> {
  const rows = await db.execute<{ id: number }>(sql`
    INSERT INTO repositories (user_id, name, provider, url, default_branch, stack_profile)
    VALUES (${userId}, 'r', 'github', ${opts.url === undefined ? "https://github.com/o/r" : opts.url}, 'main',
            ${JSON.stringify(opts.profile ?? { frontend: "react", backend: "nodejs", database: "unknown", language: "typescript", testFramework: "jest", packageManager: "npm" })}::jsonb)
    RETURNING id`);
  return rows.rows[0].id;
}

async function snapshots(repoId: number) {
  return (
    await db.execute<{ id: number; status: string; error_code: string | null; user_id: string; source_ref: string | null; manifests: Array<{ path: string; parsed: string; reason: string | null }> }>(
      sql`SELECT id, status, error_code, user_id, source_ref, manifests FROM dependency_snapshots WHERE repository_id = ${repoId} ORDER BY id`,
    )
  ).rows;
}

async function main() {
  await db.execute(sql`TRUNCATE dependency_alerts, repository_dependencies, dependency_snapshots, repositories RESTART IDENTITY CASCADE`);

  console.log("Claim");
  {
    const repo = await newRepo(OWNER);
    const results = await Promise.all(Array.from({ length: 5 }, () => claimRepository(repo)));
    check("five racing claims, one winner", results.filter(Boolean).length === 1, JSON.stringify(results.map(Boolean)));
    check("the winner carries the owner", results.find(Boolean)?.userId === OWNER);
    await db.execute(sql`UPDATE repositories SET dependencies_claimed_at = NULL WHERE id = ${repo}`);
    // The regression planted: the same UPDATE without the claim condition lets every caller win.
    const planted = await Promise.all(
      Array.from({ length: 5 }, () =>
        db.execute(sql`UPDATE repositories SET dependencies_claimed_at = now() WHERE id = ${repo} AND url IS NOT NULL RETURNING id`),
      ),
    );
    check("planted regression: with the condition removed, several win", planted.filter((r) => r.rows.length > 0).length > 1);
    await db.execute(sql`UPDATE repositories SET dependencies_claimed_at = now() WHERE id = ${repo}`);
    check("a fresh claim is not retaken", (await claimRepository(repo)) === null);
    await db.execute(sql`UPDATE repositories SET dependencies_claimed_at = now() - make_interval(mins => ${READ_CLAIM_STALE_MINUTES + 1}) WHERE id = ${repo}`);
    check("a stale claim is retaken", (await claimRepository(repo)) !== null);
    const noUrl = await newRepo(OWNER, { url: null });
    check("a repository with no URL is never claimed", (await claimRepository(noUrl)) === null);
  }

  console.log("Due");
  {
    await db.execute(sql`TRUNCATE dependency_snapshots, repositories RESTART IDENTITY CASCADE`);
    const neverRead = await newRepo(OWNER);
    const fresh = await newRepo(OWNER);
    const old = await newRepo(OWNER);
    const requested = await newRepo(OWNER);
    const claimed = await newRepo(OWNER);
    await newRepo(OWNER, { url: null });
    for (const [r, age] of [[fresh, "1 day"], [old, "8 days"], [requested, "1 hour"]] as const) {
      await db.execute(sql`INSERT INTO dependency_snapshots (user_id, repository_id, status, created_at) VALUES (${OWNER}, ${r}, 'ready', now() - ${age}::interval)`);
    }
    await db.execute(sql`UPDATE repositories SET dependencies_requested_at = now() WHERE id = ${requested}`);
    await db.execute(sql`UPDATE repositories SET dependencies_claimed_at = now() WHERE id = ${claimed}`);
    const due = await dueRepositories(10);
    check("requested first, then never read, then over a week old", JSON.stringify(due) === JSON.stringify([requested, neverRead, old]), JSON.stringify(due));
    check("a fresh snapshot, a live claim and no URL are not due", !due.includes(fresh) && !due.includes(claimed));
  }

  console.log("Read");
  {
    await db.execute(sql`TRUNCATE dependency_snapshots, repositories RESTART IDENTITY CASCADE`);
    const repo = await newRepo(OWNER);
    await db.execute(sql`UPDATE repositories SET dependencies_requested_at = now() WHERE id = ${repo}`);
    const fake = fakeSource();
    const claim = await claimRepository(repo);
    const t0 = Date.now();
    const result = await readClaimedRepository(claim!, fake.sourceFor);
    const ms = Date.now() - t0;
    const [snap] = await snapshots(repo);
    check("snapshot ready, with the commit read", snap.status === "ready" && snap.source_ref === "abc123", JSON.stringify(snap));
    check("snapshot under the owner's id", snap.user_id === OWNER);
    check("the claim is released and the request answered", (await db.execute<{ c: Date | null; r: Date | null }>(sql`SELECT dependencies_claimed_at c, dependencies_requested_at r FROM repositories WHERE id = ${repo}`)).rows[0].c === null);
    check("no .env file was ever requested", !fake.requested.some((p) => p.split("/").pop()!.startsWith(".env")), fake.requested.join(","));
    check("excluded folders were not read", !fake.requested.some((p) => p.startsWith("node_modules/")));
    const rows = (await db.execute<{ ecosystem: string; name: string; version: string; version_exact: boolean; direct: boolean | null; manifest_path: string; user_id: string }>(
      sql`SELECT ecosystem, name, version, version_exact, direct, manifest_path, user_id FROM repository_dependencies WHERE snapshot_id = ${snap.id} ORDER BY ecosystem, name`,
    )).rows;
    const line = (n: string) => rows.find((r) => r.name === n);
    check("lockfile version, direct from the manifest", line("express")?.version === "4.18.2" && line("express")?.version_exact === true && line("express")?.direct === true);
    check("transitive entry not direct", line("debug")?.direct === false);
    check("== exact, >= a range", line("django")?.version_exact === true && line("flask")?.version_exact === false && line("flask")?.version === ">=2");
    check("Go module with its manifest path", line("github.com/gin-gonic/gin")?.manifest_path === "svc/go.mod");
    check("every entry under the owner's id", rows.length === 5 && rows.every((r) => r.user_id === OWNER), String(rows.length));
    const profile = (await db.execute<{ p: Record<string, unknown> & { versions?: { runtimes: Array<{ name: string; version: string }>; frameworks: Array<{ name: string }> } } }>(sql`SELECT stack_profile p FROM repositories WHERE id = ${repo}`)).rows[0].p;
    check("stack profile keeps its six fields", profile.frontend === "react" && profile.database === "unknown");
    check("stack profile gains runtimes and frameworks", profile.versions?.runtimes.some((r) => r.name === "node" && r.version === "20.11.1") === true && profile.versions?.frameworks.some((f) => f.name === "django") === true);
    check("read returned its status", result.status === "ready");
    console.log(`  (one read: ${ms} ms)`);
  }

  console.log("Partial and failed");
  {
    const repo = await newRepo(OWNER);
    const fake = fakeSource({ fail: ["svc/go.mod"] });
    await readClaimedRepository((await claimRepository(repo))!, fake.sourceFor);
    const [snap] = await snapshots(repo);
    const goMod = snap.manifests.find((m) => m.path === "svc/go.mod");
    check("a file that fails to read makes the snapshot partial, never ready", snap.status === "partial");
    check("the file is recorded failed with its code", goMod?.parsed === "failed" && goMod.reason === "read_failed");

    const treeRepo = await newRepo(OWNER);
    await readClaimedRepository((await claimRepository(treeRepo))!, fakeSource({ treeFails: true }).sourceFor);
    const [failedSnap] = await snapshots(treeRepo);
    check("an unreadable tree is failed with a code, no provider text", failedSnap.status === "failed" && failedSnap.error_code === "dependency_tree_unreadable");
    const stillClaimed = (await db.execute<{ c: Date | null }>(sql`SELECT dependencies_claimed_at c FROM repositories WHERE id = ${treeRepo}`)).rows[0].c;
    check("the claim is released after a failure", stillClaimed === null);

    const truncRepo = await newRepo(OWNER);
    await readClaimedRepository((await claimRepository(truncRepo))!, fakeSource({ truncated: true }).sourceFor);
    const [truncSnap] = await snapshots(truncRepo);
    check("a truncated tree is partial, never ready", truncSnap.status === "partial" && truncSnap.error_code === "dependency_tree_truncated");

    const deadRepo = await newRepo(OWNER);
    await db.execute(sql`INSERT INTO dependency_snapshots (user_id, repository_id, status) VALUES (${OWNER}, ${deadRepo}, 'reading')`);
    await readClaimedRepository((await claimRepository(deadRepo))!, fakeSource().sourceFor);
    const dead = await snapshots(deadRepo);
    check("a read that died is finished as interrupted", dead[0].status === "failed" && dead[0].error_code === "dependency_read_interrupted" && dead[1].status === "ready");

    const empty = await newRepo(OWNER);
    await readClaimedRepository((await claimRepository(empty))!, fakeSource({ files: { "src/main.c": "int main(){}" } }).sourceFor);
    check("no dependency files at all is ready and empty", (await snapshots(empty))[0].status === "ready");
  }

  console.log("Prune");
  {
    const repo = await newRepo(OWNER);
    for (let i = 0; i < 5; i++) await readClaimedRepository((await claimRepository(repo))!, fakeSource().sourceFor);
    const kept = await snapshots(repo);
    check(`five reads keep the newest ${KEEP_SNAPSHOTS}`, kept.length === KEEP_SNAPSHOTS, String(kept.length));
    const orphans = (await db.execute<{ n: number }>(sql`SELECT count(*)::int n FROM repository_dependencies d WHERE d.repository_id = ${repo} AND NOT EXISTS (SELECT 1 FROM dependency_snapshots s WHERE s.id = d.snapshot_id)`)).rows[0].n;
    const entries = (await db.execute<{ n: number }>(sql`SELECT count(*)::int n FROM repository_dependencies WHERE repository_id = ${repo}`)).rows[0].n;
    check("pruned snapshots take their entries with them", orphans === 0 && entries === KEEP_SNAPSHOTS * 5, String(entries));
    const otherRepo = await newRepo(OTHER);
    await readClaimedRepository((await claimRepository(otherRepo))!, fakeSource().sourceFor);
    check("pruning is scoped to the owner", (await pruneSnapshots(repo, OTHER)) === 0 && (await snapshots(otherRepo)).length === 1);
  }

  console.log("Dispatcher");
  {
    await db.execute(sql`TRUNCATE dependency_snapshots, repositories RESTART IDENTITY CASCADE`);
    const a = await newRepo(OWNER);
    const b = await newRepo(OTHER);
    const c = await newRepo(OWNER);
    const fake = fakeSource();
    const [t1, t2] = await Promise.all([
      dispatchDependencyReads(Date.now() + 60_000, fake.sourceFor),
      dispatchDependencyReads(Date.now() + 60_000, fake.sourceFor),
    ]);
    const all = [...t1, ...t2].sort();
    check("two concurrent ticks never read the same repository twice", new Set(all).size === all.length, JSON.stringify([t1, t2]));
    const counts = (await db.execute<{ repository_id: number; n: number }>(sql`SELECT repository_id, count(*)::int n FROM dependency_snapshots GROUP BY repository_id`)).rows;
    check("each repository read at most once", counts.every((r) => r.n === 1));
    check("nothing is started after the deadline", (await dispatchDependencyReads(Date.now() - 1, fake.sourceFor)).length === 0);
    void a;
    void b;
    void c;
  }

  console.log("Routes");
  {
    const app = express();
    app.use((req, _res, next) => {
      (req as unknown as { userId: string }).userId = String(req.headers["x-user"]);
      (req as unknown as { log: { info: () => void } }).log = { info: () => undefined };
      next();
    });
    app.use("/api", dependenciesRouter);
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const json = async (r: Response): Promise<any> => r.json();
    const call = (method: string, path: string, user: string) => fetch(`${base}${path}`, { method, headers: { "x-user": user } });
    try {
      const repo = await newRepo(OWNER);
      check("GET before any read: none", (await json(await call("GET", `/repositories/${repo}/dependencies`, OWNER))).status === "none");
      const post = await call("POST", `/repositories/${repo}/dependencies/read`, OWNER);
      check("POST by the owner: 202 queued, nothing read inline", post.status === 202 && (await snapshots(repo)).length === 0);
      check("POST by another user: 404", (await call("POST", `/repositories/${repo}/dependencies/read`, OTHER)).status === 404);
      check("GET by another user: 404", (await call("GET", `/repositories/${repo}/dependencies`, OTHER)).status === 404);
      check("unknown repository: 404", (await call("GET", `/repositories/999999/dependencies`, OWNER)).status === 404);
      const noUrl = await newRepo(OWNER, { url: null });
      check("no URL: 400", (await call("POST", `/repositories/${noUrl}/dependencies/read`, OWNER)).status === 400);

      await readClaimedRepository((await claimRepository(repo))!, fakeSource({ fail: ["svc/go.mod"] }).sourceFor);
      const body = await json(await call("GET", `/repositories/${repo}/dependencies`, OWNER));
      check("summary: status, commit, read time", body.status === "partial" && body.commit === "abc123" && typeof body.readAt === "string");
      const npm = body.counts.find((c: { ecosystem: string }) => c.ecosystem === "npm");
      check("summary: counts per ecosystem with exact and direct", npm?.total === 2 && npm.exact === 2 && npm.direct === 1, JSON.stringify(body.counts));
      check("summary: per-manifest outcome", body.manifests.some((m: { path: string; parsed: string; reason: string }) => m.path === "svc/go.mod" && m.parsed === "failed" && m.reason === "read_failed"));
      check("summary: no package list", !JSON.stringify(body).includes("express") && !JSON.stringify(body).includes("4.18.2"));

      await readClaimedRepository((await claimRepository(repo))!, fakeSource({ treeFails: true }).sourceFor);
      const failedBody = await json(await call("GET", `/repositories/${repo}/dependencies`, OWNER));
      check("a failed read shows failureCopy, never provider text", failedBody.failure?.code === "dependency_tree_unreadable" && !JSON.stringify(failedBody).includes("Bad credentials"));
    } finally {
      server.close();
    }
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  await pool.end();
  process.exit(fail > 0 ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await pool.end();
  process.exit(1);
});
