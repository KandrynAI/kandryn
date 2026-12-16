/**
 * Data-layer checks for TEAM ACCESS 6 (reports), against real Postgres,
 * through the real routers.
 *
 *   a. a member's report figures for a shared project equal an admin's for
 *      the same project, and are not zeros
 *   b. the member sees nothing of another workspace: every report, every
 *      count, every export, including by passing its ids directly
 *   c. a member is refused on every admin-only report; an admin is accepted
 *   d. a project that is not shared is in its creator's reports and nobody
 *      else's, admins of its workspace included
 *   e. an export carries exactly the rows the screen lists
 *   f. no report response carries an email address or a user id
 *   g. a manual commit that was refused, retried at once, is never told the
 *      caller's own name is busy
 *
 * Needs DATABASE_URL (0033, 0038, 0066 and 0067 applied) and a throwaway
 * CONFIG_ENCRYPTION_KEY (see ../sequence-verify/README.md for the
 * throwaway-Postgres recipe). Creates and deletes only its own rows, all
 * prefixed `rv-verify-`.
 *
 *   CLERK_SECRET_KEY=sk_test_x CONFIG_ENCRYPTION_KEY=<32 bytes hex> \
 *     DATABASE_URL=postgres://... pnpm exec tsx scripts/reports-verify/reports.ts
 *
 * Nothing leaves the machine: Clerk and the repository host are answered by a
 * fake inside the fetch interceptor. Every stored "credential" is a marker.
 */
import type { AddressInfo } from "node:net";
import { eq, inArray, sql } from "drizzle-orm";
import express from "express";
import pino from "pino";
import {
  aegisOverridesTable,
  auditLogTable,
  db,
  projectsTable,
  repositoriesTable,
  runActionClaimsTable,
  runsTable,
  sequenceOverridesTable,
  suggestionFilesTable,
  suggestionsTable,
  tasksTable,
  teamIntegrationsTable,
  teamMembersTable,
  teamsTable,
} from "@workspace/db";
// Routers are imported inside main(), after the fake fetch is installed.

const P = "rv-verify-";
// Ids shaped like Clerk's, with a marker no report text could contain by accident.
const U = {
  adminA: "user_rvadminA",
  member: "user_rvmember",
  creator: "user_rvcreator",
  adminB: "user_rvadminB",
  dual: "user_rvdual",
};
type Who = keyof typeof U;
const NAMES: Record<Who, [string, string]> = {
  adminA: ["Ada", "Admin"],
  member: ["Mo", "Member"],
  creator: ["Cy", "Creator"],
  adminB: ["Bea", "Admin"],
  dual: ["Dee", "Dual"],
};
const whoIs = (id: string) => (Object.keys(U) as Who[]).find((k) => U[k] === id);
const ID_MARK = "user_rv";
const EMAIL_RE = /[^\s@<>"',]+@[^\s@<>"',]+\.[a-z]{2,}/i;

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

// --- the fake ---------------------------------------------------------------------

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const local = (host: string) => host === "127.0.0.1" || host === "localhost" || host === "::1";
const repoFiles = new Map<string, { content: string; sha: string }>();
const gitWrites: string[] = [];

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const req = input instanceof Request ? input : null;
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (local(url.hostname)) return realFetch(input, init);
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
      email_addresses: [{ id: "e1", object: "email_address", email_address: `${who}@rv.test`, verification: null, linked_to: [] }],
      phone_numbers: [],
      web3_wallets: [],
      external_accounts: [],
      created_at: 0,
      updated_at: 0,
    });
  }
  if (url.hostname === "api.github.com") {
    const p = decodeURIComponent(url.pathname);
    if (method !== "GET") gitWrites.push(`${method} ${p}`);
    const contents = /\/contents\/(.+)$/.exec(p);
    if (contents) {
      const f = repoFiles.get(contents[1]);
      if (!f) return json({ message: "Not Found" }, 404);
      return json({ type: "file", path: contents[1], sha: f.sha, encoding: "base64", content: Buffer.from(f.content).toString("base64") });
    }
    if (/\/git\/ref\/heads\/main$/.test(p) && method === "GET") return json({ ref: "refs/heads/main", object: { sha: "h1" } });
    return json({ message: "not faked" }, 404);
  }
  throw new Error(`outbound call blocked by reports-verify: ${url.hostname}`);
}) as typeof fetch;

// --- seed ---------------------------------------------------------------------------

