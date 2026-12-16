/**
 * Data-layer checks for TEAM ACCESS 7 (admin actions on projects,
 * repositories and members), against real Postgres, through the real routers.
 *
 *   a. an admin who did not create a project edits it, connects a
 *      repository, rebuilds the index and deletes it
 *   b. a member is refused on every one of those
 *   c. an admin of workspace A is told "not found" on a project in B
 *   d. deleting a project removes its stored documents, file and record,
 *      keeps audit and override rows, and is refused with a run in flight or
 *      a name that does not match
 *   e. a storage failure part way leaves the project intact and says so;
 *      a retry finishes the job
 *   f. the last admin can be neither removed nor demoted, including by two
 *      admins demoting each other at once
 *   g. after the creator is removed: other members open the board, run,
 *      commit and sync; the removed person gets "not found" everywhere; their
 *      scheduled run is held; their invitations and stale claims are released
 *   h. the member list names people, never shows an id as a name, and says
 *      what the viewer may do
 *
 * Needs DATABASE_URL (0033, 0038, 0065, 0066 and 0067 applied) and a
 * throwaway CONFIG_ENCRYPTION_KEY (see ../sequence-verify/README.md for the
 * throwaway-Postgres recipe). Creates and deletes only its own rows, all
 * prefixed `av-verify-`.
 *
 *   CLERK_SECRET_KEY=sk_test_x CONFIG_ENCRYPTION_KEY=<32 bytes hex> \
 *     DATABASE_URL=postgres://... pnpm exec tsx scripts/admin-verify/admin.ts
 *
 * Nothing leaves the machine: Clerk, GitHub, Jira, the index service, Resend
 * and document storage are answered by a fake inside the fetch interceptor.
 * Every stored "credential" is a marker.
 */
import type { AddressInfo } from "node:net";
import { and, eq, inArray, sql } from "drizzle-orm";
import express from "express";
import pino from "pino";
import {
  aegisOverridesTable,
  auditLogTable,
  db,
  knowledgeChunksTable,
  knowledgeSourcesTable,
  projectsTable,
  repositoriesTable,
  runActionClaimsTable,
  runsTable,
  sequenceOverridesTable,
  suggestionFilesTable,
  suggestionsTable,
  tasksTable,
  teamIntegrationsTable,
  teamInvitesTable,
  teamMembersTable,
  teamsTable,
} from "@workspace/db";
// Routers are imported inside main(), after the fake fetch and the env are set.

process.env.SUPABASE_URL = "https://sb.av.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "av-service-role-marker";
process.env.GRAPHIFY_SERVICE_URL = "https://graphify.av.test";
process.env.GRAPHIFY_SERVICE_SECRET = "av-graphify-marker";
process.env.RESEND_API_KEY = "av-resend-marker";

