/**
 * Data-layer checks for TA-1: the shared access check, against real Postgres,
 * through the real routers.
 *
 * Needs DATABASE_URL (see ../sequence-verify/README.md for the throwaway
 * Postgres recipe). Creates and deletes only its own synthetic rows, all
 * prefixed `acc-verify-`.
 *
 *   CLERK_SECRET_KEY=sk_test_x DATABASE_URL=postgres://... \
 *     pnpm exec tsx scripts/access-verify/access.ts
 *
 * The routers are mounted behind a stub that sets what requireAuth +
 * attachTeam would set (the caller, their ACTIVE workspace and role); every
 * route's own checks run unchanged. The project-read routes are taken from
 * routes/routeAccess.ts, not written out here, so a new read is covered.
 *
 * Seed:
 *   workspace A: adminA (admin, creator of A's project), memA (member)
 *   workspace B: adminB (admin, creator of B's project)
 *   both:        member of A, then of B, so their ACTIVE workspace is B
 *   memA's personal project (no workspace)
 */
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { inArray, sql } from "drizzle-orm";
import express from "express";
import pino from "pino";
import {
  db,
  baselineFindingsTable,
  baselineScansTable,
  projectsTable,
  repositoriesTable,
  reviewFindingsTable,
  reviewScansTable,
  runsTable,
  suggestionsTable,
  tasksTable,
  teamMembersTable,
  teamsTable,
} from "@workspace/db";
import { getTeamForUser } from "../../src/services/teamService.js";
import { ROUTE_ACCESS } from "../../src/routes/routeAccess.js";
import projectsRouter from "../../src/routes/projects.js";
import runsRouter from "../../src/routes/runs.js";
import sequenceRouter from "../../src/routes/sequence.js";
import repositoriesRouter from "../../src/routes/repositories.js";
import baselineRouter from "../../src/routes/baseline.js";
import reviewRouter from "../../src/routes/review.js";
import knowledgeRouter from "../../src/routes/knowledge.js";
import uiStyleRouter from "../../src/routes/uiStyle.js";
import domainRouter from "../../src/routes/domain.js";
import dependenciesRouter from "../../src/routes/dependencies.js";
import runSecretsRouter from "../../src/routes/runSecrets.js";
import codeIndexRouter from "../../src/routes/codeIndex.js";
import vistaSettingsRouter from "../../src/routes/vistaSettings.js";
import workItemsRouter from "../../src/routes/workItems.js";
import testsRouter from "../../src/routes/tests.js";
import reportsRouter from "../../src/routes/reports.js";

const P = "acc-verify-";
const U = { adminA: `${P}admin-a`, memA: `${P}mem-a`, adminB: `${P}admin-b`, both: `${P}both` };

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

// --- outbound call recorder -------------------------------------------------
// Anything leaving the machine during a member's read is a tracker, a
// repository host or a model, which TA-1 forbids on a read.
const outbound: string[] = [];
const local = (host: string) => host === "127.0.0.1" || host === "localhost" || host === "::1";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (!local(url.hostname)) {
    outbound.push(url.host);
    throw new Error("outbound call blocked by access-verify");
  }
  return realFetch(input, init);
}) as typeof fetch;
for (const mod of [http, https]) {
  const real = mod.request.bind(mod) as (...a: unknown[]) => http.ClientRequest;
  (mod as { request: unknown }).request = (...args: unknown[]) => {
    const first = args[0] as string | URL | { hostname?: string; host?: string };
    const host =
      typeof first === "string" ? new URL(first).hostname : first instanceof URL ? first.hostname : (first.hostname ?? first.host ?? "");
    if (!local(String(host))) outbound.push(String(host));
    return real(...args);
  };
}

// --- seed -------------------------------------------------------------------

async function cleanup() {
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(sql`${teamsTable.name} LIKE ${P + "%"}`);
  const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(sql`${projectsTable.name} LIKE ${P + "%"}`);
  const pids = projects.map((p) => p.id);
  if (pids.length) {
    const repos = await db.select({ id: repositoriesTable.id }).from(repositoriesTable).where(inArray(repositoriesTable.projectId, pids));
    if (repos.length) {
      const rids = repos.map((r) => r.id);
      const rs = await db.select({ id: reviewScansTable.id }).from(reviewScansTable).where(inArray(reviewScansTable.repositoryId, rids));
      if (rs.length) await db.delete(reviewFindingsTable).where(inArray(reviewFindingsTable.scanId, rs.map((r) => r.id)));
      await db.delete(reviewScansTable).where(inArray(reviewScansTable.repositoryId, rids));
      await db.delete(repositoriesTable).where(inArray(repositoriesTable.id, rids));
    }
    await db.delete(projectsTable).where(inArray(projectsTable.id, pids));
  }
  if (teams.length) await db.delete(teamsTable).where(inArray(teamsTable.id, teams.map((t) => t.id)));
}

