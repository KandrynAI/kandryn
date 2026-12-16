/**
 * Data-layer checks for TEAM ACCESS 8 (the finish), against real Postgres,
 * through the real routers.
 *
 *   a. moving a personal project into a workspace: only its creator, as an
 *      admin there; afterwards members open it and it uses the workspace's
 *      connections; refused, with nothing changed, when a connection is missing
 *   b. a personal project that carries a workspace id is judged as personal:
 *      the workspace's admin gets "not found", the scan and the override too
 *   c. the audit log: an admin does not see entries about another person's
 *      personal project, that person does (at /audit/mine); the export follows the screen;
 *      the chain check still covers the whole chain
 *   d. a person in two workspaces switches: lists, counts and reports follow,
 *      nothing from the other workspace appears; a workspace they are not in
 *      is "not found"; the choice is stored
 *   e. the old single-task flow: writes and the commit are refused, the data
 *      is still readable by its owner and nobody else
 *   f. the clean-up of left-behind documents: a dry run changes nothing, a
 *      real run removes only orphans, file then record, a second run does
 *      nothing, a storage failure keeps the record for the next run
 *   g. a project being deleted: no run can start or be picked up; a delete
 *      already in progress is refused; a failed delete clears the mark and
 *      leaves the project usable
 *   h. responses name people, never identify them
 *
 * Needs DATABASE_URL (0033, 0038, 0065 to 0068 applied) and a throwaway
 * CONFIG_ENCRYPTION_KEY (see ../sequence-verify/README.md). Creates and
 * deletes only its own rows, all prefixed `t8-verify-`.
 *
 *   CLERK_SECRET_KEY=sk_test_x CONFIG_ENCRYPTION_KEY=<32 bytes hex> \
 *     DATABASE_URL=postgres://... pnpm exec tsx scripts/ta8-verify/ta8.ts
 *
 * Nothing leaves the machine: Clerk, GitHub, Jira and document storage are
 * answered by a fake inside the fetch interceptor.
 */
import type { AddressInfo } from "node:net";
import { and, eq, inArray, sql } from "drizzle-orm";
import express from "express";
import pino from "pino";
import {
  auditLogTable,
  changePlanFilesTable,
  changePlansTable,
  db,
  knowledgeChunksTable,
  knowledgeSourcesTable,
  projectsTable,
  repositoriesTable,
  runsTable,
  tasksTable,
  teamIntegrationsTable,
  teamMembersTable,
  teamsTable,
} from "@workspace/db";

process.env.SUPABASE_URL = "https://sb.t8.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "t8-service-role-marker";

const P = "t8-verify-";
const U = {
  creator: "user_t8creator", // admin of A, creates the personal projects
  adminA: "user_t8adminA",
  member: "user_t8member",
  adminB: "user_t8adminB",
  two: "user_t8two", // a member of A and of B
  adminC: "user_t8adminC",
};
type Who = keyof typeof U;
const NAMES: Record<Who, [string, string]> = {
  creator: ["Cy", "Creator"],
  adminA: ["Ada", "Admin"],
  member: ["Mo", "Member"],
  adminB: ["Bea", "Admin"],
  two: ["Tu", "Both"],
  adminC: ["Cal", "Admin"],
};
const whoIs = (id: string) => (Object.keys(U) as Who[]).find((k) => U[k] === id);
const ALL_IDS = Object.values(U);

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const local = (host: string) => host === "127.0.0.1" || host === "localhost" || host === "::1";
const failRemove = new Set<string>();
const removed: string[] = [];
/** Objects the fake bucket holds, by path inside the bucket. */
const bucketObjects = new Map<string, Buffer>();
const BUCKET_PREFIX = "/storage/v1/object/project-knowledge/";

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
      object: "user", id, first_name: NAMES[who][0], last_name: NAMES[who][1], username: null,
      primary_email_address_id: "e1",
      email_addresses: [{ id: "e1", object: "email_address", email_address: `${who}@t8.test`, verification: { status: "verified" }, linked_to: [] }],
      phone_numbers: [], web3_wallets: [], external_accounts: [], created_at: 0, updated_at: 0,
    });
  }
  if (url.hostname === "sb.t8.test") {
    if (method === "DELETE" && url.pathname.startsWith("/storage/v1/object/")) {
      const prefixes = (JSON.parse(body) as { prefixes: string[] }).prefixes;
      if (prefixes.some((p) => failRemove.has(p))) return json({ statusCode: "500", error: "internal", message: "storage unavailable" }, 500);
      removed.push(...prefixes);
      for (const p of prefixes) bucketObjects.delete(p);
      return json(prefixes.map((name) => ({ name })));
    }
    if (method === "POST" && url.pathname.startsWith("/storage/v1/object/upload/sign/project-knowledge/")) {
      return json({ url: `${url.pathname.slice("/storage/v1".length)}?token=t8-upload` });
    }
    if (method === "GET" && url.pathname.startsWith(BUCKET_PREFIX)) {
      const bytes = bucketObjects.get(decodeURIComponent(url.pathname.slice(BUCKET_PREFIX.length)));
      if (!bytes) return json({ statusCode: "404", error: "not_found", message: "Object not found" }, 400);
      return new Response(new Uint8Array(bytes), { status: 200, headers: { "Content-Type": "text/markdown" } });
    }
    return json({ statusCode: "404", error: "not_found", message: "not faked" }, 404);
  }
  if (url.hostname === "api.github.com") return json({ message: "not faked" }, 404);
  if (url.hostname.endsWith(".jira.test")) return json({ errorMessages: ["not faked"] }, 404);
  throw new Error(`outbound call blocked by ta8-verify: ${url.hostname}`);
}) as typeof fetch;