const P = "av-verify-";
const U = {
  creator: "user_avcreator",
  adminA: "user_avadminA",
  member: "user_avmember",
  adminB: "user_avadminB",
  adminC: "user_avadminC",
  memberC: "user_avmemberC",
  adminD1: "user_avadminD1",
  adminD2: "user_avadminD2",
};
type Who = keyof typeof U;
const NAMES: Record<Who, [string, string]> = {
  creator: ["Cy", "Creator"],
  adminA: ["Ada", "Admin"],
  member: ["Mo", "Member"],
  adminB: ["Bea", "Admin"],
  adminC: ["Cal", "Admin"],
  memberC: ["Cora", "Member"],
  adminD1: ["Dan", "One"],
  adminD2: ["Dee", "Two"],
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

/** Paths in the bucket. A remove of a missing path succeeds, as Supabase's does. */
const bucket = new Set<string>();
/** Paths whose removal fails, to simulate storage going down part way. */
const failRemove = new Set<string>();
const removeCalls: string[] = [];
const mailedTo: string[] = [];
const indexCalls: string[] = [];
let head = "h1";
let commits = 0;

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
      email_addresses: [
        { id: "e1", object: "email_address", email_address: `${who}@av.test`, verification: { status: "verified" }, linked_to: [] },
      ],
      phone_numbers: [],
      web3_wallets: [],
      external_accounts: [],
      created_at: 0,
      updated_at: 0,
    });
  }
  if (url.hostname === "api.resend.com") {
    const to = (JSON.parse(body) as { to: string | string[] }).to;
    for (const t of Array.isArray(to) ? to : [to]) mailedTo.push(t.replace(/@av\.test$/, ""));
    return json({ id: "mail" });
  }
  if (url.hostname === "sb.av.test") {
    // remove([path]) is DELETE /storage/v1/object/<bucket> with {prefixes}.
    if (method === "DELETE" && url.pathname.startsWith("/storage/v1/object/")) {
      const prefixes = (JSON.parse(body) as { prefixes: string[] }).prefixes;
      removeCalls.push(...prefixes);
      if (prefixes.some((p) => failRemove.has(p))) {
        return json({ statusCode: "500", error: "internal", message: "storage unavailable" }, 500);
      }
      for (const p of prefixes) bucket.delete(p);
      return json(prefixes.map((name) => ({ name })));
    }
    return json({ statusCode: "404", error: "not_found", message: "not faked" }, 404);
  }
  if (url.hostname === "graphify.av.test") {
    indexCalls.push(`${method} ${url.pathname}`);
    return json({ accepted: true }, 202);
  }
  if (url.hostname.endsWith(".jira.test")) {
    if (url.pathname === "/rest/api/3/search/jql") {
      return json({
        issues: [
          {
            key: "PA-1",
            fields: {
              summary: "PA item 1",
              description: null,
              issuetype: { name: "Task" },
              priority: { name: "Medium" },
              parent: null,
              status: { name: "To Do", statusCategory: { key: "new" } },
              updated: "2026-12-01T00:00:00.000+0000",
              labels: [],
              issuelinks: [],
            },
          },
        ],
        isLast: true,
      });
    }
    return json({ errorMessages: ["not faked"] }, 404);
  }
  if (url.hostname === "api.github.com") {
    const p = decodeURIComponent(url.pathname);
    if (/^\/repos\/example\/[^/]+$/.test(p) && method === "GET") return json({ default_branch: "main" });
    if (/\/contents\//.test(p)) return json({ message: "Not Found" }, 404);
    // The tree stack detection reads on connect.
    if (/\/git\/trees\/[^/]+$/.test(p) && method === "GET") {
      return json({ sha: "tree0", truncated: false, tree: [{ path: "package.json", type: "blob" }, { path: "src/index.ts", type: "blob" }] });
    }
    if (/\/git\/ref\/heads\/main$/.test(p) && method === "GET") return json({ ref: "refs/heads/main", object: { sha: head } });
    if (p.endsWith("/git/refs") && method === "POST") return json({ ref: "refs/heads/task", object: { sha: head } }, 201);
    if (/\/git\/refs\/heads\//.test(p) && method === "PATCH") return json({ ref: "refs/heads/task", object: { sha: "c1" } });
    if (p.endsWith("/git/blobs")) return json({ sha: "blob1" }, 201);
    if (/\/git\/commits\/[^/]+$/.test(p)) return json({ sha: p.split("/").pop(), tree: { sha: "tree0" } });
    if (p.endsWith("/git/trees")) return json({ sha: "tree1" }, 201);
    if (p.endsWith("/git/commits") && method === "POST") return json({ sha: `c${++commits}` }, 201);
    if (p.endsWith("/pulls") && method === "POST") return json({ html_url: "https://github.com/example/pr/1", number: 1 }, 201);
    if (/\/statuses\//.test(p)) return json({}, 201);
    return json({ message: "not faked" }, 404);
  }
  throw new Error(`outbound call blocked by admin-verify: ${url.hostname}`);
}) as typeof fetch;

// --- seed ---------------------------------------------------------------------------

async function cleanup() {
  const users = Object.values(U);
  const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(sql`${projectsTable.name} LIKE ${P + "%"}`);
  const pids = projects.map((p) => p.id);
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(sql`${teamsTable.name} LIKE ${P + "%"}`);
  const tids = teams.map((t) => t.id);
  // Audit before workspaces: 0065 refuses the reverse.
  await db.delete(auditLogTable).where(inArray(auditLogTable.userId, users));
  if (tids.length) {
    await db.delete(auditLogTable).where(inArray(auditLogTable.teamId, tids));
    await db.delete(aegisOverridesTable).where(inArray(aegisOverridesTable.teamId, tids));
    await db.delete(sequenceOverridesTable).where(inArray(sequenceOverridesTable.teamId, tids));
  }
  await db.delete(knowledgeSourcesTable).where(sql`${knowledgeSourcesTable.storagePath} LIKE ${P + "%"}`);
  if (pids.length) {
    const runIds = (await db.select({ id: runsTable.id }).from(runsTable).where(inArray(runsTable.projectId, pids))).map((r) => r.id);
    if (runIds.length) await db.delete(runActionClaimsTable).where(inArray(runActionClaimsTable.runId, runIds));
    await db.delete(runsTable).where(inArray(runsTable.projectId, pids));
    await db.delete(tasksTable).where(inArray(tasksTable.projectId, pids));
    await db.delete(repositoriesTable).where(inArray(repositoriesTable.projectId, pids));
    await db.delete(projectsTable).where(inArray(projectsTable.id, pids));
  }
  await db.delete(repositoriesTable).where(sql`${repositoriesTable.name} LIKE ${P + "%"}`);
  if (tids.length) await db.delete(teamsTable).where(inArray(teamsTable.id, tids));
}

const STACK = { frontend: "react", backend: "nodejs", database: "postgresql", language: "typescript", testFramework: "jest", packageManager: "npm" } as const;

async function seedProject(name: string, owner: string, teamId: number, withRepo = true) {
  const key = name.toUpperCase();
  const [project] = await db
    .insert(projectsTable)
    .values({ userId: owner, name: `${P}${name}`, plmProvider: "jira", plmProjectKey: key, teamId, visibility: "team" })
    .returning();
  const [repo] = withRepo
    ? await db
        .insert(repositoriesTable)
        .values({ userId: owner, name: `${P}${name}-repo`, provider: "github", url: `https://github.com/example/${P}${name}`, defaultBranch: "main", projectId: project.id, stackProfile: STACK })
        .returning()
    : [undefined];
  const items = await db
    .insert(tasksTable)
    .values(
      [1, 2, 3, 4].map((n) => ({
        userId: owner,
        projectId: project.id,
        repositoryId: repo?.id ?? null,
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

async function seedRun(p: Seeded, item: number, starter: string, over: Partial<typeof runsTable.$inferInsert> = {}) {
  const [run] = await db
    .insert(runsTable)
    .values({ userId: starter, runByUserId: starter, projectId: p.project.id, workItemId: p.items[item].id, repositoryId: p.repo?.id ?? null, status: "succeeded", trigger: "manual", finishedAt: new Date(), ...over })
    .returning();
  const [sug] = await db.insert(suggestionsTable).values({ runId: run.id, agent: "claude", explanation: "x", language: "typescript", score: 8 }).returning();
  await db.insert(suggestionFilesTable).values({
    suggestionId: sug.id,
    seq: 0,
    op: "create",
    filePath: `src/new-${run.id}.ts`,
    resolved: true,
    applyStatus: "applied",
    content: "export const x = 1;\n",
  });
  return { run, sug };
}

async function seedDocs(p: Seeded, n: number) {
  const out: (typeof knowledgeSourcesTable.$inferSelect)[] = [];
  for (let i = 0; i < n; i++) {
    const storagePath = `${P}${p.project.userId}/${p.project.id}/r${i}/doc${i}.md`;
    const [s] = await db
      .insert(knowledgeSourcesTable)
      .values({ userId: p.project.userId, projectId: p.project.id, docType: "architecture", title: `Doc ${i}`, fileName: `doc${i}.md`, mimeType: "text/markdown", sizeBytes: 10, storagePath, status: "ready", chunkCount: 1 })
      .returning();
    await db.insert(knowledgeChunksTable).values({ sourceId: s.id, userId: p.project.userId, projectId: p.project.id, seq: 0, text: `passage ${i}` });
    bucket.add(storagePath);
    out.push(s);
  }
  return out;
}

const projectRow = async (id: number) => (await db.select().from(projectsTable).where(eq(projectsTable.id, id)))[0];
const settle = () => new Promise((r) => setTimeout(r, 80));

async function main() {
  const { encryptSecret } = await import("../../src/services/configCrypto.js");
  const { getTeamForUser } = await import("../../src/services/teamService.js");
  const { deleteProject } = await import("../../src/services/projectDelete.js");
  const { holdBeforeDispatch } = await import("../../src/services/scheduledDispatch.js");
  const projectsRouter = (await import("../../src/routes/projects.js")).default;
  const repositoriesRouter = (await import("../../src/routes/repositories.js")).default;
  const teamsRouter = (await import("../../src/routes/teams.js")).default;
  const runsRouter = (await import("../../src/routes/runs.js")).default;
  const workItemsRouter = (await import("../../src/routes/workItems.js")).default;
  await cleanup();

  const earlier = new Date(Date.now() - 86_400_000);
  // Workspace A: set up by the creator, who is therefore its owner.
  const [teamA] = await db.insert(teamsTable).values({ name: `${P}A`, ownerUserId: U.creator, allowPersonalCredentials: true }).returning();
  const [teamB] = await db.insert(teamsTable).values({ name: `${P}B`, ownerUserId: U.adminB, allowPersonalCredentials: true }).returning();
  const [teamC] = await db.insert(teamsTable).values({ name: `${P}C`, ownerUserId: U.adminC, allowPersonalCredentials: true }).returning();
  const [teamD] = await db.insert(teamsTable).values({ name: `${P}D`, ownerUserId: U.adminD1, allowPersonalCredentials: true }).returning();
  await db.insert(teamMembersTable).values([
    { teamId: teamA.id, userId: U.creator, role: "admin", joinedAt: earlier },
    { teamId: teamA.id, userId: U.adminA, role: "admin", joinedAt: earlier },
    { teamId: teamA.id, userId: U.member, role: "member", joinedAt: earlier },
    { teamId: teamB.id, userId: U.adminB, role: "admin", joinedAt: earlier },
    { teamId: teamC.id, userId: U.adminC, role: "admin", joinedAt: earlier },
    { teamId: teamC.id, userId: U.memberC, role: "member", joinedAt: earlier },
    { teamId: teamD.id, userId: U.adminD1, role: "admin", joinedAt: earlier },
    { teamId: teamD.id, userId: U.adminD2, role: "admin", joinedAt: earlier },
  ]);
  for (const teamId of [teamA.id, teamB.id]) {
    await db.insert(teamIntegrationsTable).values(
      Object.entries({
        GITHUB_TOKEN: "av-github",
        ANTHROPIC_API_KEY: "av-anthropic",
        OPENAI_API_KEY: "av-openai",
        JIRA_DOMAIN: "av.jira.test",
        JIRA_EMAIL: "av-jira-email",
        JIRA_API_TOKEN: "av-jira",
      }).map(([key, value]) => ({ teamId, key, value: encryptSecret(value), setBy: U.creator })),
    );
  }

  // Every project in A is the creator's: the admin and the member did not make any of them.
  const PA = await seedProject("pa", U.creator, teamA.id); // lives on after the creator leaves
  const PE = await seedProject("pe", U.creator, teamA.id); // edited, re-indexed
  const PN = await seedProject("pn", U.creator, teamA.id, false); // no repository yet
  const PD = await seedProject("pd", U.creator, teamA.id); // deleted
  const PF = await seedProject("pf", U.creator, teamA.id); // a run in flight
  const PS = await seedProject("ps", U.creator, teamA.id); // storage fails part way
  const PM = await seedProject("pm", U.creator, teamA.id); // a member and B's admin try to delete it
  const PB = await seedProject("pb", U.adminB, teamB.id);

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
  for (const r of [projectsRouter, repositoriesRouter, teamsRouter, runsRouter, workItemsRouter]) app.use(r);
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
    let parsed: unknown = {};
    try {
      parsed = JSON.parse(text);
    } catch {
      /* empty */
    }
    return { status: res.status, body: parsed as Record<string, unknown>, text };
  };
  const code = (b: Record<string, unknown>) => (b.failure as { code?: string } | undefined)?.code;
  const connectBody = (p: Seeded, n: string) => ({
    name: `${P}${n}-connected`,
    provider: "github",
    url: `https://github.com/example/${P}${n}-connected`,
    defaultBranch: "main",
    projectId: p.project.id,
    stackProfile: STACK,
    setup: "none",
  });

  try {
    // ---- b. a member is refused on every admin action ------------------------------------------------
    const mPatch = await call(U.member, "PATCH", `/projects/${PE.project.id}`, { name: `${P}pe-by-member` });
    check("b. a member cannot edit a shared project", mPatch.status === 403 && code(mPatch.body) === "admin_only", `${mPatch.status}`);
    const mConnect = await call(U.member, "POST", "/repositories", connectBody(PN, "m"));
    check("b. a member cannot connect a repository", mConnect.status === 403 && code(mConnect.body) === "admin_only", `${mConnect.status}`);
    const mRebuild = await call(U.member, "POST", `/repositories/${PE.repo!.id}/graph/rebuild`);
    check("b. a member cannot rebuild the index", mRebuild.status === 403 && code(mRebuild.body) === "admin_only", `${mRebuild.status}`);
    const mDisconnect = await call(U.member, "DELETE", `/repositories/${PE.repo!.id}`);
    check("b. a member cannot disconnect a repository", mDisconnect.status === 403, `${mDisconnect.status}`);
    const mDelete = await call(U.member, "DELETE", `/projects/${PM.project.id}`, { confirmName: PM.project.name });
    check("b. a member cannot delete a shared project", mDelete.status === 403 && code(mDelete.body) === "admin_only", `${mDelete.status}`);
    check("b. the project a member tried to delete is still there", (await projectRow(PM.project.id)) != null);
    const mProject = await call(U.member, "GET", `/projects/${PE.project.id}`);
    const mCaps = mProject.body.capabilities as { editProject?: boolean } | undefined;
    check("b. the page tells a member they may not edit", mProject.status === 200 && mCaps?.editProject === false, JSON.stringify(mCaps));

    // ---- c. an admin of B has no power over A --------------------------------------------------------
    for (const [label, method, path, body] of [
      ["edit", "PATCH", `/projects/${PE.project.id}`, { name: `${P}pe-by-b` }],
      ["delete", "DELETE", `/projects/${PM.project.id}`, { confirmName: PM.project.name }],
      ["connect", "POST", "/repositories", connectBody(PN, "b")],
      ["rebuild", "POST", `/repositories/${PE.repo!.id}/graph/rebuild`, undefined],
      ["disconnect", "DELETE", `/repositories/${PE.repo!.id}`, undefined],
      ["change a role", "PATCH", `/teams/${teamA.id}/members/${U.member}`, { role: "admin" }],
      ["remove a member", "DELETE", `/teams/${teamA.id}/members/${U.member}`, undefined],
    ] as const) {
      const r = await call(U.adminB, method, path, body);
      check(`c. an admin of B trying to ${label} in A is told not found`, r.status === 404, `${r.status} ${r.text.slice(0, 80)}`);
    }
    check("c. nothing in A changed", (await projectRow(PE.project.id)).name === PE.project.name && (await projectRow(PM.project.id)) != null);

    // ---- a. an admin who did not create a project manages it ----------------------------------------
    const aProject = await call(U.adminA, "GET", `/projects/${PE.project.id}`);
    check("a. the page tells a non-creating admin they may edit", (aProject.body.capabilities as { editProject?: boolean })?.editProject === true);
    const aPatch = await call(U.adminA, "PATCH", `/projects/${PE.project.id}`, { name: `${P}pe-renamed` });
    check("a. a non-creating admin edits the project", aPatch.status === 200 && (await projectRow(PE.project.id)).name === `${P}pe-renamed`, `${aPatch.status}`);
    const aConnect = await call(U.adminA, "POST", "/repositories", connectBody(PN, "a"));
    const connected = aConnect.body as { id?: number; projectId?: number };
    check("a. a non-creating admin connects a repository", aConnect.status === 201 && connected.projectId === PN.project.id, `${aConnect.status} ${aConnect.text.slice(0, 120)}`);
    if (connected.id != null) {
      const [row] = await db.select().from(repositoriesTable).where(eq(repositoriesTable.id, connected.id));
      check("a. the connection is stored under the project, not the admin who connected it", row.userId === U.creator, row.userId);
    }
    indexCalls.length = 0;
    const aRebuild = await call(U.adminA, "POST", `/repositories/${PE.repo!.id}/graph/rebuild`);
    check("a. a non-creating admin rebuilds the index", aRebuild.status === 202 && indexCalls.length === 1, `${aRebuild.status} ${indexCalls.join(",")}`);
    // Rebind the repository onto another project of the same workspace: the
    // repository was stored under the creator's id, not the admin's.
    const PR = await seedProject("pr", U.creator, teamA.id, false);
    const aRebind = await call(U.adminA, "PATCH", `/projects/${PR.project.id}`, { repositoryId: PE.repo!.id });
    const [rebound] = await db.select().from(repositoriesTable).where(eq(repositoriesTable.id, PE.repo!.id));
    check("a. a non-creating admin moves a repository between the workspace's projects", aRebind.status === 200 && rebound.projectId === PR.project.id, `${aRebind.status} ${aRebind.text.slice(0, 120)}`);
    const bRebind = await call(U.adminB, "PATCH", `/projects/${PB.project.id}`, { repositoryId: PE.repo!.id });
    check("a. an admin of B cannot pull A's repository into B", bRebind.status === 400 && (await db.select().from(repositoriesTable).where(eq(repositoriesTable.id, PE.repo!.id)))[0].projectId === PR.project.id, `${bRebind.status}`);
    const dup = await call(U.adminA, "POST", "/projects", { name: `${P}dup`, plmProvider: "jira", plmProjectKey: "PA" });
    check("a. a second project on the same tracker project in one workspace is refused", dup.status === 409 && dup.body.existingProjectId === PA.project.id, `${dup.status}`);

    // ---- d. delete ----------------------------------------------------------------------------------
    const docs = await seedDocs(PD, 2);
    const dRun = await seedRun(PD, 0, U.creator);
    await seedRun(PD, 1, U.creator, { status: "scheduled", trigger: "scheduled", scheduledAt: new Date(Date.now() + 3_600_000), finishedAt: null });
    await db.insert(auditLogTable).values({ teamId: teamA.id, userId: U.creator, action: "project.created", entityType: "project", entityId: PD.project.id, metadata: {} });
    const [aegis] = await db
      .insert(aegisOverridesTable)
      .values({ runId: dRun.run.id, projectId: PD.project.id, teamId: teamA.id, overriddenBy: U.adminA, triggeredBy: U.creator, sameActor: false, reason: "accepted risk", gateReason: "blocked" })
      .returning();
    const [seqOv] = await db
      .insert(sequenceOverridesTable)
      .values({
        userId: U.adminA,
        teamId: teamA.id,
        userRole: "admin",
        workItemId: PD.items[0].id,
        workItemKey: PD.items[0].externalId!,
        workItemTitle: PD.items[0].title,
        projectId: PD.project.id,
        runId: dRun.run.id,
        verdictAtDecision: "warning",
        impactShown: { summary: "x" } as never,
        impactSource: "deterministic",
        reasonCategory: "dependency_merged",
        reasonText: "The prerequisite merged this morning.",
        acknowledgedImpact: true,
        policySnapshot: {},
        ipAddress: "203.0.113.7",
        userAgent: "agent",
        recordHash: `av-${PD.project.id}`,
      })
      .returning();

    const wrong = await call(U.adminA, "DELETE", `/projects/${PD.project.id}`, { confirmName: "pd" });
    check("d. a name that does not match deletes nothing", wrong.status === 400 && code(wrong.body) === "project_name_mismatch" && (await projectRow(PD.project.id)) != null, `${wrong.status}`);
    const missing = await call(U.adminA, "DELETE", `/projects/${PD.project.id}`);
    check("d. no name at all deletes nothing", missing.status === 400 && (await projectRow(PD.project.id)) != null, `${missing.status}`);

    removeCalls.length = 0;
    const del = await call(U.adminA, "DELETE", `/projects/${PD.project.id}`, { confirmName: PD.project.name });
    check("d. a non-creating admin deletes the project", del.status === 204 && (await projectRow(PD.project.id)) == null, `${del.status} ${del.text.slice(0, 120)}`);
    check("d. both document files were removed from storage", docs.every((d) => removeCalls.includes(d.storagePath) && !bucket.has(d.storagePath)), removeCalls.join(","));
    const docRows = await db.select().from(knowledgeSourcesTable).where(inArray(knowledgeSourcesTable.id, docs.map((d) => d.id)));
    const chunkRows = await db.select().from(knowledgeChunksTable).where(inArray(knowledgeChunksTable.sourceId, docs.map((d) => d.id)));
    check("d. both document records and their passages are gone", docRows.length === 0 && chunkRows.length === 0, `${docRows.length} ${chunkRows.length}`);
    check("d. the repository connection is gone", (await db.select().from(repositoriesTable).where(eq(repositoriesTable.id, PD.repo!.id))).length === 0);
    check("d. its runs and work items are gone", (await db.select().from(runsTable).where(eq(runsTable.projectId, PD.project.id))).length === 0 && (await db.select().from(tasksTable).where(eq(tasksTable.projectId, PD.project.id))).length === 0);
    const auditKept = await db.select().from(auditLogTable).where(and(eq(auditLogTable.action, "project.created"), eq(auditLogTable.entityId, PD.project.id)));
    check("d. the project's audit rows are kept", auditKept.length === 1);
    const [aegisKept] = await db.select().from(aegisOverridesTable).where(eq(aegisOverridesTable.id, aegis.id));
    check("d. the security override is kept", aegisKept != null && aegisKept.reason === "accepted risk" && aegisKept.runId == null, JSON.stringify(aegisKept?.runId));
    const [seqKept] = await db.select().from(sequenceOverridesTable).where(eq(sequenceOverridesTable.id, seqOv.id));
    check("d. the run-order decision is kept, detached", seqKept != null && seqKept.projectId == null && seqKept.reasonText === "The prerequisite merged this morning.");
    await settle();
    const [delAudit] = await db.select().from(auditLogTable).where(and(eq(auditLogTable.action, "project.deleted"), eq(auditLogTable.entityId, PD.project.id)));
    check("d. the delete is audited under the admin who did it", delAudit?.userId === U.adminA && delAudit.teamId === teamA.id, delAudit?.userId ?? "none");

    await seedRun(PF, 0, U.member, { status: "running", startedAt: new Date(), finishedAt: null });
    const inFlight = await call(U.adminA, "DELETE", `/projects/${PF.project.id}`, { confirmName: PF.project.name });
    check("d. a project with a run in flight is not deleted", inFlight.status === 409 && code(inFlight.body) === "project_run_in_flight" && (await projectRow(PF.project.id)) != null, `${inFlight.status}`);
    check("d. the refusal is a sentence, not raw text", typeof inFlight.body.error === "string" && !/select|insert|delete from/i.test(inFlight.text));
    await seedRun(PF, 1, U.member, { status: "queued", finishedAt: null });
    await db.update(runsTable).set({ status: "succeeded" }).where(and(eq(runsTable.projectId, PF.project.id), eq(runsTable.status, "running")));
    const queued = await call(U.adminA, "DELETE", `/projects/${PF.project.id}`, { confirmName: PF.project.name });
    check("d. a queued run counts as in flight", queued.status === 409 && (await projectRow(PF.project.id)) != null, `${queued.status}`);

    // ---- e. storage fails part way ------------------------------------------------------------------
    const sDocs = await seedDocs(PS, 3);
    failRemove.add(sDocs[1].storagePath);
    const half = await call(U.adminA, "DELETE", `/projects/${PS.project.id}`, { confirmName: PS.project.name });
    check("e. a storage failure stops the delete and says so", half.status === 502 && code(half.body) === "project_documents_not_removed", `${half.status} ${code(half.body)}`);
    check("e. the project is intact", (await projectRow(PS.project.id)) != null && (await db.select().from(tasksTable).where(eq(tasksTable.projectId, PS.project.id))).length === 4);
    const left = await db.select().from(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.projectId, PS.project.id));
    check(
      "e. the document removed before the failure is gone, file and record; the rest keep both",
      !bucket.has(sDocs[0].storagePath) && !left.some((d) => d.id === sDocs[0].id) && left.length === 2 && bucket.has(sDocs[1].storagePath) && bucket.has(sDocs[2].storagePath),
      `${left.length}`,
    );
    check("e. the refusal carries no storage path", !half.text.includes(P), half.text.slice(0, 120));
    failRemove.clear();
    const retry = await call(U.adminA, "DELETE", `/projects/${PS.project.id}`, { confirmName: PS.project.name });
    check("e. running the delete again finishes it", retry.status === 204 && (await projectRow(PS.project.id)) == null && sDocs.every((d) => !bucket.has(d.storagePath)), `${retry.status}`);
    // Storage not configured while the project has documents: refused before anything is removed.
    const PU = await seedProject("pu", U.creator, teamA.id);
    const uDocs = await seedDocs(PU, 1);
    removeCalls.length = 0;
    const unconfigured = await deleteProject(PU.project.id, { storageConfigured: () => false, removeFile: async () => {} });
    check(
      "e. with storage not set up, a project with documents is not deleted",
      !unconfigured.ok && unconfigured.code === "project_documents_storage" && (await projectRow(PU.project.id)) != null && bucket.has(uDocs[0].storagePath),
    );

    // ---- f. the last admin ----------------------------------------------------------------------------
    const lastRemove = await call(U.adminC, "DELETE", `/teams/${teamC.id}/members/${U.adminC}`);
    check("f. the last admin cannot remove themselves", lastRemove.status === 409 && code(lastRemove.body) === "last_admin", `${lastRemove.status}`);
    const lastDemote = await call(U.adminC, "PATCH", `/teams/${teamC.id}/members/${U.adminC}`, { role: "member" });
    check("f. the last admin cannot be made a member", lastDemote.status === 409 && code(lastDemote.body) === "last_admin", `${lastDemote.status}`);
    const cMember = await call(U.memberC, "DELETE", `/teams/${teamC.id}/members/${U.adminC}`);
    check("f. a member cannot remove an admin", cMember.status === 403 && code(cMember.body) === "admin_only", `${cMember.status}`);
    const cMemberRole = await call(U.memberC, "PATCH", `/teams/${teamC.id}/members/${U.memberC}`, { role: "admin" });
    check("f. a member cannot make themselves an admin", cMemberRole.status === 403, `${cMemberRole.status}`);
    const cRoles = await db.select().from(teamMembersTable).where(eq(teamMembersTable.teamId, teamC.id));
    check("f. workspace C still has its admin", cRoles.some((m) => m.userId === U.adminC && m.role === "admin") && cRoles.length === 2);
    // Two admins demote each other at the same moment: exactly one wins.
    const [d1, d2] = await Promise.all([
      call(U.adminD1, "PATCH", `/teams/${teamD.id}/members/${U.adminD2}`, { role: "member" }),
      call(U.adminD2, "PATCH", `/teams/${teamD.id}/members/${U.adminD1}`, { role: "member" }),
    ]);
    const dAdmins = (await db.select().from(teamMembersTable).where(eq(teamMembersTable.teamId, teamD.id))).filter((m) => m.role === "admin");
    check("f. two admins demoting each other at once leave one admin", dAdmins.length === 1, `${d1.status} ${d2.status} admins=${dAdmins.length}`);
    check("f. the losing request is refused as the last admin, or as no longer an admin", [d1.status, d2.status].sort().join(",") === "200,403" || [d1.status, d2.status].sort().join(",") === "200,409", `${d1.status} ${d2.status}`);

    // ---- h. the member list ---------------------------------------------------------------------------
    const listAdmin = await call(U.adminC, "GET", `/teams/${teamC.id}/members`);
    // Not a list when a regression has already emptied the workspace: fail the checks, do not crash.
    const rowsAdmin = (Array.isArray(listAdmin.body) ? listAdmin.body : []) as unknown as { userId: string; displayName: string; lastAdmin: boolean; isYou: boolean; capabilities: { changeRole: boolean; remove: boolean } }[];
    const adminRow = rowsAdmin.find((r) => r.userId === U.adminC);
    const memberRow = rowsAdmin.find((r) => r.userId === U.memberC);
    check("h. people are named", adminRow?.displayName === "Cal Admin" && memberRow?.displayName === "Cora Member", JSON.stringify(rowsAdmin.map((r) => r.displayName)));
    check("h. no name is an id", rowsAdmin.length === 2 && rowsAdmin.every((r) => !r.displayName.startsWith("user_")));
    check("h. the last admin is marked and offers no change", adminRow?.lastAdmin === true && adminRow.capabilities.remove === false && adminRow.capabilities.changeRole === false);
    check("h. an admin may change and remove a member", memberRow?.capabilities.remove === true && memberRow.capabilities.changeRole === true);
    const listMember = await call(U.memberC, "GET", `/teams/${teamC.id}/members`);
    const rowsMember = (Array.isArray(listMember.body) ? listMember.body : []) as unknown as { capabilities: { changeRole: boolean; remove: boolean } }[];
    check("h. a member is offered nothing", rowsMember.length === 2 && rowsMember.every((r) => !r.capabilities.changeRole && !r.capabilities.remove));
    check("h. no address in the list", !/@av\.test/.test(listAdmin.text + listMember.text));

    // ---- g. the creator is removed --------------------------------------------------------------------
    const gDone = await seedRun(PA, 0, U.creator);
    const gScheduled = await seedRun(PA, 1, U.creator, { status: "queued", trigger: "scheduled", scheduledAt: new Date(Date.now() - 60_000), finishedAt: null });
    const gClaimRun = await seedRun(PA, 2, U.member);
    await db.insert(runActionClaimsTable).values({ runId: gClaimRun.run.id, action: "review", userId: U.creator, claimedAt: new Date(Date.now() - 3_600_000) });
    await db.insert(teamInvitesTable).values([
      { teamId: teamA.id, invitedBy: U.creator, email: "someone@av.test", role: "member", token: `${P}t1`, expiresAt: new Date(Date.now() + 86_400_000) },
      { teamId: teamA.id, invitedBy: U.adminA, email: "creator@av.test", role: "admin", token: `${P}t2`, expiresAt: new Date(Date.now() + 86_400_000) },
      { teamId: teamA.id, invitedBy: U.adminA, email: "keep@av.test", role: "member", token: `${P}t3`, expiresAt: new Date(Date.now() + 86_400_000) },
    ]);
    const memberPage = await call(U.member, "GET", `/projects/${PA.project.id}`);
    check("g. (before) the member opens the board", memberPage.status === 200);

    const remove = await call(U.adminA, "DELETE", `/teams/${teamA.id}/members/${U.creator}`);
    check("g. an admin removes the creator", remove.status === 204, `${remove.status} ${remove.text.slice(0, 120)}`);
    const [ownerNow] = await db.select().from(teamsTable).where(eq(teamsTable.id, teamA.id));
    check("g. the workspace's owner passes to the admin who removed them", ownerNow.ownerUserId === U.adminA, ownerNow.ownerUserId);
    const invites = await db.select().from(teamInvitesTable).where(eq(teamInvitesTable.teamId, teamA.id));
    check(
      "g. their invitations are released, sent by them or addressed to them; others' stay",
      invites.length === 1 && invites[0].email === "keep@av.test",
      invites.map((i) => i.email).join(","),
    );
    const claims = await db.select().from(runActionClaimsTable).where(eq(runActionClaimsTable.userId, U.creator));
    check("g. their stale claim is released", claims.length === 0);

    // The removed person: not found, everywhere.
    for (const [label, method, path, body] of [
      ["the project", "GET", `/projects/${PA.project.id}`, undefined],
      ["the board's items", "GET", `/projects/${PA.project.id}/work-items`, undefined],
      ["their own run", "GET", `/runs/${gDone.run.id}`, undefined],
      ["the run's timeline", "GET", `/runs/${gDone.run.id}/events`, undefined],
      ["the repository", "GET", `/repositories/${PA.repo!.id}`, undefined],
      ["a new run", "POST", `/work-items/${PA.items[3].id}/runs`, {}],
      ["a sync", "POST", `/projects/${PA.project.id}/sync`, undefined],
      ["an edit", "PATCH", `/projects/${PA.project.id}`, { name: `${P}pa-by-leaver` }],
      ["a delete", "DELETE", `/projects/${PA.project.id}`, { confirmName: PA.project.name }],
      ["the member list", "GET", `/teams/${teamA.id}/members`, undefined],
      ["removing someone", "DELETE", `/teams/${teamA.id}/members/${U.member}`, undefined],
    ] as const) {
      const r = await call(U.creator, method, path, body);
      check(`g. the removed person gets not found on ${label}`, r.status === 404, `${r.status}`);
    }
    const projects = await call(U.creator, "GET", "/projects");
    check("g. the removed person's project list has none of A's projects", Array.isArray(projects.body) && !(projects.body as unknown as { id: number }[]).some((p) => p.id === PA.project.id));

    // Everyone else carries on.
    const board = await call(U.member, "GET", `/projects/${PA.project.id}`);
    const items = await call(U.member, "GET", `/projects/${PA.project.id}/work-items`);
    check("g. a member still opens the board", board.status === 200 && items.status === 200 && Array.isArray(items.body), `${board.status} ${items.status}`);
    const oldRun = await call(U.member, "GET", `/runs/${gDone.run.id}`);
    check("g. the creator's run still opens", oldRun.status === 200);
    const runStart = await call(U.member, "POST", `/work-items/${PA.items[3].id}/runs`, {});
    check("g. a member still starts a run", runStart.status === 202, `${runStart.status} ${runStart.text.slice(0, 160)}`);
    const commit = await call(U.member, "POST", `/runs/${gDone.run.id}/commit`, { suggestionId: gDone.sug.id });
    check("g. a member still commits the creator's run", commit.status === 200 && commits > 0, `${commit.status} ${commit.text.slice(0, 160)}`);
    const sync = await call(U.member, "POST", `/projects/${PA.project.id}/sync`);
    check("g. a member still syncs", sync.status === 200, `${sync.status} ${sync.text.slice(0, 160)}`);
    const adminEdit = await call(U.adminA, "PATCH", `/projects/${PA.project.id}`, { name: `${P}pa-after` });
    check("g. an admin still edits the creator's project", adminEdit.status === 200, `${adminEdit.status}`);

    // Their scheduled run is held, and they are not emailed.
    mailedTo.length = 0;
    const hold = await holdBeforeDispatch(gScheduled.run.id, new Set());
    await settle();
    const [heldRow] = await db.select().from(runsTable).where(eq(runsTable.id, gScheduled.run.id));
    check("g. their scheduled run is held, not started", hold.held && heldRow.status === "held" && heldRow.startedAt == null, heldRow.status);
    check("g. the workspace's admins are told, the removed person is not", mailedTo.includes("adminA") && !mailedTo.includes("creator"), mailedTo.join(","));

    await settle();
    const [removedAudit] = await db.select().from(auditLogTable).where(and(eq(auditLogTable.action, "member.removed"), eq(auditLogTable.teamId, teamA.id)));
    check("g. the removal is audited under the admin, with the person's name", removedAudit?.userId === U.adminA && (removedAudit.metadata as { removedName?: string }).removedName === "Cy Creator");
  } finally {
    server.close();
    await cleanup();
  }
  console.log(failures === 0 ? "\nall admin-verify checks passed" : `\n${failures} admin-verify check(s) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
