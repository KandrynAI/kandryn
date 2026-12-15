/**
 * Data-layer checks for file overlap between runs, against real Postgres,
 * through the real routers.
 *
 *   - two active runs that share a file each show the other; runs that share
 *     none show nothing
 *   - a run in another workspace, or in a project that is not shared, is
 *     never named, even on the same repository
 *   - the note follows the other run as it commits and ends
 *   - a commit against a file that changed since the run read it is refused
 *     with the plain-words failure, and nothing is written to the repository
 *     or to the run
 *
 * Needs DATABASE_URL (0066 and 0067 applied) and a throwaway
 * CONFIG_ENCRYPTION_KEY (see ../sequence-verify/README.md for the
 * throwaway-Postgres recipe). Creates and deletes only its own rows, all
 * prefixed `ov-verify-`.
 *
 *   CLERK_SECRET_KEY=sk_test_x CONFIG_ENCRYPTION_KEY=<32 bytes hex> \
 *     DATABASE_URL=postgres://... pnpm exec tsx scripts/overlap-verify/overlap.ts
 *
 * Nothing leaves the machine: Clerk (display names) and the repository host
 * are answered by a fake inside the fetch interceptor, which records every
 * repository request so the refused commit can be shown to have written
 * nothing. Every stored credential is a synthetic marker.
 *
 * Seed (one repository URL for all four projects):
 *   workspace A: adminA (admin), alice and bob (members); shared project PA
 *   bob's own project PP (not shared), same repository
 *   workspace B: carol (admin); shared project PB, same repository
 */
import type { AddressInfo } from "node:net";
import { eq, inArray, sql } from "drizzle-orm";
import express from "express";
import pino from "pino";
import {
  auditLogTable,
  changePlanFilesTable,
  changePlansTable,
  db,
  projectsTable,
  repositoriesTable,
  runActionClaimsTable,
  runsTable,
  suggestionFilesTable,
  suggestionsTable,
  tasksTable,
  teamIntegrationsTable,
  teamMembersTable,
  teamsTable,
} from "@workspace/db";
// Routers and services are imported inside main(), after the fake fetch is
// installed: the Clerk and GitHub clients take a reference to fetch on load.

const P = "ov-verify-";
const U = {
  adminA: `${P}admin-a`,
  alice: `${P}alice`,
  bob: `${P}bob`,
  carol: `${P}carol`,
};
type Who = keyof typeof U;
const NAMES: Record<Who, [string, string]> = {
  adminA: ["Ada", "Admin"],
  alice: ["Alice", "Ames"],
  bob: ["Bob", "Brook"],
  carol: ["Carol", "Cole"],
};
const whoIs = (id: string) => (Object.keys(U) as Who[]).find((k) => U[k] === id);
const REPO_URL = `https://github.com/example/${P}shared`;

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

// --- the fake ------------------------------------------------------------------

interface Outbound {
  method: string;
  path: string;
}
const gitCalls: Outbound[] = [];
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** What the repository's default branch holds now, by path. */
const repoFiles = new Map<string, { content: string; sha: string }>();
let commitSeq = 0;

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const req = input instanceof Request ? input : null;
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return realFetch(input, init);
  const method = (init?.method ?? req?.method ?? "GET").toUpperCase();

  if (url.hostname === "api.clerk.com") {
    const id = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    const who = whoIs(id);
    if (!who) return json({ errors: [{ code: "resource_not_found" }] }, 404);
    return json({
      object: "user",
      id,
      first_name: NAMES[who][0],
      last_name: NAMES[who][1],
      username: null,
      primary_email_address_id: "e1",
      email_addresses: [{ id: "e1", object: "email_address", email_address: `${who}@ov.test`, verification: null, linked_to: [] }],
      phone_numbers: [],
      web3_wallets: [],
      external_accounts: [],
      created_at: 0,
      updated_at: 0,
    });
  }
  if (url.hostname === "api.resend.com") return json({ id: "mail" });
  if (url.hostname === "api.github.com") {
    const p = decodeURIComponent(url.pathname);
    gitCalls.push({ method, path: p });
    const content = /\/contents\/(.+)$/.exec(p);
    if (content) {
      const f = repoFiles.get(content[1]);
      if (!f) return json({ message: "Not Found" }, 404);
      return json({ type: "file", sha: f.sha, encoding: "base64", content: Buffer.from(f.content).toString("base64") });
    }
    if (/\/git\/ref\/heads\//.test(p) || /\/git\/refs\/heads\//.test(p)) {
      if (method === "PATCH") return json({ ref: "refs/heads/x", object: { sha: `c${commitSeq}` } });
      return json({ ref: "refs/heads/main", object: { sha: "base0" } });
    }
    if (p.endsWith("/git/refs") && method === "POST") return json({ ref: "refs/heads/task", object: { sha: "base0" } }, 201);
    if (p.endsWith("/git/blobs")) return json({ sha: "blob1" }, 201);
    if (/\/git\/commits\/[^/]+$/.test(p)) return json({ sha: "base0", tree: { sha: "tree0" } });
    if (p.endsWith("/git/trees")) return json({ sha: "tree1" }, 201);
    if (p.endsWith("/git/commits") && method === "POST") return json({ sha: `c${++commitSeq}` }, 201);
    if (p.endsWith("/pulls") && method === "POST") return json({ html_url: `https://github.com/example/pr/${commitSeq}`, number: commitSeq }, 201);
    return json({ message: "not faked" }, 404);
  }
  throw new Error(`outbound call blocked by overlap-verify: ${url.hostname}`);
}) as typeof fetch;