const STACK = {
  frontend: "react",
  backend: "nodejs",
  database: "postgresql",
  language: "typescript",
  testFramework: "jest",
  packageManager: "npm",
} as const;

type Seed = Awaited<ReturnType<typeof seedProject>>;

async function seedProject(name: string, owner: string, teamId: number | null, opts: { parked?: boolean } = {}) {
  const [project] = await db
    .insert(projectsTable)
    .values({
      userId: owner,
      name: `${P}${name}`,
      plmProvider: "jira",
      plmProjectKey: `${name.toUpperCase()}KEY`,
      plmProjectName: `${P}${name} tracker`,
      teamId,
      visibility: teamId != null ? "team" : "personal",
    })
    .returning();
  const [repo] = await db
    .insert(repositoriesTable)
    .values({
      userId: owner,
      name: `${P}${name}-repo`,
      provider: "github",
      url: `https://github.com/example/${P}${name}`,
      defaultBranch: "main",
      projectId: project.id,
      stackProfile: STACK,
    })
    .returning();
  const [item] = await db
    .insert(tasksTable)
    .values({
      userId: owner,
      projectId: project.id,
      externalId: `${name.toUpperCase()}-1`,
      source: "jira",
      type: "feature",
      title: `${P}${name} item`,
      itemType: "task",
    })
    .returning();
  const [run] = await db
    .insert(runsTable)
    .values({
      userId: owner,
      runByUserId: owner,
      projectId: project.id,
      workItemId: item.id,
      repositoryId: repo.id,
      status: opts.parked ? "awaiting_review" : "succeeded",
      trigger: "manual",
    })
    .returning();
  const [suggestion] = await db
    .insert(suggestionsTable)
    .values({ runId: run.id, agent: "claude", explanation: `${P}${name} explanation`, language: "ts" })
    .returning();
  const [baseline] = await db
    .insert(baselineScansTable)
    .values({ repositoryId: repo.id, projectId: project.id, teamId, triggeredBy: owner, status: "succeeded" })
    .returning();
  const [bFinding] = await db
    .insert(baselineFindingsTable)
    .values({ scanId: baseline.id, severity: "low", filePath: "src/a.ts", title: `${P}${name} finding`, fingerprint: `${P}${name}-b` })
    .returning();
  const [review] = await db
    .insert(reviewScansTable)
    .values({ repositoryId: repo.id, projectId: project.id, teamId, triggeredBy: owner, status: "succeeded" })
    .returning();
  const [rFinding] = await db
    .insert(reviewFindingsTable)
    .values({ scanId: review.id, severity: "low", filePath: "src/a.ts", title: `${P}${name} review`, fingerprint: `${P}${name}-r` })
    .returning();
  return { project, repo, item, run, suggestion, baseline, bFinding, review, rFinding };
}

/** Fill a route pattern with one project's ids. */
function pathFor(pattern: string, s: Seed): string {
  const byParam: Record<string, number> = {
    ":repoId": s.repo.id,
    ":runId": s.run.id,
    ":suggestionId": s.suggestion.id,
    ":sourceId": 999_999_999,
    ":checkId": 999_999_999,
  };
  let out = pattern;
  for (const [k, v] of Object.entries(byParam)) out = out.replace(k, String(v));
  // `:id` means the resource the path is under.
  const idFor = pattern.startsWith("/projects/")
    ? s.project.id
    : pattern.startsWith("/runs/")
      ? s.run.id
      : pattern.startsWith("/work-items/")
        ? s.item.id
        : pattern.startsWith("/repositories/")
          ? s.repo.id
          : pattern.startsWith("/baseline-scans/")
            ? s.baseline.id
            : pattern.startsWith("/baseline-findings/")
              ? s.bFinding.id
              : pattern.startsWith("/review-scans/")
                ? s.review.id
                : pattern.startsWith("/review-findings/")
                  ? s.rFinding.id
                  : 0;
  return out.replace(":id", String(idFor));
}