async function cleanup() {
  const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(sql`${projectsTable.name} LIKE ${P + "%"}`);
  const pids = projects.map((p) => p.id);
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(sql`${teamsTable.name} LIKE ${P + "%"}`);
  const tids = teams.map((t) => t.id);
  await db.delete(auditLogTable).where(inArray(auditLogTable.userId, ALL_IDS));
  if (tids.length) await db.delete(auditLogTable).where(inArray(auditLogTable.teamId, tids));
  await db.delete(knowledgeSourcesTable).where(sql`${knowledgeSourcesTable.storagePath} LIKE ${P + "%"}`);
  // Documents in the pre-TA-8 path shape (section j) start with the user id, not the prefix.
  await db.delete(knowledgeSourcesTable).where(inArray(knowledgeSourcesTable.userId, ALL_IDS));
  if (pids.length) {
    await db.delete(runsTable).where(inArray(runsTable.projectId, pids));
    await db.delete(tasksTable).where(inArray(tasksTable.projectId, pids));
    await db.delete(repositoriesTable).where(inArray(repositoriesTable.projectId, pids));
    await db.delete(projectsTable).where(inArray(projectsTable.id, pids));
  }
  await db.delete(tasksTable).where(sql`${tasksTable.title} LIKE ${P + "%"}`);
  if (tids.length) await db.delete(teamsTable).where(inArray(teamsTable.id, tids));
}

const STACK = { frontend: "react", backend: "nodejs", database: "postgresql", language: "typescript", testFramework: "jest", packageManager: "npm" } as const;

async function seedProject(name: string, owner: string, teamId: number | null, shared: boolean) {
  const key = name.toUpperCase();
  const [project] = await db
    .insert(projectsTable)
    .values({ userId: owner, name: `${P}${name}`, plmProvider: "jira", plmProjectKey: key, teamId, visibility: shared ? "team" : "personal" })
    .returning();
  const [repo] = await db
    .insert(repositoriesTable)
    .values({ userId: owner, name: `${P}${name}-repo`, provider: "github", url: `https://github.com/example/${P}${name}`, defaultBranch: "main", projectId: project.id, stackProfile: STACK })
    .returning();
  const items = await db
    .insert(tasksTable)
    .values([1, 2].map((n) => ({ userId: owner, projectId: project.id, repositoryId: repo.id, externalId: `${key}-${n}`, source: "manual", type: "task", itemType: "task" as const, title: `${P}${name} item ${n}`, status: "open", priority: "medium" })))
    .returning();
  return { project, repo, items };
}

async function seedDoc(projectId: number | null, owner: string, n: string) {
  const storagePath = `${P}${owner}/${projectId ?? "gone"}/${n}.md`;
  const [s] = await db
    .insert(knowledgeSourcesTable)
    .values({ userId: owner, projectId, docType: "architecture", title: `Doc ${n}`, fileName: `${n}.md`, mimeType: "text/markdown", sizeBytes: 10, storagePath, status: "ready", chunkCount: 1 })
    .returning();
  await db.insert(knowledgeChunksTable).values({ sourceId: s.id, userId: owner, projectId, seq: 0, text: `passage ${n}` });
  return s;
}