/** Repository requests that would change something. */
const writes = (calls: Outbound[]) =>
  calls.filter((c) => c.method !== "GET" && !/\/statuses/.test(c.path));

// --- seed --------------------------------------------------------------------------

async function cleanup() {
  const users = Object.values(U);
  const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(sql`${projectsTable.name} LIKE ${P + "%"}`);
  const pids = projects.map((p) => p.id);
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(sql`${teamsTable.name} LIKE ${P + "%"}`);
  const tids = teams.map((t) => t.id);
  await db.delete(auditLogTable).where(inArray(auditLogTable.userId, users));
  if (tids.length) await db.delete(auditLogTable).where(inArray(auditLogTable.teamId, tids));
  if (pids.length) {
    const runs = await db.select({ id: runsTable.id }).from(runsTable).where(inArray(runsTable.projectId, pids));
    if (runs.length) await db.delete(runActionClaimsTable).where(inArray(runActionClaimsTable.runId, runs.map((r) => r.id)));
    await db.delete(runsTable).where(inArray(runsTable.projectId, pids));
    await db.delete(tasksTable).where(inArray(tasksTable.projectId, pids));
    await db.delete(repositoriesTable).where(inArray(repositoriesTable.projectId, pids));
    await db.delete(projectsTable).where(inArray(projectsTable.id, pids));
  }
  if (tids.length) await db.delete(teamsTable).where(inArray(teamsTable.id, tids));
}

async function seedProject(name: string, owner: string, teamId: number | null) {
  const key = name.toUpperCase();
  const [project] = await db
    .insert(projectsTable)
    .values({
      userId: owner,
      name: `${P}${name}`,
      plmProvider: "jira",
      plmProjectKey: key,
      plmProjectName: `${P}${name} tracker`,
      teamId,
      visibility: teamId != null ? "team" : "personal",
    })
    .returning();
  // One repository, connected to every project. Written the way people paste
  // it, so the match is by the normalised URL and not by the row.
  const url = name === "pb" ? `${REPO_URL}.git` : name === "pp" ? `${REPO_URL}/` : REPO_URL;
  const [repo] = await db
    .insert(repositoriesTable)
    .values({
      userId: owner,
      name: `${P}${name}-repo`,
      provider: "github",
      url,
      defaultBranch: "main",
      projectId: project.id,
      stackProfile: { frontend: "react", backend: "nodejs", database: "postgresql", language: "typescript", testFramework: "jest", packageManager: "npm" },
    })
    .returning();
  const items = await db
    .insert(tasksTable)
    .values(
      [1, 2, 3, 4, 5].map((n) => ({
        userId: owner,
        projectId: project.id,
        repositoryId: repo.id,
        externalId: `${key}-${n}`,
        source: "manual",
        type: "task",
        itemType: "task" as const,
        title: `${key} item ${n}`,
        status: "open",
        priority: "medium",
      })),
    )
    .returning();
  return { project, repo, items };
}
type Seeded = Awaited<ReturnType<typeof seedProject>>;

/**
 * A run on `item` started by `starter`. `planned` go on a ready plan;
 * `changed` on one current suggestion.
 */
