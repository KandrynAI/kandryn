/**
 * Data-layer checks for RUN SAFETY LEFTOVERS, against real Postgres, through
 * the real routers where a route exists.
 *
 *   a. a run that creates a file is refused at commit when the path now
 *      exists, and nothing is written
 *   b. every read is pinned to the head read first; a head that moves before
 *      the write refuses the commit, and nothing is written
 *   c. a commit that re-applied an edit onto newer code stores what it
 *      committed, and the security scan and the review read that
 *   d. a scheduled run due within 15 minutes counts as active; a scheduled run
 *      whose item already has a run in flight is held, with the reason
 *   e. a scheduled run whose starter left the project's workspace is held,
 *      and the workspace admins are told
 *   f. an approved or edited run that was never started is released after
 *      10 minutes, and its item is free again
 *   g. the plan decision reads the role in the project's own workspace, not
 *      the caller's active one
 *   k. the board's per-repository snapshot never shows a viewer a run they
 *      cannot read, even when another workspace's viewer built it
 *
 * Needs DATABASE_URL (0066 and 0067 applied) and a throwaway
 * CONFIG_ENCRYPTION_KEY (see ../sequence-verify/README.md for the
 * throwaway-Postgres recipe). Creates and deletes only its own rows, all
 * prefixed `rs-verify-`.
 *
 *   CLERK_SECRET_KEY=sk_test_x CONFIG_ENCRYPTION_KEY=<32 bytes hex> \
 *     DATABASE_URL=postgres://... pnpm exec tsx scripts/runsafety-verify/runsafety.ts
 *
 * Nothing leaves the machine: the repository host, the model, Clerk and the
 * mail service are answered by a fake inside the fetch interceptor. Every
 * stored "credential" is a synthetic marker.
 */