/** The rows a write could change, for "nothing changed" checks. */
async function snapshot(s: Seed[]): Promise<string> {
  const pids = s.map((x) => x.project.id);
  const rows = await Promise.all([
    db.select().from(projectsTable).where(inArray(projectsTable.id, pids)),
    db.select().from(tasksTable).where(inArray(tasksTable.projectId, pids)),
    db.select().from(runsTable).where(inArray(runsTable.projectId, pids)),
    db.select().from(repositoriesTable).where(inArray(repositoriesTable.projectId, pids)),
    db.select().from(suggestionsTable).where(inArray(suggestionsTable.runId, s.map((x) => x.run.id))),
    db.select().from(baselineFindingsTable).where(inArray(baselineFindingsTable.id, s.map((x) => x.bFinding.id))),
    db.select().from(reviewFindingsTable).where(inArray(reviewFindingsTable.id, s.map((x) => x.rFinding.id))),
  ]);
  return JSON.stringify(rows);
}

/** A body a write route would accept, so a refusal is about access, not validation. */
function bodyFor(key: string): unknown {
  const bodies: Record<string, unknown> = {
    "PATCH /projects/:id": { name: `${P}renamed` },
    "POST /projects/:id/work-items": { itemType: "task", title: `${P}new item` },
    "POST /projects/:id/knowledge/uploads": { fileName: "a.md", mimeType: "text/markdown", sizeBytes: 10, docType: "other", title: "a" },
    "PATCH /projects/:id/knowledge/:sourceId": { title: "x" },
    "PATCH /projects/:id/ui-style": { enabled: false },
    "PATCH /work-items/:id": { status: "done" },
    "POST /work-items/:id/push-to-plm": {},
    "POST /work-items/:id/runs": {},
    "POST /work-items/:id/tests/generate": { runId: 0 },
    "POST /runs/:id/plan/revise": { files: [{ op: "edit", path: "a.ts", rationale: "x" }] },
    "POST /runs/:id/commit": { suggestionId: 1 },
    "POST /work-items/:id/sequence-check/:checkId/event": { event: "heeded" },
    "POST /work-items/:id/tests/commit-script": { filePath: "a.test.ts", code: "x" },
    "POST /work-items/:id/tests/push": { testCases: [{ title: "x" }] },
    "POST /repositories/:repoId/graph": { graph: { nodes: [{ id: "a", label: "a" }], edges: [], metadata: { files: 1, nodes: 1, edges: 0 } } },
    "POST /repositories/:repoId/baseline": { acknowledgedFileCount: 1 },
    "POST /repositories/:repoId/review": { acknowledgedFileCount: 1 },
    "POST /runs/:id/runbook": { target: "markdown" },
    "POST /runs/:id/security/remediate": { findingId: "x", action: "push" },
    "POST /runs/:id/security/override": { reason: "x" },
    "PATCH /repositories/:id": { name: `${P}renamed` },
    "POST /repositories": { name: "x", provider: "github", url: "https://github.com/example/x", defaultBranch: "main", projectId: 0, stackProfile: STACK },
    "POST /baseline-findings/:id/acknowledge": { reason: "x" },
    "POST /review-findings/:id/acknowledge": { reason: "x" },
    "POST /baseline-scans/:id/push": { findingIds: [1] },
  };
  return bodies[key] ?? {};
}