async function seedRun(
  p: Seeded,
  item: number,
  starter: string,
  status: typeof runsTable.$inferInsert.status,
  files: { planned?: string[]; changed?: Array<{ path: string; op?: "create" | "edit"; hunks?: Array<{ search: string; replace: string }>; sha?: string }> },
) {
  const [run] = await db
    .insert(runsTable)
    .values({
      userId: starter,
      runByUserId: starter,
      projectId: p.project.id,
      workItemId: p.items[item].id,
      repositoryId: p.repo.id,
      status,
      trigger: "manual",
      finishedAt: status === "succeeded" ? new Date() : null,
    })
    .returning();
  if (files.planned?.length) {
    const [plan] = await db.insert(changePlansTable).values({ runId: run.id, status: "ready" }).returning();
    await db.insert(changePlanFilesTable).values(
      files.planned.map((path, seq) => ({ planId: plan.id, seq, op: "edit" as const, filePath: path, rationale: "x" })),
    );
  }
  let suggestionId: number | null = null;
  if (files.changed?.length) {
    const [sug] = await db
      .insert(suggestionsTable)
      .values({ runId: run.id, agent: "claude", explanation: "x", language: "typescript", score: 8 })
      .returning();
    suggestionId = sug.id;
    await db.insert(suggestionFilesTable).values(
      files.changed.map((f, seq) => ({
        suggestionId: sug.id,
        seq,
        op: f.op ?? "create",
        filePath: f.path,
        content: "export const changed = true;\n",
        hunks: f.hunks ?? null,
        sourceBlobSha: f.sha ?? null,
        resolved: true,
        applyStatus: "applied" as const,
      })),
    );
  }
  return { run, suggestionId };
}

interface OverlapView {
  runId: number;
  workItem: { id: number; externalId: string | null; title: string };
  startedBy: string;
  startedByMe: boolean;
  state: string;
  sharedFiles: string[];
  moreFiles: number;
}