import type { AddressInfo } from "node:net";
import { and, eq, inArray, sql } from "drizzle-orm";
import express from "express";
import pino from "pino";
import {
  auditLogTable,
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
// The services and routers are imported inside main(), after the fake fetch
// is installed: the Clerk and GitHub clients take a reference to fetch on load.

process.env.RESEND_API_KEY ??= "re_rs_placeholder";

const P = "rs-verify-";
const U = {
  adminA: `${P}admin-a`,
  starter: `${P}starter`,
  other: `${P}other`,
  leaver: `${P}leaver`,
  dual: `${P}dual`,
  adminB: `${P}admin-b`,
};
type Who = keyof typeof U;
const NAMES: Record<Who, [string, string]> = {
  adminA: ["Ada", "Admin"],
  starter: ["Sam", "Starter"],
  other: ["Olu", "Other"],
  leaver: ["Lee", "Leaver"],
  dual: ["Dee", "Dual"],
  adminB: ["Bea", "Admin"],
};
const whoIs = (id: string) => (Object.keys(U) as Who[]).find((k) => U[k] === id);

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

// --- the fake ---------------------------------------------------------------------

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const local = (host: string) => host === "127.0.0.1" || host === "localhost" || host === "::1";

/** The default branch's files, by path. */
const repoFiles = new Map<string, { content: string; sha: string }>();
let head = "h0";
/** When set, every read of the default branch head returns a new commit. */
let headMoves = false;
let moveSeq = 0;
/** The ref every content read asked for. */
const contentRefs: string[] = [];
/** Every write to the repository host. */
const gitWrites: string[] = [];
/** The parent of every commit created. */
const commitParents: string[] = [];
/** The text of every model request. */
const modelBodies: string[] = [];
const mailedTo: string[] = [];

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const req = input instanceof Request ? input : null;
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (local(url.hostname)) return realFetch(input, init);
  const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
  let body = "";
  if (typeof init?.body === "string") body = init.body;
  else if (req) body = await req.clone().text().catch(() => "");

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
      email_addresses: [{ id: "e1", object: "email_address", email_address: `${who}@rs.test`, verification: null, linked_to: [] }],
      phone_numbers: [],
      web3_wallets: [],
      external_accounts: [],
      created_at: 0,
      updated_at: 0,
    });
  }
  if (url.hostname === "api.resend.com") {
    const to = (JSON.parse(body) as { to: string | string[] }).to;
    for (const t of Array.isArray(to) ? to : [to]) mailedTo.push(t.replace(/@rs\.test$/, ""));
    return json({ id: "mail" });
  }
  if (url.hostname === "api.github.com") {
    const p = decodeURIComponent(url.pathname);
    if (method !== "GET") gitWrites.push(`${method} ${p}`);
    const contents = /\/contents\/(.+)$/.exec(p);
    if (contents) {
      contentRefs.push(url.searchParams.get("ref") ?? "(none)");
      const f = repoFiles.get(contents[1]);
      if (!f) return json({ message: "Not Found" }, 404);
      return json({ type: "file", path: contents[1], sha: f.sha, encoding: "base64", content: Buffer.from(f.content).toString("base64") });
    }
    if (/\/git\/ref\/heads\/main$/.test(p) && method === "GET") {
      if (headMoves) head = `hm${++moveSeq}`;
      return json({ ref: "refs/heads/main", object: { sha: head } });
    }
    if (p.endsWith("/git/refs") && method === "POST") return json({ ref: "refs/heads/task", object: { sha: head } }, 201);
    if (/\/git\/refs\/heads\//.test(p) && method === "PATCH") return json({ ref: "refs/heads/task", object: { sha: "c1" } });
    if (p.endsWith("/git/blobs")) return json({ sha: "blob1" }, 201);
    if (/\/git\/commits\/[^/]+$/.test(p)) return json({ sha: p.split("/").pop(), tree: { sha: "tree0" } });
    if (p.endsWith("/git/trees")) return json({ sha: "tree1" }, 201);
    if (p.endsWith("/git/commits") && method === "POST") {
      commitParents.push(...((JSON.parse(body) as { parents?: string[] }).parents ?? []));
      return json({ sha: `c${commitParents.length}` }, 201);
    }
    if (p.endsWith("/pulls") && method === "POST") return json({ html_url: "https://github.com/example/pr/1", number: 1 }, 201);
    if (/\/statuses\//.test(p)) return json({}, 201);
    return json({ message: "not faked" }, 404);
  }
  if (url.hostname === "api.anthropic.com" && url.pathname.endsWith("/messages")) {
    modelBodies.push(body);
    // The review asks for acceptance-criteria coverage; everything else here is a scan.
    const reply = /acCoverage/.test(body)
      ? { summary: "Looks fine.", acCoverage: { covered: [], missed: [], partial: [] }, findings: [], reviewerNote: "" }
      : { findings: [] };
    return json({
      id: "msg_rs",
      type: "message",
      role: "assistant",
      model: (JSON.parse(body) as { model: string }).model,
      content: [{ type: "text", text: JSON.stringify(reply) }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  }
  throw new Error(`outbound call blocked by runsafety-verify: ${url.hostname}`);
}) as typeof fetch;

// --- seed ---------------------------------------------------------------------------

async function cleanup() {
  const users = Object.values(U);
  const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(sql`${projectsTable.name} LIKE ${P + "%"}`);
  const pids = projects.map((p) => p.id);
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(sql`${teamsTable.name} LIKE ${P + "%"}`);
  const tids = teams.map((t) => t.id);
  await db.delete(auditLogTable).where(inArray(auditLogTable.userId, users));
  if (tids.length) await db.delete(auditLogTable).where(inArray(auditLogTable.teamId, tids));
  if (pids.length) {
    const runIds = (await db.select({ id: runsTable.id }).from(runsTable).where(inArray(runsTable.projectId, pids))).map((r) => r.id);
    if (runIds.length) await db.delete(runActionClaimsTable).where(inArray(runActionClaimsTable.runId, runIds));
    await db.delete(runsTable).where(inArray(runsTable.projectId, pids));
    await db.delete(tasksTable).where(inArray(tasksTable.projectId, pids));
    await db.delete(repositoriesTable).where(inArray(repositoriesTable.projectId, pids));
    await db.delete(projectsTable).where(inArray(projectsTable.id, pids));
  }
  if (tids.length) await db.delete(teamsTable).where(inArray(teamsTable.id, tids));
}

const STACK = { frontend: "react", backend: "nodejs", database: "postgresql", language: "typescript", testFramework: "jest", packageManager: "npm" } as const;
const REPO_URL = `https://github.com/example/${P}shared`;

async function seedProject(name: string, owner: string, teamId: number | null) {
  const key = name.toUpperCase();
  const [project] = await db
    .insert(projectsTable)
    .values({ userId: owner, name: `${P}${name}`, plmProvider: "jira", plmProjectKey: key, teamId, visibility: teamId != null ? "team" : "personal" })
    .returning();
  const [repo] = await db
    .insert(repositoriesTable)
    .values({ userId: owner, name: `${P}${name}-repo`, provider: "github", url: REPO_URL, defaultBranch: "main", projectId: project.id, stackProfile: STACK })
    .returning();
  const items = await db
    .insert(tasksTable)
    .values(
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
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

type FileSeed = Partial<typeof suggestionFilesTable.$inferInsert> & { filePath: string; op: "create" | "edit" | "delete" };
async function seedRun(p: Seeded, item: number, starter: string, files: FileSeed[], over: Partial<typeof runsTable.$inferInsert> = {}) {
  const [run] = await db
    .insert(runsTable)
    .values({ userId: starter, runByUserId: starter, projectId: p.project.id, workItemId: p.items[item].id, repositoryId: p.repo.id, status: "succeeded", trigger: "manual", finishedAt: new Date(), ...over })
    .returning();
  const [sug] = await db.insert(suggestionsTable).values({ runId: run.id, agent: "claude", explanation: "x", language: "typescript", score: 8 }).returning();
  if (files.length) {
    await db.insert(suggestionFilesTable).values(
      files.map((f, i) => ({ suggestionId: sug.id, seq: i, resolved: true, applyStatus: "applied" as const, content: "export const x = 1;\n", ...f })),
    );
  }
  return { run, sug };
}
const reload = async (id: number) => (await db.select().from(runsTable).where(eq(runsTable.id, id)))[0];
const settle = () => new Promise((r) => setTimeout(r, 80));

async function main() {
  const { encryptSecret } = await import("../../src/services/configCrypto.js");
  const { getTeamForUser } = await import("../../src/services/teamService.js");
  const { FAILURE_COPY } = await import("../../src/services/failureCopy.js");
  const { holdBeforeDispatch, releaseStrandedDecisions } = await import("../../src/services/scheduledDispatch.js");
  const { clearOverlapSnapshots } = await import("../../src/services/overlapService.js");
  const projectsRouter = (await import("../../src/routes/projects.js")).default;
  const workItemsRouter = (await import("../../src/routes/workItems.js")).default;
  const runsRouter = (await import("../../src/routes/runs.js")).default;
  const reviewRouter = (await import("../../src/routes/review.js")).default;
  const baselineRouter = (await import("../../src/routes/baseline.js")).default;
  await cleanup();

  const [teamA] = await db.insert(teamsTable).values({ name: `${P}A`, ownerUserId: U.adminA, allowPersonalCredentials: true }).returning();
  const [teamB] = await db.insert(teamsTable).values({ name: `${P}B`, ownerUserId: U.adminB, allowPersonalCredentials: true }).returning();
  const earlier = new Date(Date.now() - 86_400_000);
  await db.insert(teamMembersTable).values([
    { teamId: teamA.id, userId: U.adminA, role: "admin", joinedAt: earlier },
    { teamId: teamA.id, userId: U.starter, role: "member", joinedAt: earlier },
    { teamId: teamA.id, userId: U.other, role: "member", joinedAt: earlier },
    { teamId: teamA.id, userId: U.leaver, role: "member", joinedAt: earlier },
    // dual: an admin of A, who joined B as a member later, so B is the active workspace.
    { teamId: teamA.id, userId: U.dual, role: "admin", joinedAt: earlier },
    { teamId: teamB.id, userId: U.adminB, role: "admin", joinedAt: earlier },
    { teamId: teamB.id, userId: U.dual, role: "member", joinedAt: new Date() },
  ]);
  for (const [teamId, label] of [[teamA.id, "wsA"], [teamB.id, "wsB"]] as const) {
    await db.insert(teamIntegrationsTable).values(
      [["ANTHROPIC_API_KEY", `rs-${label}-anthropic`], ["OPENAI_API_KEY", `rs-${label}-openai`], ["GITHUB_TOKEN", `rs-${label}-github`]].map(([key, value]) => ({
        teamId,
        key,
        value: encryptSecret(value),
        setBy: U.adminA,
      })),
    );
  }
  const PA = await seedProject("pa", U.adminA, teamA.id);
  const PB = await seedProject("pb", U.adminB, teamB.id);
  const PP = await seedProject("pp", U.starter, null);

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
  for (const r of [projectsRouter, workItemsRouter, runsRouter, reviewRouter, baselineRouter]) app.use(r);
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
      /* not json */
    }
    return { status: res.status, body: parsed, text };
  };
  const code = (b: Record<string, unknown>) => (b.failure as { code?: string } | undefined)?.code;
  const resetGit = () => {
    gitWrites.length = 0;
    contentRefs.length = 0;
    commitParents.length = 0;
    headMoves = false;
  };

  try {
    // ---- a. a create onto a path that now exists ------------------------------------------
    resetGit();
    head = "h1";
    repoFiles.set("src/landed.ts", { content: "export const landed = true;\n", sha: "s-landed" });
    const aRun = await seedRun(PA, 0, U.starter, [{ op: "create", filePath: "src/landed.ts", content: "export const mine = 1;\n" }]);
    const aRes = await call(U.starter, "POST", `/runs/${aRun.run.id}/commit`, { suggestionId: aRun.sug.id });
    check("a. a create onto an existing path is refused with commit_create_exists", aRes.status === 409 && code(aRes.body) === "commit_create_exists", `${aRes.status} ${code(aRes.body)}`);
    check("a. the refusal names the file and no raw text", aRes.body.path === "src/landed.ts" && aRes.body.error === FAILURE_COPY.commit_create_exists.sentence, String(aRes.body.error));
    check("a. nothing was written to the repository", gitWrites.length === 0, gitWrites.join(", "));
    const aAfter = await reload(aRun.run.id);
    check("a. the run is not marked committed", aAfter.committedSuggestionId == null && aAfter.commitHash == null && aAfter.prUrl == null);
    check("a. the existing file is untouched", repoFiles.get("src/landed.ts")?.content === "export const landed = true;\n");

    // ---- b. the head moves between the read and the write ------------------------------------
    resetGit();
    headMoves = true;
    const bRun = await seedRun(PA, 1, U.starter, [{ op: "create", filePath: "src/fresh-b.ts" }]);
    const bRes = await call(U.starter, "POST", `/runs/${bRun.run.id}/commit`, { suggestionId: bRun.sug.id });
    check("b. a head that moved is refused with commit_head_moved", bRes.status === 409 && code(bRes.body) === "commit_head_moved", `${bRes.status} ${code(bRes.body)}`);
    check("b. nothing was written to the repository", gitWrites.length === 0, gitWrites.join(", "));
    check("b. the run is not marked committed", (await reload(bRun.run.id)).committedSuggestionId == null);
    // A still head: every read is pinned to it, and the commit is built on it.
    resetGit();
    head = "h-still";
    const b2 = await call(U.starter, "POST", `/runs/${bRun.run.id}/commit`, { suggestionId: bRun.sug.id });
    check("b. with a still head the same commit goes through", b2.status === 200, `${b2.status} ${b2.text.slice(0, 120)}`);
    check("b. every file read asked for that exact commit", contentRefs.length > 0 && contentRefs.every((r) => r === "h-still"), contentRefs.join(","));
    check("b. the commit was built on that exact commit", commitParents.length === 1 && commitParents[0] === "h-still", commitParents.join(","));

    // ---- c. re-applied edit: what was committed is what is scanned and reviewed -----------------
    resetGit();
    head = "h2";
    const base = "export function total(a: number, b: number) {\n  return a + b;\n}\n";
    const newer = "// LANDED-LATER-MARKER: a line another change added\n" + base;
    repoFiles.set("src/total.ts", { content: newer, sha: "s-newer" });
    const hunk = { search: "  return a + b;\n", replace: "  return Math.round(a + b);\n" };
    const stored = base.replace(hunk.search, hunk.replace);
    const cRun = await seedRun(PA, 2, U.starter, [{ op: "edit", filePath: "src/total.ts", content: stored, hunks: [hunk], sourceBlobSha: "s-older" }]);
    const cRes = await call(U.starter, "POST", `/runs/${cRun.run.id}/commit`, { suggestionId: cRun.sug.id });
    check("c. the commit re-applies the edit onto the newer file", cRes.status === 200, `${cRes.status} ${cRes.text.slice(0, 120)}`);
    const [cFile] = await db.select().from(suggestionFilesTable).where(eq(suggestionFilesTable.suggestionId, cRun.sug.id));
    const committed = newer.replace(hunk.search, hunk.replace);
    check("c. the stored content is what was committed", cFile.content === committed, JSON.stringify(cFile.content?.slice(0, 60)));
    check("c. the stored source sha is the file it was applied to", cFile.sourceBlobSha === "s-newer", String(cFile.sourceBlobSha));
    check("c. the stored hunks are kept", JSON.stringify(cFile.hunks) === JSON.stringify([hunk]));
    modelBodies.length = 0;
    const scan = await call(U.starter, "POST", `/runs/${cRun.run.id}/security`, {});
    await settle();
    check("c. the security scan ran", scan.status === 200 || scan.status === 202, `${scan.status}`);
    check(
      "c. the security scan read the committed content, not the stored older one",
      modelBodies.some((b) => b.includes("LANDED-LATER-MARKER") && b.includes("Math.round")),
      `${modelBodies.length} model call(s)`,
    );
    modelBodies.length = 0;
    const review = await call(U.starter, "POST", `/runs/${cRun.run.id}/review`, {});
    await settle();
    check("c. the review ran", review.status === 200 || review.status === 202, `${review.status}`);
    check("c. the review read the committed content", modelBodies.some((b) => b.includes("LANDED-LATER-MARKER") && b.includes("Math.round")), `${modelBodies.length} model call(s)`);

    // ---- d. scheduled runs and the active item ---------------------------------------------------
    const soon = new Date(Date.now() + 10 * 60_000);
    const later = new Date(Date.now() + 60 * 60_000);
    await seedRun(PA, 3, U.other, [], { status: "scheduled", trigger: "scheduled", scheduledAt: soon, finishedAt: null });
    const blocked = await call(U.starter, "POST", `/work-items/${PA.items[3].id}/runs`, {});
    check("d. a run scheduled within 15 minutes makes the item active", blocked.status === 409 && code(blocked.body) === "run_active", `${blocked.status} ${code(blocked.body)}`);
    check("d. the refusal says who scheduled it, by name", String(blocked.body.error).includes("Olu Other") && !blocked.text.includes("@rs.test"), String(blocked.body.error));
    await seedRun(PA, 4, U.other, [], { status: "scheduled", trigger: "scheduled", scheduledAt: later, finishedAt: null });
    const free = await call(U.starter, "POST", `/work-items/${PA.items[4].id}/runs`, {});
    check("d. a run scheduled an hour out does not block the item", free.status === 202, `${free.status} ${free.text.slice(0, 100)}`);
    // The dispatcher: a due scheduled run on an item with a run in flight is held.
    await seedRun(PA, 5, U.starter, [], { status: "running", startedAt: new Date(), finishedAt: null });
    const due = await seedRun(PA, 5, U.other, [], { status: "queued", trigger: "scheduled", scheduledAt: new Date(Date.now() - 60_000), finishedAt: null });
    mailedTo.length = 0;
    const dHold = await holdBeforeDispatch(due.run.id, new Set());
    await settle();
    const dRow = await reload(due.run.id);
    check("d. a due run on an item with a run in flight is held, not started", dHold.held && dRow.status === "held" && dRow.startedAt == null, dRow.status);
    const dPage = await call(U.other, "GET", `/runs/${due.run.id}`);
    const dRun = dPage.body.run as { failure?: { code?: string } } | undefined;
    check("d. the run page shows the reason in words", dRun?.failure?.code === "held_item_busy", JSON.stringify(dRun?.failure));
    check("d. the person who scheduled it is told", mailedTo.includes("other"), mailedTo.join(","));
    // Two due runs on one item in one tick: the second is held.
    const twinA = await seedRun(PA, 6, U.other, [], { status: "queued", trigger: "scheduled", scheduledAt: new Date(), finishedAt: null });
    const twinHold = await holdBeforeDispatch(twinA.run.id, new Set([PA.items[6].id]));
    check("d. a second due run on an item started this tick is held", twinHold.held && (await reload(twinA.run.id)).status === "held");

    // ---- e. the starter left the workspace ----------------------------------------------------------
    const leftRun = await seedRun(PA, 7, U.leaver, [], { status: "queued", trigger: "scheduled", scheduledAt: new Date(), finishedAt: null });
    await db.delete(teamMembersTable).where(and(eq(teamMembersTable.teamId, teamA.id), eq(teamMembersTable.userId, U.leaver)));
    mailedTo.length = 0;
    const eHold = await holdBeforeDispatch(leftRun.run.id, new Set());
    await settle();
    const eRow = await reload(leftRun.run.id);
    check("e. a run whose starter left is held, not started", eHold.held && eRow.status === "held" && eRow.startedAt == null, eRow.status);
    const ePage = await call(U.adminA, "GET", `/runs/${leftRun.run.id}`);
    check("e. the reason reads held_starter_left", (ePage.body.run as { failure?: { code?: string } })?.failure?.code === "held_starter_left");
    check("e. the workspace's admins are told, not the person who left", mailedTo.includes("adminA") && mailedTo.includes("dual") && !mailedTo.includes("leaver"), mailedTo.join(","));
    const eAudit = await db.select().from(auditLogTable).where(and(eq(auditLogTable.action, "run.held"), eq(auditLogTable.entityId, leftRun.run.id)));
    check("e. the hold is audited", eAudit.length === 1);

    // ---- f. an approved run nobody started ------------------------------------------------------------
    const ago = (m: number) => new Date(Date.now() - m * 60_000);
    const stranded = await seedRun(PB, 0, U.adminB, [], { status: "queued", startedAt: ago(40), approvedAt: ago(20), approvedByUserId: U.adminB, finishedAt: null });
    const fresh = await seedRun(PB, 1, U.adminB, [], { status: "queued", startedAt: ago(40), approvedAt: ago(1), approvedByUserId: U.adminB, finishedAt: null });
    const edited = await seedRun(PB, 2, U.adminB, [], { status: "queued", startedAt: ago(40), finishedAt: null });
    await db.insert(changePlansTable).values({ runId: edited.run.id, status: "ready", revision: 2, createdAt: ago(2) });
    const neverStarted = await seedRun(PB, 3, U.adminB, [], { status: "queued", finishedAt: null });
    const blockedBefore = await call(U.adminB, "POST", `/work-items/${PB.items[0].id}/runs`, {});
    check("f. before release, the stranded run blocks its item", blockedBefore.status === 409, `${blockedBefore.status}`);
    const released = await releaseStrandedDecisions();
    check("f. the stranded approved run is released", released.includes(stranded.run.id), released.join(","));
    check(
      "f. a recent approval, a recent edit and a never-started manual run are left alone",
      !released.includes(fresh.run.id) && !released.includes(edited.run.id) && !released.includes(neverStarted.run.id),
      released.join(","),
    );
    const fRow = await reload(stranded.run.id);
    check("f. it reads decision_never_started in words", fRow.status === "failed" && fRow.error === FAILURE_COPY.decision_never_started.sentence, fRow.status);
    const freed = await call(U.adminB, "POST", `/work-items/${PB.items[0].id}/runs`, {});
    check("f. its item is free again", freed.status === 202, `${freed.status} ${freed.text.slice(0, 100)}`);

    // ---- g. the role in the project's own workspace -------------------------------------------------
    await db.update(projectsTable).set({ requireSecondApprover: true }).where(eq(projectsTable.id, PA.project.id));
    const parked = await seedRun(PA, 0, U.starter, [], { status: "awaiting_review", finishedAt: null });
    const dualActive = await getTeamForUser(U.dual);
    check("g. dual's active workspace is B, where they are a member", dualActive?.team.id === teamB.id && dualActive.role === "member");
    const asDual = await call(U.dual, "GET", `/runs/${parked.run.id}`);
    const capsDual = asDual.body.capabilities as { decidePlan?: boolean } | undefined;
    check("g. an admin of the project's workspace may decide, whatever their active workspace", capsDual?.decidePlan === true, JSON.stringify(capsDual));
    const asOther = await call(U.other, "GET", `/runs/${parked.run.id}`);
    check("g. a member of the project's workspace may not", (asOther.body.capabilities as { decidePlan?: boolean })?.decidePlan === false);
    const asAdminB = await call(U.adminB, "GET", `/runs/${parked.run.id}`);
    check("g. an admin of another workspace cannot even read it", asAdminB.status === 404, `${asAdminB.status}`);
    await db.update(projectsTable).set({ requireSecondApprover: false }).where(eq(projectsTable.id, PA.project.id));

    // ---- k. the board snapshot never widens what a viewer sees ----------------------------------------
    await db.delete(runsTable).where(inArray(runsTable.projectId, [PA.project.id, PB.project.id, PP.project.id]));
    const shared = [{ op: "edit" as const, filePath: "src/shared.ts", hunks: [] }];
    const kA = await seedRun(PA, 0, U.starter, shared);
    const kA2 = await seedRun(PA, 1, U.other, shared);
    const kB = await seedRun(PB, 0, U.adminB, shared);
    const kP = await seedRun(PP, 0, U.starter, shared);
    clearOverlapSnapshots();
    type Item = { id: number; overlaps: Array<{ runId: number }> };
    const board = async (as: string, p: Seeded) => {
      const r = await call(as, "GET", `/projects/${p.project.id}/work-items`);
      return { status: r.status, text: r.text, items: r.body as unknown as Item[] };
    };
    const runIdsOn = (items: Item[]) => new Set(items.flatMap((i) => (i.overlaps ?? []).map((o) => o.runId)));
    // B's admin builds the snapshot first: it holds every project's runs on the URL.
    const bBoard = await board(U.adminB, PB);
    const bSees = runIdsOn(bBoard.items);
    check("k. B sees nothing from A or from an unshared project", !bSees.has(kA.run.id) && !bSees.has(kA2.run.id) && !bSees.has(kP.run.id), [...bSees].join(","));
    check("k. no title or name from A reaches B", !bBoard.text.includes("PA item") && !bBoard.text.includes("Sam Starter") && !bBoard.text.includes("PP item"));
    // Within the reuse window, A's member reads the same snapshot.
    const aBoard = await board(U.other, PA);
    const aSees = runIdsOn(aBoard.items);
    check("k. A sees A's own overlap", aSees.has(kA.run.id) && aSees.has(kA2.run.id), [...aSees].join(","));
    check("k. A never sees B's run or the unshared project's", !aSees.has(kB.run.id) && !aSees.has(kP.run.id), [...aSees].join(","));
    check("k. no title or name from B reaches A", !aBoard.text.includes("PB item") && !aBoard.text.includes("Bea Admin"));
    // The unshared project's creator sees their own project's note with A's shared runs (they are a member of A).
    const pBoard = await board(U.starter, PP);
    const pSees = runIdsOn(pBoard.items);
    check("k. a member of A sees A's runs on their own project's board, never B's", pSees.has(kA.run.id) && !pSees.has(kB.run.id), [...pSees].join(","));
    // A viewer who cannot read the project gets nothing at all.
    const outsider = await call(U.adminB, "GET", `/projects/${PA.project.id}/work-items`);
    check("k. a viewer who cannot read the project gets not found", outsider.status === 404, `${outsider.status}`);

    // ---- l. the board carries at most 5 overlapping runs and 5 files each (RUN SAFETY 2 b) ---------------
    await db.delete(runsTable).where(inArray(runsTable.projectId, [PA.project.id, PB.project.id, PP.project.id]));
    const many = ["a", "b", "c", "d", "e", "f", "g"].map((x) => ({ op: "edit" as const, filePath: `src/many/${x}.ts`, hunks: [] }));
    const extra = await db
      .insert(tasksTable)
      .values(
        Array.from({ length: 20 }, (_, n) => ({
          userId: U.adminA,
          projectId: PA.project.id,
          repositoryId: PA.repo.id,
          externalId: `PA-X${n + 1}`,
          source: "manual",
          type: "task",
          itemType: "task" as const,
          title: `PA extra ${n + 1}`,
          status: "open",
          priority: "medium",
        })),
      )
      .returning();
    const PAX: Seeded = { ...PA, items: [...PA.items, ...extra] };
    const lTarget = await seedRun(PAX, 0, U.starter, many);
    const lReadable: number[] = [];
    for (let n = 0; n < 20; n++) lReadable.push((await seedRun(PAX, 8 + n, U.starter, many)).run.id);
    // Runs the viewer cannot read, on the same repository: B's shared project and the unshared one.
    const lHidden: number[] = [];
    for (let n = 1; n < 5; n++) lHidden.push((await seedRun(PB, n, U.adminB, many)).run.id);
    for (let n = 1; n < 4; n++) lHidden.push((await seedRun(PP, n, U.starter, many)).run.id);
    clearOverlapSnapshots();
    type CappedItem = { id: number; overlaps: Array<{ runId: number; sharedFiles: string[]; moreFiles: number }>; moreOverlaps: number };
    const lBoard = await call(U.other, "GET", `/projects/${PA.project.id}/work-items`);
    const lItem = (lBoard.body as unknown as CappedItem[]).find((i) => i.id === PA.items[0].id);
    check(
      "l. a board item with 20 overlapping runs carries 5 and counts the other 15",
      lItem?.overlaps.length === 5 && lItem.moreOverlaps === 15,
      `${lItem?.overlaps.length} carried, ${lItem?.moreOverlaps} more`,
    );
    check(
      "l. each carried run lists 5 files and counts the rest",
      !!lItem && lItem.overlaps.every((o) => o.sharedFiles.length === 5 && o.moreFiles === 2),
      JSON.stringify(lItem?.overlaps.map((o) => [o.sharedFiles.length, o.moreFiles])),
    );
    check(
      "l. the carried runs and the count never include a run the viewer cannot read",
      !!lItem && lItem.overlaps.every((o) => lReadable.includes(o.runId)) && !lBoard.text.includes("PB item") && !lBoard.text.includes("Bea Admin"),
      `${lHidden.length} hidden runs seeded`,
    );
    check(
      "l. the carried five are the newest",
      !!lItem && JSON.stringify(lItem.overlaps.map((o) => o.runId)) === JSON.stringify([...lReadable].sort((a, b) => b - a).slice(0, 5)),
    );
    const lRun = await call(U.other, "GET", `/runs/${lTarget.run.id}`);
    const lFull = (lRun.body.overlaps ?? []) as Array<{ runId: number; sharedFiles: string[] }>;
    check(
      "l. the run page keeps the full list: all 20, every file",
      lFull.length === 20 && lFull.every((o) => o.sharedFiles.length === 7),
      `${lFull.length} runs`,
    );

    // ---- m. code review and baseline scans read the role in the PROJECT's workspace (RUN SAFETY 2 c) -----
    // dual: admin of A, member of B, active in B. other: member of A. adminB: admin of B only.
    const dualReview = await call(U.dual, "GET", `/repositories/${PA.repo.id}/review`);
    const dualBaseline = await call(U.dual, "GET", `/repositories/${PA.repo.id}/baseline`);
    check(
      "m. an admin of the project's workspace, active in another, may run both scans",
      dualReview.body.canReview === true && dualBaseline.body.canScan === true,
      `review ${dualReview.status} ${dualReview.body.canReview}, baseline ${dualBaseline.status} ${dualBaseline.body.canScan}`,
    );
    const memberReview = await call(U.other, "GET", `/repositories/${PA.repo.id}/review`);
    const memberBaseline = await call(U.other, "GET", `/repositories/${PA.repo.id}/baseline`);
    check(
      "m. a member of the project's workspace may not",
      memberReview.body.canReview === false && memberBaseline.body.canScan === false,
    );
    const memberStartReview = await call(U.other, "POST", `/repositories/${PA.repo.id}/review`, { acknowledgedFileCount: 1 });
    const memberStartScan = await call(U.other, "POST", `/repositories/${PA.repo.id}/baseline`, { acknowledgedFileCount: 1 });
    check(
      "m. the server refuses a member's start, whatever the screen shows",
      memberStartReview.status === 403 && memberStartScan.status === 403,
      `${memberStartReview.status}/${memberStartScan.status}`,
    );
    // An admin of B, where the dual member is active, is nothing on A's repository.
    const bAdminReview = await call(U.adminB, "GET", `/repositories/${PA.repo.id}/review`);
    check("m. an admin of another workspace cannot even read it", bAdminReview.status === 404, `${bAdminReview.status}`);
    // And dual on B's repository, where they are only a member: refused.
    const dualOnB = await call(U.dual, "GET", `/repositories/${PB.repo.id}/review`);
    check("m. the same person on their active workspace's repository, as a member: refused", dualOnB.body.canReview === false, `${dualOnB.status}`);
  } finally {
    server.close();
    await cleanup();
  }
  console.log(failures === 0 ? "\nAll runsafety-verify checks passed." : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