async function main() {
  const { encryptSecret } = await import("../../src/services/configCrypto.js");
  const { getTeamForUser } = await import("../../src/services/teamService.js");
  const { credentialScope } = await import("../../src/services/projectCredentialsCore.js");
  const { resolveProjectCredential } = await import("../../src/services/projectCredentials.js");
  const { countOrphanedDocuments, removeOrphanedDocuments } = await import("../../src/services/knowledgeOrphans.js");
  const { removeObjectStrict, buildStoragePath } = await import("../../src/services/knowledgeStorage.js");
  const { NOT_BEING_DELETED_SQL } = await import("../../src/services/projectDelete.js");
  const { clearOverlapSnapshots } = await import("../../src/services/overlapService.js");
  const routers = await Promise.all(
    ["projects", "repositories", "teams", "runs", "workItems", "audit", "tasks", "taskActions", "stats", "reports", "baseline", "knowledge"].map(
      async (n) => (await import(`../../src/routes/${n}.js`)).default as express.Router,
    ),
  );
  await cleanup();

  const earlier = new Date(Date.now() - 86_400_000);
  const later = new Date(Date.now() - 3_600_000);
  const [teamA] = await db.insert(teamsTable).values({ name: `${P}A`, ownerUserId: U.creator }).returning();
  const [teamB] = await db.insert(teamsTable).values({ name: `${P}B`, ownerUserId: U.adminB }).returning();
  // C has model keys and repository access but no tracker.
  const [teamC] = await db.insert(teamsTable).values({ name: `${P}C`, ownerUserId: U.adminC }).returning();
  await db.insert(teamMembersTable).values([
    { teamId: teamA.id, userId: U.creator, role: "admin", joinedAt: earlier },
    { teamId: teamA.id, userId: U.adminA, role: "admin", joinedAt: earlier },
    { teamId: teamA.id, userId: U.member, role: "member", joinedAt: earlier },
    { teamId: teamA.id, userId: U.two, role: "member", joinedAt: earlier },
    { teamId: teamB.id, userId: U.adminB, role: "admin", joinedAt: earlier },
    { teamId: teamB.id, userId: U.two, role: "member", joinedAt: later }, // joined last: active
    { teamId: teamC.id, userId: U.adminC, role: "admin", joinedAt: earlier },
    { teamId: teamC.id, userId: U.creator, role: "admin", joinedAt: earlier },
  ]);
  const conn = (teamId: number, keys: Record<string, string>) =>
    db.insert(teamIntegrationsTable).values(Object.entries(keys).map(([key, value]) => ({ teamId, key, value: encryptSecret(value), setBy: U.creator })));
  const full = { GITHUB_TOKEN: "t8-github", ANTHROPIC_API_KEY: "t8-anthropic", OPENAI_API_KEY: "t8-openai", JIRA_DOMAIN: "t8.jira.test", JIRA_EMAIL: "t8-jira-email", JIRA_API_TOKEN: "t8-jira" };
  await conn(teamA.id, full);
  await conn(teamB.id, full);
  await conn(teamC.id, { GITHUB_TOKEN: "t8-github", ANTHROPIC_API_KEY: "t8-anthropic", OPENAI_API_KEY: "t8-openai" });

  const SA = await seedProject("sa", U.creator, teamA.id, true); // shared in A
  const SB = await seedProject("sb", U.adminB, teamB.id, true); // shared in B
  const PP = await seedProject("pp", U.creator, teamA.id, false); // personal, carries A's id
  const PZ = await seedProject("pz", U.member, teamA.id, false); // the member's personal project
  const PX = await seedProject("px", U.creator, null, false); // personal, to try moving into C
  const SD = await seedProject("sd", U.creator, teamA.id, true); // being deleted
  const SF = await seedProject("sf", U.creator, teamA.id, true); // a delete that fails part way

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
  for (const r of routers) app.use(r);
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
      /* not json */
    }
    return { status: res.status, body: parsed as Record<string, unknown>, text };
  };
  const code = (b: Record<string, unknown>) => (b.failure as { code?: string } | undefined)?.code;
  const settle = () => new Promise((r) => setTimeout(r, 150));

  try {
    // ---- b. a personal project carrying a workspace id is personal everywhere -------------------
    const bRead = await call(U.adminA, "GET", `/projects/${PP.project.id}`);
    check("b. an admin of the workspace id it carries cannot open a personal project", bRead.status === 404, `${bRead.status}`);
    const bScan = await call(U.adminA, "GET", `/repositories/${PP.repo.id}/baseline`);
    check("b. nor read its scans", bScan.status === 404, `${bScan.status}`);
    const bScanStart = await call(U.adminA, "POST", `/repositories/${PP.repo.id}/baseline`, { acknowledgedFileCount: 0 });
    check("b. nor start a scan on it", bScanStart.status === 404, `${bScanStart.status}`);
    const bCreator = await call(U.creator, "GET", `/projects/${PP.project.id}`);
    check("b. its creator opens it, labelled personal", bCreator.status === 200 && bCreator.body.personal === true, `${bCreator.status} ${bCreator.body.personal}`);
    check("b. the creator's user id is not in the project payload", !bCreator.text.includes(U.creator));
    const bList = await call(U.adminA, "GET", "/projects");
    check("b. the admin's project list leaves it out", bList.status === 200 && !bList.text.includes(`${P}pp`));
    check("b. nobody can create a personal project: the old backfill is closed", (await call(U.creator, "POST", "/projects/backfill")).status === 410);

    // ---- a. moving a personal project into a workspace -------------------------------------------
    const aMember = await call(U.member, "POST", `/projects/${PP.project.id}/move-to-workspace`, { teamId: teamA.id });
    check("a. a member who did not create it is told it does not exist", aMember.status === 404, `${aMember.status}`);
    const aAdmin = await call(U.adminA, "POST", `/projects/${PP.project.id}/move-to-workspace`, { teamId: teamA.id });
    check("a. an admin who did not create it is told it does not exist", aAdmin.status === 404, `${aAdmin.status}`);
    const aNotAdmin = await call(U.member, "POST", `/projects/${PZ.project.id}/move-to-workspace`, { teamId: teamA.id });
    check("a. its creator who is not an admin there is refused", aNotAdmin.status === 403 && code(aNotAdmin.body) === "admin_only", `${aNotAdmin.status} ${code(aNotAdmin.body)}`);
    const aOther = await call(U.creator, "POST", `/projects/${PP.project.id}/move-to-workspace`, { teamId: teamB.id });
    check("a. its creator cannot move it into a workspace they are not in, which is not found", aOther.status === 404, `${aOther.status}`);
    const aMissing = await call(U.creator, "POST", `/projects/${PX.project.id}/move-to-workspace`, { teamId: teamC.id });
    check(
      "a. refused, naming the missing connection, when the workspace has no tracker",
      aMissing.status === 409 && code(aMissing.body) === "project_move_missing_connection" && JSON.stringify(aMissing.body.missing) === JSON.stringify(["tracker"]),
      `${aMissing.status} ${code(aMissing.body)} ${JSON.stringify(aMissing.body.missing)}`,
    );
    const pxAfter = (await db.select().from(projectsTable).where(eq(projectsTable.id, PX.project.id)))[0];
    check("a. and nothing changed", pxAfter.visibility === "personal" && pxAfter.teamId == null);
    check("a. the refusal carries no secret and no raw error", !aMissing.text.includes("t8-") || !aMissing.text.match(/t8-(github|anthropic|openai|jira)/));

    const aMove = await call(U.creator, "POST", `/projects/${PP.project.id}/move-to-workspace`, { teamId: teamA.id });
    check("a. its creator, an admin of the workspace, moves it in", aMove.status === 200, `${aMove.status} ${aMove.text.slice(0, 120)}`);
    const moved = (await db.select().from(projectsTable).where(eq(projectsTable.id, PP.project.id)))[0];
    check("a. it is now shared with the workspace", moved.visibility === "team" && moved.teamId === teamA.id);
    const aMemberRead = await call(U.member, "GET", `/projects/${PP.project.id}`);
    check("a. members open it after the move", aMemberRead.status === 200 && aMemberRead.body.personal === false, `${aMemberRead.status}`);
    check("a. it now uses the workspace's connections", credentialScope(moved).type === "workspace");
    const model = await resolveProjectCredential(moved, { kind: "model" }, { userId: U.member });
    check("a. a run on it finds the workspace's model keys", !(model as { refusal?: unknown }).refusal);
    const again = await call(U.creator, "POST", `/projects/${PP.project.id}/move-to-workspace`, { teamId: teamA.id });
    check("a. a second move is refused as already shared", again.status === 409 && code(again.body) === "project_move_already_shared", `${again.status}`);
    await settle();
    const movedAudit = await db.select().from(auditLogTable).where(and(eq(auditLogTable.action, "project.moved_to_workspace"), eq(auditLogTable.entityId, PP.project.id)));
    check("a. the move is audited under the creator", movedAudit.length === 1 && movedAudit[0].userId === U.creator);

    // ---- c. the audit log --------------------------------------------------------------------------
    await db.insert(auditLogTable).values([
      { userId: U.member, teamId: teamA.id, action: "project.updated", entityType: "project", entityId: PZ.project.id, metadata: { marker: "pz-personal" } },
      { userId: U.adminA, teamId: teamA.id, action: "project.updated", entityType: "project", entityId: SA.project.id, metadata: { marker: "sa-shared" } },
    ]);
    const cAdmin = await call(U.adminA, "GET", "/audit?days=30");
    check("c. an admin sees the workspace's shared project entries", cAdmin.status === 200 && cAdmin.text.includes("sa-shared"), `${cAdmin.status}`);
    check("c. an admin does not see entries about another person's personal project", !cAdmin.text.includes("pz-personal"));
    const cOwner = await call(U.member, "GET", "/audit/mine?days=30");
    check("c. that person sees them", cOwner.status === 200 && cOwner.text.includes("pz-personal"), `${cOwner.status}`);
    check("c. a member does not see the workspace's entries", !cOwner.text.includes("sa-shared"));
    check("c. the workspace log stays its admins'", (await call(U.member, "GET", "/audit?days=30")).status === 403);
    const cAdminMine = await call(U.adminA, "GET", "/audit/mine?days=30");
    check("c. an admin's own list holds no other person's personal entries", cAdminMine.status === 200 && !cAdminMine.text.includes("pz-personal"));
    const cAdminCsv = await call(U.adminA, "GET", "/audit/export.csv?days=30");
    const cOwnerCsv = await call(U.member, "GET", "/audit/mine/export.csv?days=30");
    check("c. the export follows the screen for the admin", cAdminCsv.text.includes("sa-shared") && !cAdminCsv.text.includes("pz-personal"));
    check("c. and for the person", cOwnerCsv.text.includes("pz-personal") && !cOwnerCsv.text.includes("sa-shared"));
    check("c. no export or screen carries a user id or an address", ![cAdmin, cOwner, cAdminCsv, cOwnerCsv].some((r) => ALL_IDS.some((id) => r.text.includes(id)) || /@t8\.test/.test(r.text)));
    const cVerify = await call(U.adminA, "GET", "/audit/verify");
    check("c. the chain check still covers the whole chain and holds", cVerify.status === 200 && cVerify.body.ok === true && Number(cVerify.body.rowsChecked) >= 3, `${cVerify.status} ${cVerify.text.slice(0, 120)}`);
    check("c. the chain check stays an admin's", (await call(U.member, "GET", "/audit/verify")).status === 403);

    // ---- d. switching workspaces --------------------------------------------------------------------
    const dMe = await call(U.two, "GET", "/teams/me");
    const ws = dMe.body.workspaces as { id: number; active: boolean }[];
    check("d. a person in two workspaces is shown both, the last joined active", ws?.length === 2 && ws.find((w) => w.active)?.id === teamB.id, JSON.stringify(ws));
    check("d. no owner id in the workspace payload", !dMe.text.includes(U.creator) && !dMe.text.includes(U.adminB));
    const lists = async () => {
      const out: Record<string, string> = {};
      for (const p of ["/projects", "/runs", "/repositories", "/stats/dashboard", "/stats/recent-activity", "/reports/summary"]) out[p] = (await call(U.two, "GET", p)).text;
      return out;
    };
    const inB = await lists();
    check("d. in B, the lists show B's project", inB["/projects"].includes(`${P}sb`));
    check("d. and nothing of A's", !Object.values(inB).some((t) => t.includes(`${P}sa`) || t.includes(`${P}sd`)));
    const sw = await call(U.two, "POST", "/teams/switch", { teamId: teamA.id });
    check("d. switching to A is accepted", sw.status === 200, `${sw.status}`);
    const inA = await lists();
    check("d. in A, the lists show A's projects", inA["/projects"].includes(`${P}sa`) && inA["/stats/recent-activity"].includes(`${P}sa`));
    check("d. and nothing of B's", !Object.values(inA).some((t) => t.includes(`${P}sb`)), Object.entries(inA).filter(([, t]) => t.includes(`${P}sb`)).map(([k]) => k).join(","));
    const stored = (await db.select().from(teamMembersTable).where(and(eq(teamMembersTable.userId, U.two), eq(teamMembersTable.teamId, teamA.id))))[0];
    check("d. the choice is stored on the server, so it survives signing out", stored.selectedAt != null && (await getTeamForUser(U.two))?.team.id === teamA.id);
    const swC = await call(U.two, "POST", "/teams/switch", { teamId: teamC.id });
    check("d. a workspace they are not in is not found", swC.status === 404 && code(swC.body) === "workspace_not_member", `${swC.status}`);
    const one = await call(U.member, "GET", "/teams/me");
    check("d. someone in one workspace gets one, so no switcher", (one.body.workspaces as unknown[]).length === 1);

    // ---- e. the old single-task flow ------------------------------------------------------------------
    const [legacy] = await db
      .insert(tasksTable)
      .values({ userId: U.creator, projectId: null, title: `${P}legacy task`, source: "manual", type: "feature", status: "open", priority: "medium" })
      .returning();
    const eCommit = await call(U.creator, "POST", `/tasks/${legacy.id}/commit`, { code: "x", filePath: "a.ts", commitMessage: "m" });
    check("e. its commit is refused with the plain sentence", eCommit.status === 410 && code(eCommit.body) === "legacy_task_flow_retired", `${eCommit.status}`);
    check("e. creating and editing are refused too", (await call(U.creator, "POST", "/tasks", { title: "x" })).status === 410 && (await call(U.creator, "PATCH", `/tasks/${legacy.id}`, { title: "y" })).status === 410);
    check("e. its suggestions are refused", (await call(U.creator, "POST", `/tasks/${legacy.id}/suggestions`, {})).status === 410);
    const eRead = await call(U.creator, "GET", `/tasks/${legacy.id}`);
    check("e. its data is still readable by its owner", eRead.status === 200 && eRead.text.includes(`${P}legacy task`), `${eRead.status}`);
    check("e. and by nobody else", (await call(U.adminA, "GET", `/tasks/${legacy.id}`)).status === 404);
    check("e. a project's work item is not readable through it", (await call(U.creator, "GET", `/tasks/${SA.items[0].id}`)).status === 404);
    const eList = await call(U.creator, "GET", "/tasks");
    check("e. the old list holds only legacy tasks", eList.text.includes(`${P}legacy task`) && !eList.text.includes(`${P}sa item`));

    // ---- f. left-behind documents -----------------------------------------------------------------------
    const kept = await seedDoc(SA.project.id, U.creator, "kept");
    const o1 = await seedDoc(null, U.creator, "orphan1");
    const o2 = await seedDoc(null, U.member, "orphan2");
    const o3 = await seedDoc(null, U.member, "orphan3");
    failRemove.add(o3.storagePath);
    const before = await countOrphanedDocuments();
    const dry = await removeOrphanedDocuments({ dryRun: true, removeFile: removeObjectStrict });
    const afterDry = await countOrphanedDocuments();
    check("f. a dry run lists counts only and changes nothing", dry.found.documents === before.documents && afterDry.documents === before.documents && removed.length === 0 && before.documents >= 3);
    const real = await removeOrphanedDocuments({ dryRun: false, removeFile: removeObjectStrict });
    const left = await db.select({ id: knowledgeSourcesTable.id }).from(knowledgeSourcesTable).where(inArray(knowledgeSourcesTable.id, [kept.id, o1.id, o2.id, o3.id]));
    const leftIds = left.map((r) => r.id).sort();
    check("f. a real run removes the orphans, file then record", removed.includes(o1.storagePath) && removed.includes(o2.storagePath) && !leftIds.includes(o1.id) && !leftIds.includes(o2.id));
    check("f. never a document that still has a project", leftIds.includes(kept.id) && !removed.includes(kept.storagePath));
    check("f. a storage failure keeps that record for the next run", real.failed === 1 && leftIds.includes(o3.id), `${real.failed}`);
    const chunks = await db.select({ id: knowledgeChunksTable.id }).from(knowledgeChunksTable).where(inArray(knowledgeChunksTable.sourceId, [o1.id, o2.id]));
    check("f. the removed documents' passages went with them", chunks.length === 0);
    failRemove.clear();
    const retry = await removeOrphanedDocuments({ dryRun: false, removeFile: removeObjectStrict });
    check("f. the next run finishes the one that failed", retry.removed === 1 && retry.failed === 0, JSON.stringify(retry));
    const second = await removeOrphanedDocuments({ dryRun: false, removeFile: removeObjectStrict });
    check("f. a second run does nothing", second.found.documents === 0 && second.removed === 0, JSON.stringify(second));

    // ---- g. a project being deleted -----------------------------------------------------------------------
    await db.update(projectsTable).set({ deletingAt: new Date() }).where(eq(projectsTable.id, SD.project.id));
    const gRun = await call(U.member, "POST", `/work-items/${SD.items[0].id}/runs`, {});
    check("g. no run can start on a project being deleted", gRun.status === 409 && code(gRun.body) === "project_deleting", `${gRun.status} ${code(gRun.body)}`);
    const gSched = await call(U.member, "POST", `/work-items/${SD.items[1].id}/runs`, { scheduledAt: new Date(Date.now() + 3_600_000).toISOString() });
    check("g. nor be scheduled", gSched.status === 409 && code(gSched.body) === "project_deleting", `${gSched.status}`);
    const [due] = await db
      .insert(runsTable)
      .values({ userId: U.member, runByUserId: U.member, projectId: SD.project.id, workItemId: SD.items[1].id, repositoryId: SD.repo.id, status: "scheduled", trigger: "scheduled", scheduledAt: new Date(Date.now() - 60_000) })
      .returning();
    const claimable = await db.execute(sql`SELECT r.id FROM runs r JOIN projects p ON p.id = r.project_id
      WHERE r.status = 'scheduled' AND r.scheduled_at <= now() AND ${NOT_BEING_DELETED_SQL} AND r.id = ${due.id}`);
    check("g. the dispatcher does not pick up a due run on it", claimable.rows.length === 0);
    const gDel = await call(U.adminA, "DELETE", `/projects/${SD.project.id}`, { confirmName: SD.project.name });
    check("g. a second delete while one is in progress is refused", gDel.status === 409 && code(gDel.body) === "project_delete_in_progress", `${gDel.status} ${code(gDel.body)}`);
    await db.update(projectsTable).set({ deletingAt: new Date(Date.now() - 20 * 60_000) }).where(eq(projectsTable.id, SD.project.id));
    const gStale = await call(U.member, "POST", `/work-items/${SD.items[0].id}/runs`, {});
    check("g. a mark left by a delete that died expires after 15 minutes", gStale.status === 202, `${gStale.status}`);

    const doc = await seedDoc(SF.project.id, U.creator, "sfdoc");
    failRemove.add(doc.storagePath);
    const gFail = await call(U.adminA, "DELETE", `/projects/${SF.project.id}`, { confirmName: SF.project.name });
    check("g. a delete whose document cannot be removed fails and says so", gFail.status === 502 && code(gFail.body) === "project_documents_not_removed", `${gFail.status} ${code(gFail.body)}`);
    const sfAfter = (await db.select().from(projectsTable).where(eq(projectsTable.id, SF.project.id)))[0];
    check("g. the failure clears the mark and keeps the project", sfAfter != null && sfAfter.deletingAt == null);
    const gUsable = await call(U.member, "POST", `/work-items/${SF.items[0].id}/runs`, {});
    check("g. and the project is usable again", gUsable.status === 202, `${gUsable.status} ${gUsable.text.slice(0, 100)}`);
    failRemove.clear();

    // ---- h. names, never ids -------------------------------------------------------------------------------
    const hRuns = await call(U.member, "GET", `/runs?projectId=${SF.project.id}`);
    const firstRun = (hRuns.body as unknown as { startedByName?: string; approvedByUserId?: unknown }[])[0];
    check("h. the runs list names who started each run", firstRun?.startedByName === "Mo Member", JSON.stringify(firstRun?.startedByName));
    const hRun = await call(U.member, "GET", `/runs/${(hRuns.body as unknown as { id: number }[])[0]?.id}`);
    check("h. a run carries no approver id", !("approvedByUserId" in ((hRun.body.run as Record<string, unknown>) ?? hRun.body)));
    const hProjects = await call(U.member, "GET", "/projects");
    check("h. the project list carries no creator id", !hProjects.text.includes(U.creator) && !hProjects.text.includes(U.member));

    // ---- j. documents stored under the path used before TA-8 -----------------------------------------------
    // Until TA-8 an upload was stored at <creator user id>/<project id>/<random>/<name> (the same
    // buildStoragePath, given the creator's id); since TA-8 at project/<project id>/<random>/<name>.
    // Every reader takes the path from the row, so an old document must still work end to end.
    const SO = await seedProject("so", U.creator, teamA.id, true);
    const SP = await seedProject("sp", U.creator, teamA.id, true);
    const oldBody = (n: string) =>
      Buffer.from(`# ${n}\n\nThe billing service settles invoices nightly and retries a failed settlement twice.\n`);
    const seedOldDoc = async (projectId: number | null, pathProjectId: number, n: string) => {
      const storagePath = buildStoragePath(U.creator, pathProjectId, `${n}.md`);
      const bytes = oldBody(n);
      bucketObjects.set(storagePath, bytes);
      const [s] = await db
        .insert(knowledgeSourcesTable)
        .values({ userId: U.creator, projectId, docType: "architecture", title: `Old ${n}`, fileName: `${n}.md`, mimeType: "text/markdown", sizeBytes: bytes.length, storagePath, status: "ready", chunkCount: 1, contentHash: `t8-old-${n}` })
        .returning();
      await db.insert(knowledgeChunksTable).values({ sourceId: s.id, userId: U.creator, projectId, seq: 0, text: `old passage ${n}` });
      return s;
    };
    const jOld = await seedOldDoc(SO.project.id, SO.project.id, "old-arch");
    check("j. the seeded document uses the old path shape", jOld.storagePath.startsWith(`${U.creator}/${SO.project.id}/`) && !jOld.storagePath.startsWith("project/"), jOld.storagePath.split("/").slice(0, 2).join("/"));

    // Opened: listed, ready, for a member and an admin of the project's workspace.
    for (const who of ["member", "adminA"] as const) {
      const jList = await call(U[who], "GET", `/projects/${SO.project.id}/knowledge`);
      const row = ((jList.body.sources as { id: number; status: string }[] | undefined) ?? []).find((r) => r.id === jOld.id);
      check(`j. ${who === "member" ? "a member" : "an admin"} opens the list and sees the old document ready`, jList.status === 200 && row?.status === "ready", `${jList.status} ${row?.status}`);
    }
    const jRename = await call(U.adminA, "PATCH", `/projects/${SO.project.id}/knowledge/${jOld.id}`, { title: "Old arch renamed" });
    check("j. an admin can still change it", jRename.status === 200, `${jRename.status}`);

    // Re-indexed: replace it with a fresh upload (the Change dialog's replace).
    const jUp = await call(U.adminA, "POST", `/projects/${SO.project.id}/knowledge/uploads`, { fileName: "old-arch-v2.md", mimeType: "text/markdown", sizeBytes: 120, docType: "architecture", replaceSourceId: jOld.id });
    const newId = Number(jUp.body.sourceId);
    const [jNew] = await db.select().from(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, newId));
    check("j. the replacement is stored under the new path", jUp.status === 201 && jNew?.storagePath.startsWith(`project/${SO.project.id}/`) === true, `${jUp.status}`);
    if (jNew) bucketObjects.set(jNew.storagePath, Buffer.from("# Old arch v2\n\nSettlement now runs hourly and retries three times.\n"));
    const jDone = await call(U.adminA, "POST", `/projects/${SO.project.id}/knowledge/uploads/${newId}/complete`, { replaceSourceId: jOld.id });
    const [jNewAfter] = await db.select().from(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, newId));
    const jOldAfter = await db.select().from(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, jOld.id));
    const jNewChunks = await db.select().from(knowledgeChunksTable).where(eq(knowledgeChunksTable.sourceId, newId));
    check("j. re-indexing it works: the new copy is indexed", jDone.status === 200 && jNewAfter?.status === "ready" && jNewChunks.length > 0, `${jDone.status} ${jNewAfter?.status} ${jNewChunks.length}`);
    check("j. …and the old file is removed from its old path, with its record", removed.includes(jOld.storagePath) && !bucketObjects.has(jOld.storagePath) && jOldAfter.length === 0);

    // Project delete removes an old-path document, file then record.
    const jDel = await seedOldDoc(SP.project.id, SP.project.id, "old-del");
    const jDelRes = await call(U.adminA, "DELETE", `/projects/${SP.project.id}`, { confirmName: SP.project.name });
    const jDelLeft = await db.select().from(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, jDel.id));
    check("j. project delete removes an old-path document, file and record", jDelRes.status === 204 && removed.includes(jDel.storagePath) && jDelLeft.length === 0, `${jDelRes.status}`);

    // The clean-up script removes a left-behind old-path document (project deleted before TA-7).
    const jOrphan = await seedOldDoc(null, 999_999, "old-orphan");
    const jDry = await countOrphanedDocuments();
    check("j. the dry run counts it", jDry.documents >= 1);
    const jClean = await removeOrphanedDocuments({ dryRun: false, removeFile: removeObjectStrict });
    const jOrphanLeft = await db.select().from(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, jOrphan.id));
    check("j. the clean-up removes an orphaned old-path document, file and record", jClean.failed === 0 && removed.includes(jOrphan.storagePath) && jOrphanLeft.length === 0, `${jClean.removed}/${jClean.failed}`);
    const jKept = await db.select().from(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, newId));
    check("j. …and leaves a document that still has a project", jKept.length === 1);

    // ---- k. the board's overlap note stays inside the viewed project's workspace -------------------------------
    // KA and KA2 are shared in A, KB in B, all on the same repository. U.two is in both workspaces.
    const KA = await seedProject("ka", U.creator, teamA.id, true);
    const KA2 = await seedProject("ka2", U.creator, teamA.id, true);
    const KB = await seedProject("kb", U.adminB, teamB.id, true);
    await db.update(repositoriesTable).set({ url: KA.repo.url }).where(inArray(repositoriesTable.id, [KA2.repo.id, KB.repo.id]));
    const plannedRun = async (p: typeof KA, starter: string, path: string) => {
      const [run] = await db
        .insert(runsTable)
        .values({ userId: starter, runByUserId: starter, projectId: p.project.id, workItemId: p.items[0].id, repositoryId: p.repo.id, status: "queued", trigger: "manual" })
        .returning();
      const [plan] = await db.insert(changePlansTable).values({ runId: run.id, status: "ready" }).returning();
      await db.insert(changePlanFilesTable).values({ planId: plan.id, seq: 0, op: "edit", filePath: path, rationale: "x" });
      return run;
    };
    const kRunA = await plannedRun(KA, U.creator, "src/billing/settle.ts");
    const kRunA2 = await plannedRun(KA2, U.member, "src/billing/settle.ts");
    const kRunB = await plannedRun(KB, U.adminB, "src/billing/settle.ts");
    clearOverlapSnapshots();
    type BoardItem = { id: number; overlaps?: { runId: number }[]; moreOverlaps?: number };
    const boardRuns = async (p: typeof KA) => {
      const r = await call(U.two, "GET", `/projects/${p.project.id}/work-items`);
      const items = (Array.isArray(r.body) ? r.body : ((r.body.items as unknown[]) ?? [])) as BoardItem[];
      const it = items.find((i) => i.id === p.items[0].id);
      return { status: r.status, ids: (it?.overlaps ?? []).map((o) => o.runId), more: it?.moreOverlaps ?? 0, text: r.text };
    };
    const kA = await boardRuns(KA);
    check("k. on a board in workspace A, a run in another A project on the same repository is named", kA.status === 200 && kA.ids.includes(kRunA2.id), `${kA.status} ${JSON.stringify(kA.ids)}`);
    check("k. …and the run in workspace B is not, nor counted", !kA.ids.includes(kRunB.id) && kA.more === 0 && !kA.text.includes(KB.items[0].title), JSON.stringify(kA.ids));
    const kB = await boardRuns(KB);
    check("k. on the board in workspace B, no run from workspace A is named", kB.status === 200 && !kB.ids.includes(kRunA.id) && !kB.ids.includes(kRunA2.id) && kB.more === 0 && !kB.text.includes(KA.items[0].title), `${kB.status} ${JSON.stringify(kB.ids)}`);
    // A personal project has no workspace: its board follows the viewer's active workspace.
    const KP = await seedProject("kp", U.two, null, false);
    await db.update(repositoriesTable).set({ url: KA.repo.url }).where(eq(repositoriesTable.id, KP.repo.id));
    await plannedRun(KP, U.two, "src/billing/settle.ts");
    await call(U.two, "POST", "/teams/switch", { teamId: teamA.id });
    clearOverlapSnapshots();
    const kPA = await boardRuns(KP);
    check("k. a personal board, with A active, names A's runs and never B's", kPA.status === 200 && kPA.ids.includes(kRunA.id) && !kPA.ids.includes(kRunB.id), `${kPA.status} ${JSON.stringify(kPA.ids)}`);
    await call(U.two, "POST", "/teams/switch", { teamId: teamB.id });
    const kPB = await boardRuns(KP);
    check("k. …with B active, B's runs and never A's", kPB.ids.includes(kRunB.id) && !kPB.ids.includes(kRunA.id) && !kPB.ids.includes(kRunA2.id), JSON.stringify(kPB.ids));
  } finally {
    server.close();
    await cleanup();
  }
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