async function main() {
  const { getTeamForUser } = await import("../../src/services/teamService.js");
  const { encryptSecret } = await import("../../src/services/configCrypto.js");
  const { describeFailure } = await import("../../src/services/failureCopy.js");
  const projectsRouter = (await import("../../src/routes/projects.js")).default;
  const runsRouter = (await import("../../src/routes/runs.js")).default;
  await cleanup();

  const [teamA] = await db.insert(teamsTable).values({ name: `${P}A`, ownerUserId: U.adminA, allowPersonalCredentials: false }).returning();
  const [teamB] = await db.insert(teamsTable).values({ name: `${P}B`, ownerUserId: U.carol, allowPersonalCredentials: false }).returning();
  await db.insert(teamMembersTable).values([
    { teamId: teamA.id, userId: U.adminA, role: "admin" },
    { teamId: teamA.id, userId: U.alice, role: "member" },
    { teamId: teamA.id, userId: U.bob, role: "member" },
    { teamId: teamB.id, userId: U.carol, role: "admin" },
  ]);
  await db.insert(teamIntegrationsTable).values({ teamId: teamA.id, key: "GITHUB_TOKEN", value: encryptSecret("ov-wsA-github"), setBy: U.adminA });

  const PA = await seedProject("pa", U.alice, teamA.id);
  const PP = await seedProject("pp", U.bob, null);
  const PB = await seedProject("pb", U.carol, teamB.id);

  const log = pino({ level: "silent" });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const as = String(req.headers["x-as"] ?? "");
    (req as unknown as { log: typeof log }).log = log;
    req.userId = as;
    getTeamForUser(as).then((m) => {
      req.teamId = m?.team.id ?? null;
      req.teamRole = m?.role ?? null;
      next();
    }, next);
  });
  for (const r of [projectsRouter, runsRouter]) app.use(r);
  app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(typeof err.status === "number" ? err.status : 500).json({ error: err.name });
  });
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const call = async (as: string, method: string, path: string, body?: unknown) => {
    const res = await realFetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "x-as": as, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* not JSON */
    }
    return { status: res.status, text, body: parsed };
  };
  const overlapsOf = async (as: string, runId: number) => {
    const r = await call(as, "GET", `/runs/${runId}`);
    return { status: r.status, text: r.text, list: (r.body.overlaps as OverlapView[] | undefined) ?? [] };
  };
  const ids = (l: OverlapView[]) => l.map((o) => o.runId).sort((a, b) => a - b).join(",");

  try {
    // Alice plans src/shared.ts; Bob's run changes it. A third run on PA, Bob's
    // run on his own unshared project and Carol's in workspace B touch the
    // same repository; only some of them the same file.
    const a = await seedRun(PA, 0, U.alice, "running", { planned: ["src/shared.ts", "src/a.ts"] });
    const b = await seedRun(PA, 1, U.bob, "running", { changed: [{ path: "src/shared.ts" }, { path: "src/b.ts" }] });
    const c = await seedRun(PA, 2, U.alice, "running", { planned: ["src/c.ts"] });
    const pp = await seedRun(PP, 0, U.bob, "running", { planned: ["src/shared.ts"] });
    const pb = await seedRun(PB, 0, U.carol, "running", { planned: ["src/shared.ts", "src/c.ts"] });

    // ---- 1. two runs sharing a file each show the other ----------------------------------
    const fromA = await overlapsOf(U.alice, a.run.id);
    const toB = fromA.list.find((o) => o.runId === b.run.id);
    check("A sees B: they share src/shared.ts", fromA.status === 200 && ids(fromA.list) === String(b.run.id), ids(fromA.list));
    check(
      "the note names B's item, who started it by display name, its state and the shared file only",
      toB?.workItem.externalId === "PA-2" &&
        toB.startedBy === "Bob Brook" &&
        toB.startedByMe === false &&
        toB.state === "running" &&
        JSON.stringify(toB.sharedFiles) === JSON.stringify(["src/shared.ts"]),
      JSON.stringify(toB),
    );
    const fromBasAlice = await overlapsOf(U.alice, b.run.id);
    check("B sees A (read by Alice)", ids(fromBasAlice.list) === String(a.run.id), ids(fromBasAlice.list));
    check(
      "B's note says Alice started A as \"you\" when Alice reads it",
      fromBasAlice.list[0]?.startedByMe === true,
      JSON.stringify(fromBasAlice.list[0]),
    );

    // ---- 2. runs that share nothing show nothing ----------------------------------------
    const fromC = await overlapsOf(U.alice, c.run.id);
    check("C shares no file with a run Alice can read: no note", fromC.status === 200 && fromC.list.length === 0, ids(fromC.list));

    // ---- 3. never across workspaces or into an unshared project -------------------------
    check(
      "Alice never sees Bob's unshared project or workspace B, on the same repository",
      !fromA.list.some((o) => o.runId === pp.run.id || o.runId === pb.run.id) &&
        !fromA.text.includes("PP-1") &&
        !fromA.text.includes("PB-1") &&
        !fromA.text.includes("Carol"),
    );
    const fromCasAlice = await overlapsOf(U.alice, c.run.id);
    check("C's file overlaps only workspace B's run, which Alice cannot read: no note", fromCasAlice.list.length === 0);
    const fromBasBob = await overlapsOf(U.bob, b.run.id);
    check(
      "Bob, who created the unshared project, sees A and his own run there, never workspace B",
      ids(fromBasBob.list) === [a.run.id, pp.run.id].sort((x, y) => x - y).join(",") && !fromBasBob.text.includes("PB-1"),
      ids(fromBasBob.list),
    );
    const fromPB = await overlapsOf(U.carol, pb.run.id);
    check(
      "Carol in workspace B sees nothing from workspace A or Bob's project",
      fromPB.status === 200 && fromPB.list.length === 0 && !fromPB.text.includes("PA-") && !fromPB.text.includes("Alice"),
      ids(fromPB.list),
    );
    const carolReadsA = await call(U.carol, "GET", `/runs/${a.run.id}`);
    check("Carol cannot open A at all (not found)", carolReadsA.status === 404, `${carolReadsA.status}`);
    check("no email address in any run response", ![fromA, fromBasBob, fromPB].some((r) => r.text.includes("@ov.test")));

    // ---- 4. the board carries the same detail ------------------------------------------
    const board = await call(U.alice, "GET", `/projects/${PA.project.id}/work-items`);
    const boardItems = board.body as unknown as Array<{ id: number; overlaps: OverlapView[] }>;
    const byItem = (n: number) => boardItems.find((i) => i.id === PA.items[n].id)?.overlaps ?? [];
    check(
      "board: item 1 is marked with B, item 2 with A, item 3 with nothing",
      ids(byItem(0)) === String(b.run.id) && ids(byItem(1)) === String(a.run.id) && byItem(2).length === 0,
      `${ids(byItem(0))} | ${ids(byItem(1))} | ${ids(byItem(2))}`,
    );
    check("board: nothing from another workspace or an unshared project", !board.text.includes("PB-1") && !board.text.includes("PP-1"));

    // ---- 5. the note follows the other run ----------------------------------------------
    // B finishes: still listed, now waiting to be committed.
    await db.update(runsTable).set({ status: "succeeded", finishedAt: new Date() }).where(eq(runsTable.id, b.run.id));
    const afterFinish = await overlapsOf(U.alice, a.run.id);
    check("B finishes: A's note says it is not committed yet", afterFinish.list[0]?.state === "awaiting_commit", JSON.stringify(afterFinish.list[0]));
    // B commits through the real route: its pull request now holds the file.
    const commit = await call(U.bob, "POST", `/runs/${b.run.id}/commit`, { suggestionId: b.suggestionId });
    check("B commits", commit.status === 200 || commit.status === 201, `${commit.status} ${commit.text.slice(0, 120)}`);
    const afterCommit = await overlapsOf(U.alice, a.run.id);
    check("B commits: A's note says B has an open pull request", afterCommit.list[0]?.state === "pull_request", JSON.stringify(afterCommit.list[0]));
    // B's item is done (its pull request merged and the tracker closed it): gone.
    await db.update(tasksTable).set({ status: "done" }).where(eq(tasksTable.id, PA.items[1].id));
    const afterDone = await overlapsOf(U.alice, a.run.id);
    check("B's item is done: A's note is empty", afterDone.list.length === 0, ids(afterDone.list));
    // A second sharing run that ends by cancel.
    // Queued: cancel accepts a run that has not started (scheduled or queued).
    const d = await seedRun(PA, 3, U.bob, "queued", { changed: [{ path: "src/a.ts" }] });
    const withD = await overlapsOf(U.alice, a.run.id);
    check("D starts on src/a.ts: A's note lists it", ids(withD.list) === String(d.run.id), ids(withD.list));
    const cancel = await call(U.bob, "POST", `/runs/${d.run.id}/cancel`);
    const afterCancel = await overlapsOf(U.alice, a.run.id);
    check("D is canceled: A's note is empty again", cancel.status === 200 && afterCancel.list.length === 0, `${cancel.status} ${ids(afterCancel.list)}`);
    // A failed run takes no part either.
    const e = await seedRun(PA, 4, U.bob, "failed", { planned: ["src/shared.ts"] });
    check("a failed run is never listed", !(await overlapsOf(U.alice, a.run.id)).list.some((o) => o.runId === e.run.id));

    // ---- 6. a commit against a file that changed since the run read it -----------------
    await db.delete(runsTable).where(eq(runsTable.id, e.run.id));
    repoFiles.set("src/stale.ts", { content: "export const limit = 99;\n", sha: "sha-now" });
    const stale = await seedRun(PA, 4, U.alice, "succeeded", {
      changed: [{ path: "src/stale.ts", op: "edit", sha: "sha-then", hunks: [{ search: "export const limit = 10;", replace: "export const limit = 20;" }] }],
    });
    const before = gitCalls.length;
    const refused = await call(U.alice, "POST", `/runs/${stale.run.id}/commit`, { suggestionId: stale.suggestionId });
    const expected = describeFailure("commit_file_changed");
    const failure = refused.body.failure as { code?: string; sentence?: string; action?: string } | undefined;
    check(
      "stale commit: refused 409 with the plain-words failure and the file",
      refused.status === 409 &&
        failure?.code === "commit_file_changed" &&
        refused.body.error === expected.sentence &&
        failure.action === expected.action &&
        refused.body.path === "src/stale.ts",
      `${refused.status} ${refused.text}`,
    );
    check(
      "stale commit: no patch-engine text or blob id on the response",
      !/search|sha-|moved \(|not found/i.test(String(refused.body.error)) && !refused.text.includes("sha-then") && !refused.text.includes("sha-now"),
    );
    const staleCalls = gitCalls.slice(before);
    check("stale commit: nothing written to the repository", writes(staleCalls).length === 0, JSON.stringify(writes(staleCalls)));
    const row = (await db.select().from(runsTable).where(eq(runsTable.id, stale.run.id)))[0];
    const item = (await db.select().from(tasksTable).where(eq(tasksTable.id, PA.items[4].id)))[0];
    check(
      "stale commit: nothing written to the run or the item",
      row.status === "succeeded" && row.committedSuggestionId == null && row.prUrl == null && row.commitHash == null && item.status === "open",
      `${row.status} ${row.committedSuggestionId} ${row.prUrl} ${item.status}`,
    );
    const claims = await db.select().from(runActionClaimsTable).where(eq(runActionClaimsTable.runId, stale.run.id));
    check("stale commit: the commit claim is released", claims.length === 0, `${claims.length}`);
    // The same edit still applies when the file changed only elsewhere: unchanged behaviour.
    repoFiles.set("src/stale.ts", { content: "// header\nexport const limit = 10;\n", sha: "sha-moved" });
    const reapplied = await call(U.alice, "POST", `/runs/${stale.run.id}/commit`, { suggestionId: stale.suggestionId });
    check("an edit that still matches exactly once re-applies and commits, as before", reapplied.status === 200 || reapplied.status === 201, `${reapplied.status}`);
  } finally {
    server.close();
    await cleanup();
  }
  console.log(failures === 0 ? "\nAll overlap checks passed." : `\n${failures} overlap check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