async function main() {
  await cleanup();
  const [teamA] = await db.insert(teamsTable).values({ name: `${P}A`, ownerUserId: U.adminA }).returning();
  const [teamB] = await db.insert(teamsTable).values({ name: `${P}B`, ownerUserId: U.adminB }).returning();
  const t0 = Date.now();
  await db.insert(teamMembersTable).values([
    { teamId: teamA.id, userId: U.adminA, role: "admin", joinedAt: new Date(t0 - 50_000) },
    { teamId: teamA.id, userId: U.memA, role: "member", joinedAt: new Date(t0 - 40_000) },
    { teamId: teamA.id, userId: U.both, role: "member", joinedAt: new Date(t0 - 30_000) },
    { teamId: teamB.id, userId: U.adminB, role: "admin", joinedAt: new Date(t0 - 50_000) },
    { teamId: teamB.id, userId: U.both, role: "member", joinedAt: new Date(t0 - 10_000) },
  ]);
  check("seed: `both` is active in B", (await getTeamForUser(U.both))?.team.id === teamB.id);

  const A = await seedProject("alpha", U.adminA, teamA.id, { parked: true });
  const B = await seedProject("bravo", U.adminB, teamB.id, { parked: true });
  const personal = await seedProject("personal", U.memA, null);
  // A run `both` started on B's project: before TA-1, A's admin reports
  // selected every A member's runs wherever they were, so this one leaked.
  const [bothOnB] = await db
    .insert(runsTable)
    .values({
      userId: U.both,
      runByUserId: U.both,
      projectId: B.project.id,
      workItemId: B.item.id,
      repositoryId: B.repo.id,
      status: "awaiting_review",
      trigger: "manual",
    })
    .returning();

  const app = express();
  app.use(express.json());
  const log = pino({ level: "silent" });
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
  for (const r of [
    projectsRouter,
    runsRouter,
    sequenceRouter,
    repositoriesRouter,
    baselineRouter,
    reviewRouter,
    knowledgeRouter,
    uiStyleRouter,
    domainRouter,
    dependenciesRouter,
    runSecretsRouter,
    codeIndexRouter,
    vistaSettingsRouter,
    workItemsRouter,
    testsRouter,
    reportsRouter,
  ])
    app.use(r);
  // As app.ts: a typed error carries its own status.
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
    return { status: res.status, text };
  };

  const reads = Object.entries(ROUTE_ACCESS)
    .filter(([, c]) => c === "project-read")
    .map(([k]) => k.replace(/^GET /, ""));
  const withParam = reads.filter((p) => p.includes(":"));

  try {
    // 1. A member of A reads A's shared project: every read with an id, 200.
    for (const pattern of withParam) {
      const r = await call(U.memA, "GET", pathFor(pattern, A));
      check(`member reads A: GET ${pattern}`, r.status === 200, `status ${r.status}`);
    }
    const board = await call(U.memA, "GET", `/projects/${A.project.id}/work-items`);
    check("member's board lists the creator's item", board.text.includes(`${P}alpha item`));
    const runsList = await call(U.memA, "GET", `/runs?projectId=${A.project.id}`);
    check("member's runs list includes the creator's run", runsList.text.includes(`"id":${A.run.id}`));
    const runPage = await call(U.memA, "GET", `/runs/${A.run.id}`);
    check("member's run page carries the suggestions", runPage.text.includes(`${P}alpha explanation`));
    // TA-5 opened a shared project's runs to its members: they may act, decide
    // a plan (no second approver here) and re-run, but cancel only their own.
    check("member's run page: may act, decide and re-run, not cancel another's run", runPage.text.includes(`"capabilities":{"act":true,"decidePlan":true,"rerun":true,"cancel":false}`));
    const creatorRun = await call(U.adminA, "GET", `/runs/${A.run.id}`);
    check("creator's run page says they may act, re-run and cancel", creatorRun.text.includes(`"capabilities":{"act":true,"decidePlan":true,"rerun":true,"cancel":true}`));
    const memberRepo = await call(U.memA, "GET", `/repositories/${A.repo.id}`);
    check("member's repository page offers no edit", memberRepo.text.includes(`"capabilities":{"edit":false,"rebuildGraph":false}`));
    const projectPage = await call(U.memA, "GET", `/projects/${A.project.id}`);
    check(
      // TA-4 opened a shared project's daily work to its members and TA-5 its
      // runs; settings stay closed (workitems-verify and runs-verify check the routes).
      "member's project payload: role member, work items and runs open, settings closed",
      projectPage.text.includes(`"role":"member"`) &&
        projectPage.text.includes(
          `"capabilities":{"sync":true,"createWorkItem":true,"editWorkItems":true,"actOnWorkItems":true,"editProject":false,"connectRepository":false}`,
        ),
    );
    const list = await call(U.memA, "GET", "/projects");
    check("member's project list has A's project and counts by project", list.text.includes(`${P}alpha"`) && /"open":1/.test(list.text));
    const listRow = (JSON.parse(list.text) as Array<{ id: number; capabilities?: Record<string, boolean> }>).find((p) => p.id === A.project.id);
    check(
      "member's project list row: work items and runs on, settings off",
      listRow?.capabilities != null &&
        Object.entries(listRow.capabilities).every(([k, v]) => v === ["sync", "createWorkItem", "editWorkItems", "actOnWorkItems"].includes(k)),
    );
    const creatorList = await call(U.adminA, "GET", "/projects");
    const creatorRow = (JSON.parse(creatorList.text) as Array<{ id: number; capabilities?: Record<string, boolean> }>).find((p) => p.id === A.project.id);
    check("creator's project list row allows sync and connect", creatorRow?.capabilities?.sync === true && creatorRow?.capabilities?.connectRepository === true);

    // 2. The same member gets "not found" for every read of B's project, and
    //    the body names nothing of B.
    for (const pattern of withParam) {
      const r = await call(U.memA, "GET", pathFor(pattern, B));
      check(
        `member of A on B: GET ${pattern} is 404 and names nothing of B`,
        r.status === 404 && !r.text.includes("bravo"),
        `status ${r.status}`,
      );
    }
    // Including by guessing ids in a list's filter.
    for (const q of [`/runs?projectId=${B.project.id}`, `/repositories?projectId=${B.project.id}`, `/reports/confidence-distribution?projectId=${B.project.id}`]) {
      const r = await call(U.memA, "GET", q);
      check(`member of A on B: GET ${q} is 404`, r.status === 404 && !r.text.includes("bravo"), `status ${r.status}`);
    }
    for (const q of [`/runs?workItemId=${B.item.id}`, `/runs?parentRunId=${B.run.id}`]) {
      const r = await call(U.memA, "GET", q);
      check(`member of A on B: GET ${q} is empty`, r.status === 200 && r.text === "[]", r.text.slice(0, 60));
    }
    // Lists name nothing of B.
    for (const q of ["/projects", "/repositories", "/runs"]) {
      const r = await call(U.memA, "GET", q);
      check(`member of A: GET ${q} names nothing of B`, r.status === 200 && !r.text.includes("bravo"));
    }

    // 3. A project that is not shared: its creator only.
    const own = await call(U.memA, "GET", `/projects/${personal.project.id}`);
    check("personal project: the creator reads it", own.status === 200 && own.text.includes(`"role":"creator"`));
    for (const who of [U.adminA, U.both, U.adminB]) {
      for (const pattern of withParam) {
        const r = await call(who, "GET", pathFor(pattern, personal));
        if (r.status !== 404) check(`personal project refuses ${who}: GET ${pattern}`, false, `status ${r.status}`);
      }
      const l = await call(who, "GET", "/projects");
      check(`personal project: not in ${who}'s list, every read 404`, !l.text.includes(`${P}personal"`));
    }

    // 4. Someone in two workspaces reads the one they are not active in.
    const cross = await call(U.both, "GET", `/projects/${A.project.id}`);
    check("`both` (active in B) reads A's project as A's member", cross.status === 200 && cross.text.includes(`"role":"member"`));
    const crossRun = await call(U.both, "GET", `/runs/${A.run.id}`);
    check("`both` reads A's run page", crossRun.status === 200);

    // 5. Every project write refuses a member of A on A, and nothing changes.
    const before = await snapshot([A, B, personal]);
    const writes = Object.entries(ROUTE_ACCESS).filter(([, c]) => c === "project-write");
    const allowedRefusals = new Set([403, 404, 409, 424]);
    for (const [key] of writes) {
      const [method, pattern] = key.split(" ");
      let body = bodyFor(key);
      if (key === "POST /repositories") body = { ...(body as object), projectId: A.project.id };
      const r = await call(U.memA, method, pathFor(pattern, A), method === "GET" ? undefined : body);
      check(`member of A refused on A: ${key}`, allowedRefusals.has(r.status), `status ${r.status} ${r.text.slice(0, 80)}`);
    }
    // Writes answered 202/200 asynchronously would show up here.
    await new Promise((res) => setTimeout(res, 300));
    check("no member write changed a row", (await snapshot([A, B, personal])) === before);

    // 6. Admin reports: A's admin sees A's shared projects only.
    const parked = await call(U.adminA, "GET", "/reports/admin/parked-runs");
    check("admin parked-runs lists A's parked run", parked.text.includes(`"runId":${A.run.id}`));
    check(
      "admin parked-runs leaves out a member's run on another workspace's project",
      parked.status === 200 && !parked.text.includes(`"runId":${bothOnB.id}`) && !parked.text.includes("bravo"),
    );
    const summary = await call(U.adminA, "GET", "/reports/summary");
    check("admin summary counts A's runs only", summary.status === 200 && /"totalRuns":1[,}]/.test(summary.text), summary.text.slice(0, 120));
    const conf = await call(U.adminA, "GET", `/reports/confidence-distribution?projectId=${B.project.id}`);
    check("confidence report refuses a project the admin cannot read", conf.status === 404);
    const confOwn = await call(U.adminA, "GET", `/reports/confidence-distribution?projectId=${A.project.id}`);
    check("confidence report reads A's project for A's admin", confOwn.status === 200);

    // 7. Nothing above left the machine.
    check("no read or refused write made an outbound call", outbound.length === 0, outbound.join(", "));
  } finally {
    server.close();
    await cleanup();
  }
  console.log(failures === 0 ? "\nAll access checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
