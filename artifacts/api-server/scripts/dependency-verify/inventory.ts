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
 * Team access (TA-1 to TA-8): on a shared project a member reads the summary,
 * only an admin of the project's workspace asks for a read, another
 * workspace's admin gets 404; the background read spends the WORKSPACE's
 * repository connection, never the creator's own, and is refused in
 * failureCopy words without one; a project being deleted is never due.
 * Needs CONFIG_ENCRYPTION_KEY (the connections are stored encrypted).
 *
 * Every provider call goes to a fake source that records what was requested,
 * so nothing leaves the machine. Needs DATABASE_URL. Truncates repositories
 * and the three dependency tables. See README.md.
 */

import express from "express";
import type { AddressInfo } from "node:net";
import { eq, sql } from "drizzle-orm";
import {
  db,
  integrationConfigsTable,
  pool,
  projectsTable,
  repositoriesTable,
  teamIntegrationsTable,
  teamMembersTable,
  teamsTable,
} from "@workspace/db";
import { encryptSecret } from "../../src/services/configCrypto.js";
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
    // The race, made deterministic: a tick listed `d` as due, then the other
    // tick read it and released the claim before this one claimed it.
    const d = await newRepo(OWNER);
    check("listed as due", (await dueRepositories(10)).includes(d));
    await readClaimedRepository((await claimRepository(d))!, fake.sourceFor);
    check("a repository read since it was listed is not claimed again by the dispatcher", (await claimRepository(d, { onlyIfDue: true })) === null);
    await db.execute(sql`UPDATE repositories SET dependencies_requested_at = now() WHERE id = ${d}`);
    check("...unless a fresh read was asked for", (await claimRepository(d, { onlyIfDue: true })) !== null);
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

  console.log("Team access");
  {
    await db.execute(sql`TRUNCATE dependency_alerts, repository_dependencies, dependency_snapshots, repositories, projects, team_integrations, team_members, teams, integration_configs RESTART IDENTITY CASCADE`);
    const T = { creator: "user_ta_creator", admin: "user_ta_admin", outsider: "user_ta_outsider" };
    const [teamA] = await db.insert(teamsTable).values({ name: "SDTA workspace A", ownerUserId: T.admin }).returning();
    const [teamB] = await db.insert(teamsTable).values({ name: "SDTA workspace B", ownerUserId: T.outsider }).returning();
    await db.insert(teamMembersTable).values([
      { teamId: teamA.id, userId: T.admin, role: "admin" },
      { teamId: teamA.id, userId: T.creator, role: "member" },
      { teamId: teamB.id, userId: T.outsider, role: "admin" },
    ]);
    // The member who created the project has their own GitHub token; the workspace has none yet.
    await db.insert(integrationConfigsTable).values({ userId: T.creator, key: "GITHUB_TOKEN", value: encryptSecret("personal-gh-token") });
    const [project] = await db
      .insert(projectsTable)
      .values({ userId: T.creator, name: "SDTA shared project", plmProvider: "jira", plmProjectKey: "SDTA", teamId: teamA.id, visibility: "team" })
      .returning();
    const [repo] = await db
      .insert(repositoriesTable)
      .values({ userId: T.creator, name: "SDTA-repo", provider: "github", url: "https://github.com/example/sdta", defaultBranch: "main", projectId: project.id, stackProfile: { frontend: "react", backend: "nodejs", database: "unknown", language: "typescript", testFramework: "jest", packageManager: "npm" } })
      .returning();

    const app = express();
    app.use((req, _res, next) => {
      (req as unknown as { userId: string }).userId = String(req.headers["x-user"]);
      (req as unknown as { log: { info: () => void } }).log = { info: () => undefined };
      next();
    });
    app.use("/api", dependenciesRouter);
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const bodies: string[] = [];
    const call = async (method: string, path: string, user: string) => {
      const r = await fetch(`${base}${path}`, { method, headers: { "x-user": user } });
      const text = await r.text();
      bodies.push(text);
      return { status: r.status, body: text ? JSON.parse(text) : null, text };
    };
    // Every request that is not to this test server is recorded and answered 401.
    const realFetch = globalThis.fetch;
    const outbound: { host: string; auth: string }[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.hostname === "127.0.0.1") return realFetch(input, init);
      const h = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      outbound.push({ host: url.hostname, auth: h.get("authorization") ?? "" });
      return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      const member = await call("GET", `/repositories/${repo.id}/dependencies`, T.creator);
      check("a member reads a shared project's summary", member.status === 200 && member.body.status === "none");
      const memberPost = await call("POST", `/repositories/${repo.id}/dependencies/read`, T.creator);
      check("a member (even its creator) cannot ask for a read: 403 admin_only", memberPost.status === 403 && memberPost.body.failure?.code === "admin_only");
      const adminPost = await call("POST", `/repositories/${repo.id}/dependencies/read`, T.admin);
      check("an admin of the project's workspace asks for a read: 202, nothing read inline", adminPost.status === 202 && (await snapshots(repo.id)).length === 0 && outbound.length === 0);
      const outGet = await call("GET", `/repositories/${repo.id}/dependencies`, T.outsider);
      const outPost = await call("POST", `/repositories/${repo.id}/dependencies/read`, T.outsider);
      check("another workspace's admin: 404 on both, naming nothing", outGet.status === 404 && outPost.status === 404 && !outGet.text.includes("SDTA") && !outPost.text.includes("SDTA"));

      // Background read with the real source: the workspace has no connection.
      const claimed = await claimRepository(repo.id);
      await readClaimedRepository(claimed!);
      const [noConn] = await snapshots(repo.id);
      check("without a workspace connection the read fails as workspace_repository_missing", noConn?.status === "failed" && noConn.error_code === "workspace_repository_missing", JSON.stringify(noConn));
      check("...and the creator's own token was never sent anywhere", outbound.length === 0, JSON.stringify(outbound.map((o) => o.host)));
      const memberView = await call("GET", `/repositories/${repo.id}/dependencies`, T.creator);
      const adminView = await call("GET", `/repositories/${repo.id}/dependencies`, T.admin);
      check("a member is told to ask an admin", memberView.body.failure?.code === "workspace_repository_missing");
      check("an admin is told where to connect it", adminView.body.failure?.code === "workspace_repository_missing_admin");

      // With a workspace connection the read spends it, and only it.
      await db.insert(teamIntegrationsTable).values({ teamId: teamA.id, key: "GITHUB_TOKEN", value: encryptSecret("workspace-gh-token"), setBy: T.admin });
      await readClaimedRepository((await claimRepository(repo.id))!);
      const gh = outbound.filter((o) => o.host === "api.github.com");
      check(
        "with a workspace connection the read sends the workspace's token, never the creator's",
        gh.length > 0 && gh.every((o) => o.auth.includes("workspace-gh-token")) && !outbound.some((o) => o.auth.includes("personal-gh-token")),
        JSON.stringify(gh.map((o) => o.auth.replace(/[A-Za-z0-9-]{6,}$/, "…")).slice(0, 2)),
      );
      const latest = (await snapshots(repo.id)).at(-1);
      check("a provider refusal lands as failureCopy, never provider text", latest?.error_code === "dependency_tree_unreadable");

      // SD-2: a failed read tells an admin to read again and a member, who
      // cannot, to ask an admin.
      await db.execute(sql`UPDATE dependency_snapshots SET status = 'failed', error_code = 'dependency_read_failed' WHERE id = ${latest!.id}`);
      const memberFailed = await call("GET", `/repositories/${repo.id}/dependencies`, T.creator);
      const adminFailed = await call("GET", `/repositories/${repo.id}/dependencies`, T.admin);
      check(
        "a failed read: a member is told to ask a workspace admin, an admin to read again",
        memberFailed.body.failure?.code === "dependency_read_failed_member" &&
          /ask a workspace admin/.test(memberFailed.body.failure?.action ?? "") &&
          !/or read them again now/.test(memberFailed.text) &&
          adminFailed.body.failure?.code === "dependency_read_failed" &&
          /read them again now/.test(adminFailed.body.failure?.action ?? ""),
        `${memberFailed.body.failure?.code} / ${adminFailed.body.failure?.code}`,
      );
      // The same for a file list that could not be read and a missing URL:
      // neither is something a member can act on.
      for (const code of ["dependency_tree_unreadable", "dependency_repository_no_url"]) {
        await db.execute(sql`UPDATE dependency_snapshots SET error_code = ${code} WHERE id = ${latest!.id}`);
        const m = await call("GET", `/repositories/${repo.id}/dependencies`, T.creator);
        const a = await call("GET", `/repositories/${repo.id}/dependencies`, T.admin);
        const mf = await call("GET", `/repositories/${repo.id}/dependencies/findings`, T.creator);
        check(
          `${code}: a member is told to ask a workspace admin, an admin keeps the action`,
          m.body.failure?.code === `${code}_member` &&
            /^Ask a workspace admin/.test(m.body.failure?.action ?? "") &&
            mf.body.inventory?.failure?.code === `${code}_member` &&
            a.body.failure?.code === code &&
            !/^Ask/.test(a.body.failure?.action ?? ""),
          `${m.body.failure?.code} / ${mf.body.inventory?.failure?.code} / ${a.body.failure?.code}`,
        );
      }

      // Nothing drawn names a person.
      const all = bodies.join("\n");
      check("no response carries a user id", !Object.values(T).some((id) => all.includes(id)));

      // A project being deleted (TA-8) is never due; a stale mark is.
      await db.update(repositoriesTable).set({ dependenciesRequestedAt: new Date() }).where(eq(repositoriesTable.id, repo.id));
      await db.update(projectsTable).set({ deletingAt: new Date() }).where(eq(projectsTable.id, project.id));
      check("a repository whose project is being deleted is not due", !(await dueRepositories(10)).includes(repo.id));
      await db.update(projectsTable).set({ deletingAt: new Date(Date.now() - 20 * 60_000) }).where(eq(projectsTable.id, project.id));
      check("a stale delete mark does not hold it back", (await dueRepositories(10)).includes(repo.id));
    } finally {
      globalThis.fetch = realFetch;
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