async function cleanup() {
  const users = Object.values(U);
  const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(sql`${projectsTable.name} LIKE ${P + "%"}`);
  const pids = projects.map((p) => p.id);
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(sql`${teamsTable.name} LIKE ${P + "%"}`);
  const tids = teams.map((t) => t.id);
  await db.delete(auditLogTable).where(inArray(auditLogTable.userId, users));
  if (tids.length) {
    await db.delete(auditLogTable).where(inArray(auditLogTable.teamId, tids));
    await db.delete(aegisOverridesTable).where(inArray(aegisOverridesTable.teamId, tids));
    await db.delete(sequenceOverridesTable).where(inArray(sequenceOverridesTable.teamId, tids));
  }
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

async function seedProject(name: string, owner: string, teamId: number, shared: boolean, items: number) {
  const key = name.toUpperCase();
  const [project] = await db
    .insert(projectsTable)
    .values({ userId: owner, name: `${P}${name}`, plmProvider: "jira", plmProjectKey: key, teamId, visibility: shared ? "team" : "personal" })
    .returning();
  const [repo] = await db
    .insert(repositoriesTable)
    .values({ userId: owner, name: `${P}${name}-repo`, provider: "github", url: `https://github.com/example/${P}${name}`, defaultBranch: "main", projectId: project.id, stackProfile: STACK })
    .returning();
  const rows = await db
    .insert(tasksTable)
    .values(
      Array.from({ length: items }, (_, n) => ({
        userId: owner,
        projectId: project.id,
        repositoryId: repo.id,
        externalId: `${key}-${n + 1}`,
        source: "manual",
        type: "task",
        itemType: "task" as const,
        title: `${name}-secret item ${n + 1}`,
        status: n % 2 ? "done" : "open",
        priority: "medium",
      })),
    )
    .returning();
  return { project, repo, items: rows };
}
type Seeded = Awaited<ReturnType<typeof seedProject>>;

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

/** A spread of run outcomes on one project, started by `starters` in turn. */
async function seedRuns(p: Seeded, starters: string[], n: number) {
  const out: (typeof runsTable.$inferSelect)[] = [];
  for (let i = 0; i < n; i++) {
    const starter = starters[i % starters.length];
    const status = (["succeeded", "failed", "succeeded", "awaiting_review", "canceled"] as const)[i % 5];
    const [run] = await db
      .insert(runsTable)
      .values({
        userId: starter,
        runByUserId: starter,
        projectId: p.project.id,
        workItemId: p.items[i % p.items.length].id,
        repositoryId: p.repo.id,
        status,
        trigger: "manual",
        createdAt: hoursAgo(48 + i),
        startedAt: hoursAgo(47 + i),
        finishedAt: status === "awaiting_review" ? null : hoursAgo(46 + i),
        prUrl: status === "succeeded" ? `https://github.com/example/pr/${i}` : null,
        error: status === "failed" ? `raw provider text for ${starter}@rv.test` : null,
      })
      .returning();
    out.push(run);
  }
  return out;
}

async function main() {
  const { encryptSecret } = await import("../../src/services/configCrypto.js");
  const { getTeamForUser } = await import("../../src/services/teamService.js");
  const { personKey } = await import("../../src/services/reportPeopleCore.js");
  const reportsRouter = (await import("../../src/routes/reports.js")).default;
  const statsRouter = (await import("../../src/routes/stats.js")).default;
  const auditRouter = (await import("../../src/routes/audit.js")).default;
  const sequenceRouter = (await import("../../src/routes/sequence.js")).default;
  const runsRouter = (await import("../../src/routes/runs.js")).default;
  await cleanup();

  const [teamA] = await db.insert(teamsTable).values({ name: `${P}A`, ownerUserId: U.adminA, allowPersonalCredentials: true }).returning();
  const [teamB] = await db.insert(teamsTable).values({ name: `${P}B`, ownerUserId: U.adminB, allowPersonalCredentials: true }).returning();
  const earlier = new Date(Date.now() - 86_400_000);
  await db.insert(teamMembersTable).values([
    { teamId: teamA.id, userId: U.adminA, role: "admin", joinedAt: earlier },
    { teamId: teamA.id, userId: U.member, role: "member", joinedAt: earlier },
    { teamId: teamA.id, userId: U.creator, role: "member", joinedAt: earlier },
    { teamId: teamB.id, userId: U.adminB, role: "admin", joinedAt: earlier },
    // dual: an admin of A who joined B later as a member, so B is active.
    { teamId: teamA.id, userId: U.dual, role: "admin", joinedAt: earlier },
    { teamId: teamB.id, userId: U.dual, role: "member", joinedAt: new Date() },
  ]);
  await db.insert(teamIntegrationsTable).values({ teamId: teamA.id, key: "GITHUB_TOKEN", value: encryptSecret("rv-wsA-github"), setBy: U.adminA });

  const PA = await seedProject("pa", U.adminA, teamA.id, true, 6);
  // An unshared project inside workspace A: its creator's alone.
  const PP = await seedProject("pp", U.creator, teamA.id, false, 4);
  const PB = await seedProject("pb", U.adminB, teamB.id, true, 5);
  const runsA = await seedRuns(PA, [U.member, U.adminA, U.creator], 10);
  const runsP = await seedRuns(PP, [U.creator], 5);
  const runsB = await seedRuns(PB, [U.adminB], 7);

  for (const [p, runs, teamId, by] of [[PA, runsA, teamA.id, U.adminA], [PP, runsP, teamA.id, U.creator], [PB, runsB, teamB.id, U.adminB]] as const) {
    await db.insert(aegisOverridesTable).values({
      runId: runs[0].id,
      projectId: p.project.id,
      teamId,
      overriddenBy: by,
      triggeredBy: runs[0].userId,
      sameActor: by === runs[0].userId,
      reason: `${p.project.name} override`,
      gateReason: "blocked",
    });
    await db.insert(sequenceOverridesTable).values({
      userId: by,
      teamId,
      userRole: "admin",
      workItemId: p.items[0].id,
      workItemKey: p.items[0].externalId!,
      workItemTitle: p.items[0].title,
      projectId: p.project.id,
      runId: runs[0].id,
      verdictAtDecision: "warning",
      impactShown: { summary: "x" } as never,
      impactSource: "deterministic",
      reasonCategory: "dependency_merged",
      reasonText: "The prerequisite merged this morning.",
      acknowledgedImpact: true,
      policySnapshot: {},
      ipAddress: "203.0.113.7",
      userAgent: "agent",
      recordHash: `rv-${p.project.id}`,
    });
  }
  // Audit entries whose metadata carries an address and a member's id.
  for (const [teamId, actor, other] of [[teamA.id, U.adminA, U.member], [teamB.id, U.adminB, U.dual]] as const) {
    await db.insert(auditLogTable).values([
      { teamId, userId: actor, action: "member.invited", entityType: "team", entityId: teamId, metadata: { email: `new@${teamId}.rv.test`, role: "member" } },
      { teamId, userId: actor, action: "member.removed", entityType: "team", entityId: teamId, metadata: { removedUserId: other, note: `left ${other}@rv.test` } },
      { teamId, userId: other, action: "credential.set", entityType: "team", entityId: teamId, metadata: { key: "GITHUB_TOKEN", userId: other } },
    ]);
  }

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
  for (const r of [reportsRouter, statsRouter, auditRouter, sequenceRouter, runsRouter]) app.use(r);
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
      /* csv */
    }
    return { status: res.status, body: parsed as Record<string, unknown>, text };
  };
  const get = (as: string, path: string) => call(as, "GET", path);
  /** Every text any report sent, for the people scan at the end. */
  const seen: { path: string; text: string }[] = [];
  const read = async (as: string, path: string) => {
    const r = await get(as, path);
    seen.push({ path: `${whoIs(as)} ${path}`, text: r.text });
    return r;
  };
  // `range` carries the request time; nothing else in a report depends on when it ran.
  const strip = (b: Record<string, unknown>) => JSON.stringify({ ...b, range: undefined });

  const MEMBER_REPORTS = [
    "/reports/summary",
    "/reports/retrieval-attribution",
    "/reports/plan-acceptance",
    "/reports/coherence",
    "/reports/confidence-distribution",
    "/reports/agent-win",
    "/reports/throughput",
    "/reports/time-to-pr",
    "/reports/security-posture",
  ];
  const ADMIN_REPORTS = [
    "/reports/planning-cost",
    "/reports/executive",
    "/reports/admin/parked-runs",
    "/reports/admin/repo-health",
    "/reports/admin/aegis-failures",
    "/reports/admin/aegis-overrides",
    "/reports/admin/baseline-scans",
    "/reports/admin/failed-by-stage",
    "/reports/admin/config-audit",
    "/reports/admin/access-changes",
  ];
  const ADMIN_RECORDS = ["/audit", "/audit/export.csv", "/audit/verify", "/sequence-overrides", "/sequence-overrides/export.csv"];
  const STATS = ["/stats/dashboard", "/stats/tasks-by-status", "/stats/tasks-by-source", "/stats/recent-activity"];
  const OVERRIDE_FIELDS = ["overrides", "overrideRate", "overrideTrend"];
  const withoutOverrides = (b: Record<string, unknown>) => {
    const c = { ...b };
    for (const k of OVERRIDE_FIELDS) delete c[k];
    return strip(c);
  };

  try {
    // ---- a. member figures equal admin figures for the same shared project -------------------
    for (const path of MEMBER_REPORTS) {
      const q = `${path}?days=30&projectId=${PA.project.id}`;
      const m = await read(U.member, q);
      const a = await read(U.adminA, q);
      const same = path === "/reports/security-posture" ? withoutOverrides(m.body) === withoutOverrides(a.body) : strip(m.body) === strip(a.body);
      check(`a. ${path}: a member's figures for a shared project equal an admin's`, m.status === 200 && a.status === 200 && same, `${m.status}/${a.status}`);
    }
    const sumA = (await read(U.member, `/reports/summary?days=30&projectId=${PA.project.id}`)).body as { kpis: { totalRuns: number } };
    check("a. the member no longer sees zeros: every run on the project counts, whoever started it", sumA.kpis?.totalRuns === runsA.length, `${sumA.kpis?.totalRuns} of ${runsA.length}`);
    const sp = (await read(U.member, `/reports/security-posture?days=30&projectId=${PA.project.id}`)).body;
    const spAdmin = (await read(U.adminA, `/reports/security-posture?days=30&projectId=${PA.project.id}`)).body;
    check("a. override figures go to the project's admin and not to a member", sp.overrides === null && sp.overrideTrend === null && typeof spAdmin.overrides === "number");

    // The default view: the workspace's shared projects plus the caller's own unshared ones.
    for (const path of MEMBER_REPORTS) {
      const def = await read(U.member, `${path}?days=30`);
      const pa = await get(U.member, `${path}?days=30&projectId=${PA.project.id}`);
      // `threshold` is the chosen project's marker, sent only when one project is chosen.
      const norm = (b: Record<string, unknown>) => strip({ ...b, projects: undefined, threshold: undefined });
      check(`b. ${path}: a member's default view is exactly their workspace's shared project`, norm(def.body) === norm(pa.body), `${def.status}`);
    }
    const dash = (await read(U.member, "/stats/dashboard")).body as { totalTasks: number; totalRepositories: number; completedTasks: number };
    check(
      "d. the dashboard counts match the reports: the shared project's items and repository, nothing else",
      dash.totalTasks === PA.items.length && dash.totalRepositories === 1 && dash.completedTasks === PA.items.filter((t) => t.status === "done").length,
      JSON.stringify(dash),
    );
    for (const path of STATS.slice(1)) await read(U.member, path);
    const byStatus = (await get(U.member, "/stats/tasks-by-status")).body as unknown as { count: number }[];
    check("d. tasks by status adds up to the same total", Array.isArray(byStatus) && byStatus.reduce((n, r) => n + r.count, 0) === PA.items.length);
    const recent = (await get(U.member, "/stats/recent-activity")).text;
    check("d. recent activity lists the shared project's items only", recent.includes("pa-secret") && !recent.includes("pp-secret") && !recent.includes("pb-secret"));

    // ---- b. nothing of workspace B, including by its ids -----------------------------------------
    for (const path of MEMBER_REPORTS) {
      const r = await read(U.member, `${path}?days=30&projectId=${PB.project.id}`);
      check(`b. ${path}: another workspace's project by id is not found`, r.status === 404, `${r.status}`);
    }
    for (const path of ADMIN_REPORTS) {
      const r = await read(U.adminA, `${path}?days=30&scope=${PB.project.id}`);
      check(`b. ${path}: an admin of A asking for B's project by id is not found`, r.status === 404, `${r.status}`);
    }
    const bDetail = (await db.select({ id: sequenceOverridesTable.id }).from(sequenceOverridesTable).where(eq(sequenceOverridesTable.projectId, PB.project.id)))[0];
    const bOverride = await read(U.adminA, `/sequence-overrides/${bDetail.id}`);
    check("b. another workspace's decision record by id is not found", bOverride.status === 404, `${bOverride.status}`);
    const bSummary = (await read(U.adminB, "/reports/summary?days=30")).body as { kpis: { totalRuns: number } };
    check("b. workspace B's own view counts B and nothing of A", bSummary.kpis?.totalRuns === runsB.length, `${bSummary.kpis?.totalRuns}`);
    for (const { path, text } of seen.filter((s) => s.path.startsWith("member") || s.path.startsWith("adminA"))) {
      if (text.includes("pb-secret") || text.includes(`${P}pb`)) check(`b. ${path} names nothing of workspace B`, false);
    }
    check("b. no response to A's people names anything of workspace B", !seen.some((s) => !s.path.startsWith("adminB") && (s.text.includes("pb-secret") || s.text.includes(`${P}pb`))));

    // ---- c. admin-only reports ---------------------------------------------------------------------
    for (const path of [...ADMIN_REPORTS, ...ADMIN_RECORDS]) {
      const m = await read(U.member, `${path}${path.includes("?") ? "&" : "?"}days=30`);
      const a = await read(U.adminA, `${path}${path.includes("?") ? "&" : "?"}days=30`);
      check(`c. ${path}: a member is refused, an admin is accepted`, m.status === 403 && a.status === 200, `${m.status}/${a.status}`);
    }
    const dualAdmin = await read(U.dual, "/reports/admin/parked-runs?days=30");
    check("c. an admin of A whose active workspace is B, where they are a member, is refused", dualAdmin.status === 403, `${dualAdmin.status}`);
    const paDetail = (await db.select({ id: sequenceOverridesTable.id }).from(sequenceOverridesTable).where(eq(sequenceOverridesTable.projectId, PA.project.id)))[0];
    const memberDetail = await read(U.member, `/sequence-overrides/${paDetail.id}`);
    const adminDetail = await read(U.adminA, `/sequence-overrides/${paDetail.id}`);
    check("c. a decision record: member refused, admin accepted", memberDetail.status === 403 && adminDetail.status === 200, `${memberDetail.status}/${adminDetail.status}`);

    // ---- d. the unshared project -----------------------------------------------------------------
    const creatorDefault = (await read(U.creator, "/reports/summary?days=30")).body as { kpis: { totalRuns: number } };
    check("d. the creator's own view includes their unshared project", creatorDefault.kpis?.totalRuns === runsA.length + runsP.length, `${creatorDefault.kpis?.totalRuns}`);
    const creatorPP = (await read(U.creator, `/reports/summary?days=30&projectId=${PP.project.id}`)).body as { kpis: { totalRuns: number } };
    check("d. the creator can open it alone", creatorPP.kpis?.totalRuns === runsP.length);
    for (const who of [U.member, U.adminA] as const) {
      const r = await read(who, `/reports/summary?days=30&projectId=${PP.project.id}`);
      check(`d. ${whoIs(who)} cannot open the unshared project's report`, r.status === 404, `${r.status}`);
    }
    const parked = (await read(U.adminA, "/reports/admin/parked-runs?days=30")).body as { items: { runId: number }[] };
    const parkedIds = new Set(parked.items.map((i) => i.runId));
    check(
      "d. the admin reports cover the shared project only",
      runsA.filter((r) => r.status === "awaiting_review").every((r) => parkedIds.has(r.id)) && ![...runsP, ...runsB].some((r) => parkedIds.has(r.id)),
      `${parked.items.length} parked`,
    );
    const aegisOv = (await read(U.adminA, "/reports/admin/aegis-overrides?days=30")).text;
    check("d. the override report names the shared project's override and not the unshared one's", aegisOv.includes(`${P}pa`) && !aegisOv.includes(`${P}pp`));
    const seqList = (await read(U.adminA, "/sequence-overrides?days=30")).body as unknown as { projectId: number }[];
    check("d. the decision records list only the shared project's", seqList.length === 1 && seqList[0].projectId === PA.project.id, `${seqList.length}`);
    const ppDetail = (await db.select({ id: sequenceOverridesTable.id }).from(sequenceOverridesTable).where(eq(sequenceOverridesTable.projectId, PP.project.id)))[0];
    const ppOverride = await read(U.adminA, `/sequence-overrides/${ppDetail.id}`);
    check("d. the unshared project's decision record is not found, even for its workspace's admin", ppOverride.status === 404, `${ppOverride.status}`);
    const memberDash = (await read(U.creator, "/stats/dashboard")).body as { totalTasks: number };
    check("d. the creator's dashboard counts their unshared project too", memberDash.totalTasks === PA.items.length + PP.items.length, `${memberDash.totalTasks}`);

    // ---- e. exports carry exactly the rows the screen shows ------------------------------------------
    const auditList = (await read(U.adminA, "/audit?days=30&limit=200")).body as { items: { action: string; createdAt: string; actor: string }[]; people: { key: string; name: string }[] };
    const auditCsv = (await read(U.adminA, "/audit/export.csv?days=30")).text.split("\n").slice(1);
    check(
      "e. the audit export has the screen's rows, in order, named the same",
      auditCsv.length === auditList.items.length && auditList.items.every((it, i) => auditCsv[i].startsWith(`${new Date(it.createdAt).toISOString()},${it.actor},${it.action},`)),
      `${auditCsv.length} vs ${auditList.items.length}`,
    );
    const seqCsv = (await read(U.adminA, "/sequence-overrides/export.csv?days=30")).text.split("\n").slice(1);
    check("e. the decision export has the screen's rows", seqCsv.length === seqList.length && seqCsv.every((line) => line.includes(PA.items[0].externalId!)), `${seqCsv.length} vs ${seqList.length}`);
    const memberKey = personKey(teamA.id, U.member);
    const filtered = (await read(U.adminA, `/audit?days=30&person=${memberKey}`)).body as { items: { actor: string }[] };
    check("e. the person filter takes an opaque key and returns that person's entries", filtered.items.length === 1 && filtered.items[0].actor === "Mo Member", `${filtered.items.length}`);
    const outsider = (await read(U.adminA, `/audit?days=30&person=${personKey(teamB.id, U.adminB)}`)).body as { items: unknown[] };
    check("e. a key for someone outside the workspace returns nothing", outsider.items.length === 0);
    check("e. the people list is names and keys only", auditList.people.every((p) => Object.keys(p).sort().join() === "key,name" && !p.key.includes(ID_MARK)));

    // ---- g. a refused commit, retried at once ---------------------------------------------------------
    repoFiles.set("src/landed.ts", { content: "export const landed = true;\n", sha: "s-landed" });
    const [run] = await db
      .insert(runsTable)
      .values({ userId: U.member, runByUserId: U.member, projectId: PA.project.id, workItemId: PA.items[5].id, repositoryId: PA.repo.id, status: "succeeded", trigger: "manual", finishedAt: new Date() })
      .returning();
    const [sug] = await db.insert(suggestionsTable).values({ runId: run.id, agent: "claude", explanation: "x", language: "typescript", score: 8 }).returning();
    await db.insert(suggestionFilesTable).values({ suggestionId: sug.id, seq: 0, op: "create", filePath: "src/landed.ts", content: "export const mine = 1;\n", resolved: true, applyStatus: "applied" });
    const code = (b: Record<string, unknown>) => (b.failure as { code?: string } | undefined)?.code;
    const first = await call(U.member, "POST", `/runs/${run.id}/commit`, { suggestionId: sug.id });
    const retry = await call(U.member, "POST", `/runs/${run.id}/commit`, { suggestionId: sug.id });
    check("g. the first commit is refused for its own reason", first.status === 409 && code(first.body) === "commit_create_exists", `${first.status} ${code(first.body)}`);
    check(
      "g. the retry at once gets the same refusal, never the caller's own name as busy",
      retry.status === 409 && code(retry.body) === "commit_create_exists" && !retry.text.includes("Mo Member"),
      `${retry.status} ${code(retry.body)}`,
    );
    const claims = await db.select().from(runActionClaimsTable).where(eq(runActionClaimsTable.runId, run.id));
    check("g. no hold is left on the run", claims.length === 0, `${claims.length}`);
    check("g. nothing was written to the repository", gitWrites.length === 0, gitWrites.join(", "));

    // ---- f. no email address and no user id in any report response --------------------------------------
    const leaks = seen.filter((s) => s.text.includes(ID_MARK) || EMAIL_RE.test(s.text));
    check(
      `f. none of ${seen.length} report responses carries an email address or a user id`,
      leaks.length === 0,
      leaks.slice(0, 4).map((l) => `${l.path}: ${(l.text.match(new RegExp(`.{0,40}(${ID_MARK}|@).{0,40}`)) ?? [""])[0]}`).join("; "),
    );
    check("f. the access-change report names people", (await get(U.adminA, "/reports/admin/access-changes?days=30")).text.includes("Mo Member"));
  } finally {
    server.close();
    await cleanup();
  }
  console.log(failures === 0 ? "\nAll reports-verify checks passed." : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
