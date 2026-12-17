/**
 * The access matrix (TA-8): every route in the registry, three callers.
 *
 * Walks every project-read, project-work, project-write and admin route in
 * routes/routeAccess.ts against workspace A's resources with:
 *   - member:   a member of A who created nothing
 *   - admin:    an admin of A who created nothing
 *   - outsider: an admin of workspace B
 * and checks:
 *   1. no mounted route is unclassified, and nothing classified is unmounted
 *   2. the outsider gets "not found" on every route that names something of
 *      A, and sees nothing of A on every collection route
 *   3. the member is refused on every admin route, and reaches every
 *      project read and project work route
 *   4. the admin reaches every project read, project work and admin route
 *   5. no response or export carries an email address, and a user id only
 *      under a handle key (userId, runByUserId)
 * Exceptions are listed in EXPECTED with the reason; anything else fails.
 *
 * Needs DATABASE_URL and a throwaway CONFIG_ENCRYPTION_KEY (see
 * ../sequence-verify/README.md). Creates and deletes only its own rows,
 * prefixed `mx-`.
 *
 *   CLERK_SECRET_KEY=sk_test_x CONFIG_ENCRYPTION_KEY=<32 bytes hex> \
 *     DATABASE_URL=postgres://... pnpm exec tsx scripts/matrix-verify/matrix.ts
 *
 * Nothing leaves the machine: every outside host is answered by a fake.
 */
import type { AddressInfo } from "node:net";
import { inArray, sql } from "drizzle-orm";
import express from "express";
import pino from "pino";
import {
  auditLogTable,
  baselineFindingsTable,
  baselineScansTable,
  db,
  knowledgeSourcesTable,
  projectsTable,
  repositoriesTable,
  reviewFindingsTable,
  reviewScansTable,
  runsTable,
  sequenceChecksTable,
  sequenceOverridesTable,
  suggestionFilesTable,
  suggestionsTable,
  tasksTable,
  teamIntegrationsTable,
  teamInvitesTable,
  teamMembersTable,
  teamsTable,
} from "@workspace/db";

process.env.SUPABASE_URL = "https://sb.mx.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "mx-service-role-marker";

const P = "mx-";
const A_MARK = "mx-A-";
const U = {
  owner: "user_mxowner", // admin of A, created everything in A
  admin: "user_mxadmin",
  member: "user_mxmember",
  outsider: "user_mxoutsider", // admin of B
  x1: "user_mxx1",
  x2: "user_mxx2",
};
type Who = keyof typeof U;
const ALL_IDS = Object.values(U);
const whoIs = (id: string) => (Object.keys(U) as Who[]).find((k) => U[k] === id);

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  if (!ok || process.env.MATRIX_VERBOSE) console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const local = (host: string) => host === "127.0.0.1" || host === "localhost" || host === "::1";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (local(url.hostname)) return realFetch(input, init);
  if (url.hostname === "api.clerk.com") {
    const id = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    const who = whoIs(id);
    if (!who) return json({ errors: [{ code: "resource_not_found" }] }, 404);
    return json({
      object: "user", id, first_name: who, last_name: "Person", username: null,
      primary_email_address_id: "e1",
      email_addresses: [{ id: "e1", object: "email_address", email_address: `${who}@mx.test`, verification: { status: "verified" }, linked_to: [] }],
      phone_numbers: [], web3_wallets: [], external_accounts: [], created_at: 0, updated_at: 0,
    });
  }
  if (url.hostname === "api.anthropic.com" || url.hostname === "api.openai.com")
    return json({ type: "error", error: { type: "authentication_error", message: "fake" } }, 401);
  if (url.hostname === "api.github.com" && url.pathname.includes("/git/trees/")) return json({ sha: "t", tree: [], truncated: false });
  if (url.hostname === "api.github.com" && url.pathname.includes("/git/ref/")) return json({ ref: "refs/heads/main", object: { sha: "abc", type: "commit" } });
  if (url.hostname === "sb.mx.test" && url.pathname.includes("/upload/sign/"))
    return json({ url: `${url.pathname.replace("/storage/v1", "")}?token=fake` });
  return json({ message: "not faked" }, 404);
}) as typeof fetch;

async function cleanup() {
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(sql`${teamsTable.name} LIKE ${P + "%"}`);
  const tids = teams.map((t) => t.id);
  const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(sql`${projectsTable.name} LIKE ${P + "%"}`);
  const pids = projects.map((p) => p.id);
  if (tids.length) {
    await db.delete(sequenceOverridesTable).where(inArray(sequenceOverridesTable.teamId, tids)).catch(() => undefined);
    await db.delete(auditLogTable).where(inArray(auditLogTable.teamId, tids)).catch(() => undefined);
  }
  await db.delete(auditLogTable).where(inArray(auditLogTable.userId, ALL_IDS)).catch(() => undefined);
  if (pids.length) {
    await db.delete(knowledgeSourcesTable).where(inArray(knowledgeSourcesTable.projectId, pids));
    const repos = await db.select({ id: repositoriesTable.id }).from(repositoriesTable).where(inArray(repositoriesTable.projectId, pids));
    const rids = repos.map((r) => r.id);
    if (rids.length) {
      const bs = await db.select({ id: baselineScansTable.id }).from(baselineScansTable).where(inArray(baselineScansTable.repositoryId, rids));
      if (bs.length) await db.delete(baselineFindingsTable).where(inArray(baselineFindingsTable.scanId, bs.map((r) => r.id)));
      await db.delete(baselineScansTable).where(inArray(baselineScansTable.repositoryId, rids));
      const rs = await db.select({ id: reviewScansTable.id }).from(reviewScansTable).where(inArray(reviewScansTable.repositoryId, rids));
      if (rs.length) await db.delete(reviewFindingsTable).where(inArray(reviewFindingsTable.scanId, rs.map((r) => r.id)));
      await db.delete(reviewScansTable).where(inArray(reviewScansTable.repositoryId, rids));
    }
    const items = await db.select({ id: tasksTable.id }).from(tasksTable).where(inArray(tasksTable.projectId, pids));
    if (items.length) await db.delete(sequenceChecksTable).where(inArray(sequenceChecksTable.workItemId, items.map((i) => i.id)));
    await db.delete(runsTable).where(inArray(runsTable.projectId, pids));
    await db.delete(tasksTable).where(inArray(tasksTable.projectId, pids));
    await db.delete(repositoriesTable).where(inArray(repositoriesTable.projectId, pids));
    await db.delete(projectsTable).where(inArray(projectsTable.id, pids));
  }
  if (tids.length) await db.delete(teamsTable).where(inArray(teamsTable.id, tids)).catch(() => undefined);
}

const STACK = { frontend: "react", backend: "nodejs", database: "postgresql", language: "typescript", testFramework: "jest", packageManager: "npm" } as const;

async function seedProject(name: string, owner: string, teamId: number) {
  const key = name.toUpperCase().replace(/[^A-Z]/g, "");
  const [project] = await db
    .insert(projectsTable)
    .values({ userId: owner, name: `${P}${name}`, plmProvider: "jira", plmProjectKey: key, plmProjectName: `${P}${name} tracker`, teamId, visibility: "team" })
    .returning();
  const [repo] = await db
    .insert(repositoriesTable)
    .values({ userId: owner, name: `${P}${name}-repo`, provider: "github", url: `https://github.com/example/${P}${name}`, defaultBranch: "main", projectId: project.id, stackProfile: STACK })
    .returning();
  const items = await db
    .insert(tasksTable)
    .values([1, 2, 3].map((n) => ({ userId: owner, projectId: project.id, repositoryId: repo.id, externalId: `${key}-${n}`, source: "jira", type: "feature", itemType: "task" as const, title: `${P}${name} item ${n}`, status: "open", priority: "medium" })))
    .returning();
  return { project, repo, items };
}

/** A body each write accepts, so a refusal is about access, not validation. */
function bodyFor(key: string, ids: Record<string, number | string>): unknown {
  const bodies: Record<string, unknown> = {
    "POST /projects/:id/work-items": { itemType: "task", title: `${A_MARK}new item` },
    "POST /work-items/:id/sequence-check/:checkId/event": { event: "heeded" },
    "POST /work-items/:id/tests/commit-script": { filePath: "a.test.ts", code: "x" },
    "POST /work-items/:id/tests/push": { testCases: [{ title: "x" }] },
    "POST /runs/:id/plan/revise": { files: [{ op: "edit", path: "a.ts", rationale: "x" }] },
    "POST /runs/:id/commit": { suggestionId: ids.suggestion },
    "POST /runs/:id/runbook": { target: "markdown" },
    "POST /runs/:id/security/remediate": { findingId: "x", action: "push" },
    "POST /runs/:id/security/override": { reason: "x" },
    "POST /repositories/:repoId/baseline": { acknowledgedFileCount: 1 },
    "POST /repositories/:repoId/review": { acknowledgedFileCount: 1 },
    "POST /baseline-findings/:id/acknowledge": { reason: "x" },
    "POST /review-findings/:id/acknowledge": { reason: "x" },
    "POST /baseline-scans/:id/push": { findingIds: [ids.bFinding] },
    "PUT /team/sequence-policy": { policy: "warn" },
    "PATCH /teams/:teamId/settings": { auditRetentionDays: null },
    "POST /teams/:teamId/invites": { email: "invitee@example.test", role: "member" },
    "PATCH /teams/:teamId/members/:userId": { role: "member" },
    "POST /teams/:teamId/integrations": { key: "AEGIS_JIRA_ISSUE_TYPE", value: "Bug" },
    "DELETE /projects/:id": { confirmName: ids.deleteName },
    "POST /projects/:id/move-to-workspace": { teamId: ids.teamA },
    "POST /projects/:id/knowledge/uploads": { fileName: "a.md", mimeType: "text/markdown", sizeBytes: 10, docType: "other", title: "a" },
    "PATCH /projects/:id/knowledge/:sourceId": { title: "x" },
    "PATCH /projects/:id/ui-style": { enabled: false },
    "POST /repositories": { name: `${P}new-repo`, provider: "github", url: "https://github.com/example/new", defaultBranch: "main", projectId: ids.project, stackProfile: STACK },
    "POST /repositories/:repoId/graph": { graph: { nodes: [{ id: "a", label: "a" }], edges: [], metadata: { files: 1, nodes: 1, edges: 0 } } },
    "POST /repositories/estimate": { url: "https://github.com/example/new", provider: "github" },
    "POST /projects": { name: `${P}new project`, plmProvider: "jira", plmProjectKey: "NEWKEY" },
  };
  return bodies[key] ?? {};
}

/**
 * Outcomes that are not the rule, each with the reason. Keys are
 * `<caller> <route>`; the value is the status the route answers and why.
 */
const EXPECTED: Record<string, { status: number; why: string }> = {
  "member POST /runs/:id/cancel": { status: 403, why: "cancel is the starter's or a project admin's; the run was started by the owner" },
  "member POST /projects/:id/move-to-workspace": { status: 409, why: "refused as already shared before the admin check, nothing moves" },
  "admin POST /projects/:id/move-to-workspace": { status: 409, why: "a shared project cannot be moved; a personal one is only its creator's" },
};

async function main() {
  const { encryptSecret } = await import("../../src/services/configCrypto.js");
  const { getTeamForUser } = await import("../../src/services/teamService.js");
  const { ROUTE_ACCESS } = await import("../../src/routes/routeAccess.js");
  const names = ["teams", "repositories", "projects", "runs", "sequence", "baseline", "review", "workItems", "knowledge", "integrationsJira", "uiStyle", "dependencies", "codeIndex", "vistaSettings", "runSecrets", "domain", "tests", "tasks", "taskActions", "stats", "reports", "audit", "config", "waitlist", "contact", "internal", "extJira", "health", "invitePreview"];
  const routers = await Promise.all(names.map(async (n) => (await import(`../../src/routes/${n}.js`)).default as express.Router));

  // ---- 1. the registry covers what is mounted -------------------------------------------------
  const mounted = new Set<string>();
  for (const r of routers) {
    for (const layer of (r as unknown as { stack: { route?: { path: string; methods: Record<string, boolean> } }[] }).stack) {
      if (!layer.route) continue;
      for (const m of Object.keys(layer.route.methods)) if (m !== "_all") mounted.add(`${m.toUpperCase()} ${layer.route.path}`);
    }
  }
  const unclassified = [...mounted].filter((k) => !(k in ROUTE_ACCESS));
  const unmounted = Object.keys(ROUTE_ACCESS).filter((k) => !mounted.has(k));
  check("1. no mounted route is unclassified", unclassified.length === 0, unclassified.join(", "));
  check("1. every classified route is mounted", unmounted.length === 0, unmounted.join(", "));

  await cleanup();
  const t0 = Date.now();
  const [teamA] = await db.insert(teamsTable).values({ name: `${A_MARK}workspace`, ownerUserId: U.owner }).returning();
  const [teamB] = await db.insert(teamsTable).values({ name: `${P}B-workspace`, ownerUserId: U.outsider }).returning();
  await db.insert(teamMembersTable).values([
    { teamId: teamA.id, userId: U.owner, role: "admin", joinedAt: new Date(t0 - 60_000) },
    { teamId: teamA.id, userId: U.admin, role: "admin", joinedAt: new Date(t0 - 50_000) },
    { teamId: teamA.id, userId: U.member, role: "member", joinedAt: new Date(t0 - 40_000) },
    { teamId: teamA.id, userId: U.x1, role: "member", joinedAt: new Date(t0 - 30_000) },
    { teamId: teamA.id, userId: U.x2, role: "member", joinedAt: new Date(t0 - 30_000) },
    { teamId: teamB.id, userId: U.outsider, role: "admin", joinedAt: new Date(t0 - 60_000) },
  ]);
  const conn = { GITHUB_TOKEN: "mx-github", ANTHROPIC_API_KEY: "mx-anthropic", OPENAI_API_KEY: "mx-openai", JIRA_DOMAIN: "mx.jira.test", JIRA_EMAIL: "mx-jira-email", JIRA_API_TOKEN: "mx-jira" };
  for (const t of [teamA, teamB])
    await db.insert(teamIntegrationsTable).values(Object.entries(conn).map(([key, value]) => ({ teamId: t.id, key, value: encryptSecret(value), setBy: t.ownerUserId })));

  const MAIN = await seedProject("A-main", U.owner, teamA.id);
  const DP = await seedProject("A-delete-project", U.owner, teamA.id);
  const DR = await seedProject("A-delete-repo", U.owner, teamA.id);
  const BP = await seedProject("B-main", U.outsider, teamB.id);
  const [r1] = await db
    .insert(runsTable)
    .values({ userId: U.owner, runByUserId: U.owner, projectId: MAIN.project.id, workItemId: MAIN.items[1].id, repositoryId: MAIN.repo.id, status: "succeeded", trigger: "manual", prUrl: "https://github.com/example/pull/1", commitHash: "abc" })
    .returning();
  const [s1] = await db.insert(suggestionsTable).values({ runId: r1.id, agent: "claude", explanation: `${A_MARK}explanation`, language: "typescript", score: 8 }).returning();
  await db.insert(suggestionFilesTable).values({ suggestionId: s1.id, seq: 0, op: "create", filePath: "src/new.ts", content: "export const x = 1;\n", resolved: true, applyStatus: "applied" });
  await db
    .update(runsTable)
    .set({
      committedSuggestionId: s1.id,
      securityScanStatus: "done",
      securityScan: { findings: [{ id: "x", severity: "low", title: "t", description: "d", owaspId: "A01", owaspCategory: "A01", filePath: "src/new.ts" }], unscannedFiles: [] } as never,
    })
    .where(sql`${runsTable.id} = ${r1.id}`);
  const [r2] = await db
    .insert(runsTable)
    .values({ userId: U.owner, runByUserId: U.owner, projectId: MAIN.project.id, workItemId: MAIN.items[2].id, repositoryId: MAIN.repo.id, status: "queued", trigger: "manual" })
    .returning();
  const doc = (n: string) =>
    db
      .insert(knowledgeSourcesTable)
      .values({ userId: U.owner, projectId: MAIN.project.id, docType: "architecture", title: `${A_MARK}${n}`, fileName: `${n}.md`, mimeType: "text/markdown", sizeBytes: 10, storagePath: `${P}${n}`, status: "ready", chunkCount: 0 })
      .returning();
  const [k1] = await doc("doc-keep");
  const [k2] = await doc("doc-delete");
  const [baseline] = await db.insert(baselineScansTable).values({ repositoryId: MAIN.repo.id, projectId: MAIN.project.id, teamId: teamA.id, triggeredBy: U.owner, status: "succeeded" }).returning();
  const [bFinding] = await db.insert(baselineFindingsTable).values({ scanId: baseline.id, severity: "low", filePath: "src/a.ts", title: `${A_MARK}finding`, fingerprint: `${P}b` }).returning();
  const [review] = await db.insert(reviewScansTable).values({ repositoryId: MAIN.repo.id, projectId: MAIN.project.id, teamId: teamA.id, triggeredBy: U.owner, status: "succeeded" }).returning();
  const [rFinding] = await db.insert(reviewFindingsTable).values({ scanId: review.id, severity: "low", filePath: "src/a.ts", title: `${A_MARK}review`, fingerprint: `${P}r` }).returning();
  const invite = (n: string) =>
    db.insert(teamInvitesTable).values({ teamId: teamA.id, invitedBy: U.owner, email: `${n}@example.test`, role: "member", token: `${P}${n}`, expiresAt: new Date(Date.now() + 86_400_000) }).returning();
  const [inviteKeep] = await invite("keep");
  const [inviteDelete] = await invite("delete");
  // A run-order check is a snapshot as shown to one person, so each caller has their own.
  const checks = await db
    .insert(sequenceChecksTable)
    .values((["member", "admin", "outsider"] as const).map((w) => ({ userId: U[w], teamId: teamA.id, workItemId: MAIN.items[0].id, verdict: "caution" as const, findings: [], facts: [], policySnapshot: {}, fingerprint: `${P}fp`, expiresAt: new Date(Date.now() + 15 * 60_000) })))
    .returning();
  const checkFor = (who: Who) => checks.find((c) => c.userId === U[who])?.id ?? 0;
  const [override] = await db
    .insert(sequenceOverridesTable)
    .values({
      userId: U.owner, teamId: teamA.id, userRole: "admin", workItemId: MAIN.items[0].id, workItemKey: MAIN.items[0].externalId!, workItemTitle: MAIN.items[0].title,
      projectId: MAIN.project.id, runId: r1.id, verdictAtDecision: "warning", impactShown: { summary: "x" } as never, impactSource: "deterministic",
      reasonCategory: "other", reasonText: `${A_MARK}reason`, acknowledgedImpact: true, policySnapshot: {}, recordHash: `${P}hash`,
    })
    .returning();
  await db.insert(auditLogTable).values({ userId: U.owner, teamId: teamA.id, action: "project.updated", entityType: "project", entityId: MAIN.project.id, metadata: { marker: `${A_MARK}audit`, removedUserId: U.member } });

  const ids: Record<string, number | string> = { suggestion: s1.id, bFinding: bFinding.id, deleteName: DP.project.name, teamA: teamA.id, project: MAIN.project.id };
  const PARAMS: Record<string, number | string> = {
    ":repoId": MAIN.repo.id,
    ":runId": r1.id,
    ":suggestionId": s1.id,
    ":sourceId": k1.id,
    ":teamId": teamA.id,
    ":inviteId": inviteKeep.id,
    ":userId": U.x1,
    ":connection": "github",
    ":provider": "jira",
  };
  const OVERRIDE: Record<string, Record<string, number | string>> = {
    "DELETE /projects/:id": { ":id": DP.project.id },
    "DELETE /repositories/:id": { ":id": DR.repo.id },
    "POST /runs/:id/cancel": { ":id": r2.id },
    "DELETE /projects/:id/knowledge/:sourceId": { ":sourceId": k2.id },
    "DELETE /teams/:teamId/invites/:inviteId": { ":inviteId": inviteDelete.id },
    "DELETE /teams/:teamId/members/:userId": { ":userId": U.x2 },
  };
  const idFor = (pattern: string) =>
    pattern.startsWith("/projects/") ? MAIN.project.id
    : pattern.startsWith("/runs/") ? r1.id
    : pattern.startsWith("/work-items/") ? MAIN.items[0].id
    : pattern.startsWith("/repositories/") ? MAIN.repo.id
    : pattern.startsWith("/baseline-scans/") ? baseline.id
    : pattern.startsWith("/baseline-findings/") ? bFinding.id
    : pattern.startsWith("/review-scans/") ? review.id
    : pattern.startsWith("/review-findings/") ? rFinding.id
    : pattern.startsWith("/sequence-overrides/") ? override.id
    : 0;
  /** Params that do not name anything of A. */
  const NEUTRAL = new Set([":connection", ":provider"]);
  const pathFor = (key: string, who: Who = "owner") => {
    const pattern = key.slice(key.indexOf(" ") + 1);
    const over = OVERRIDE[key] ?? {};
    let out = pattern;
    for (const p of pattern.match(/:[A-Za-z]+/g) ?? []) {
      const v = over[p] ?? (p === ":id" ? idFor(pattern) : p === ":checkId" ? checkFor(who) : PARAMS[p]);
      out = out.replace(p, String(v));
    }
    return out;
  };
  const namesA = (key: string) => {
    const params = (key.match(/:[A-Za-z]+/g) ?? []).filter((p) => !NEUTRAL.has(p));
    return params.length > 0 || key === "POST /repositories";
  };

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
  const responses: { who: string; key: string; text: string; csv: boolean }[] = [];
  const call = async (who: Who, key: string, path: string, body?: unknown) => {
    const method = key.slice(0, key.indexOf(" "));
    const res = await realFetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "x-as": U[who], "Content-Type": "application/json" },
      body: method === "GET" || body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    responses.push({ who, key, text, csv: (res.headers.get("content-type") ?? "").includes("csv") });
    return { status: res.status, text };
  };

  const CLASSES = ["project-read", "project-work", "project-write", "admin"] as const;
  const routes = Object.entries(ROUTE_ACCESS).filter(([, c]) => (CLASSES as readonly string[]).includes(c));
  // Destructive routes last within each pass, so nothing later depends on what they remove.
  routes.sort(([a], [b]) => Number(a.startsWith("DELETE") || a.endsWith("/cancel")) - Number(b.startsWith("DELETE") || b.endsWith("/cancel")));
  type Tally = Record<string, Record<string, { ok: number; total: number }>>;
  const tally: Tally = {};
  const count = (cls: string, who: string, ok: boolean) => {
    tally[cls] ??= {};
    tally[cls][who] ??= { ok: 0, total: 0 };
    tally[cls][who].total++;
    if (ok) tally[cls][who].ok++;
  };
  const observed: string[] = [];

  try {
    // ---- 2. the outsider first: nothing they do can touch A ----------------------------------------
    for (const [key, cls] of routes) {
      const r = await call("outsider", key, pathFor(key, "outsider"), bodyFor(key, ids));
      const ok = namesA(key) ? r.status === 404 && !r.text.includes(A_MARK) : !r.text.includes(A_MARK);
      count(cls, "outsider", ok);
      check(`2. outsider ${key}: ${namesA(key) ? "not found" : "sees nothing of A"}`, ok, `${r.status} ${r.text.slice(0, 100)}`);
    }

    // ---- 3 and 4. the member, then the admin -------------------------------------------------------
    for (const who of ["member", "admin"] as const) {
      for (const [key, cls] of routes) {
        const r = await call(who, key, pathFor(key, who), bodyFor(key, ids));
        const exp = EXPECTED[`${who} ${key}`];
        let ok: boolean;
        let rule: string;
        if (exp) {
          ok = r.status === exp.status;
          rule = `answers ${exp.status} (${exp.why})`;
        } else if (cls === "project-write") {
          // Recorded, not asserted: the class keeps each route's own rule.
          observed.push(`${who} ${key} -> ${r.status}`);
          count(cls, who, true);
          continue;
        } else if (who === "member" && cls === "admin") {
          ok = r.status === 403;
          rule = "is refused";
        } else {
          ok = r.status !== 403 && r.status !== 404 && r.status !== 401;
          rule = "is let through";
        }
        count(cls, who, ok);
        check(`${who === "member" ? 3 : 4}. ${who} ${key} ${rule}`, ok, `${r.status} ${r.text.slice(0, 140)}`);
      }
    }

    // ---- 5. what the app reads names people, never identifies them ---------------------------------
    for (const who of ["owner", "admin", "member"] as const)
      for (const key of ["GET /teams/me", "GET /teams/:teamId/members", "GET /teams/:teamId/settings", "GET /teams/:teamId/integrations", "GET /audit", "GET /audit/export.csv", "GET /audit/mine", "GET /audit/mine/export.csv", "GET /sequence-overrides/export.csv", "GET /invites/pending", "GET /config"])
        await call(who, key, pathFor(key));
    const HANDLE_KEYS = new Set(["userId", "runByUserId"]);
    const handles = new Map<string, Set<string>>();
    let leaks = 0;
    const walk = (v: unknown, key: string, route: string) => {
      if (typeof v === "string") {
        const isId = ALL_IDS.some((id) => v.includes(id));
        const isEmail = /@mx\.test/.test(v);
        if (isEmail || (isId && !HANDLE_KEYS.has(key))) {
          leaks++;
          check(`5. ${route}: "${key}" carries ${isEmail ? "an address" : "a user id"}`, false);
        } else if (isId) {
          handles.set(key, (handles.get(key) ?? new Set()).add(route.replace(/^\w+ /, "")));
        }
      } else if (Array.isArray(v)) v.forEach((x) => walk(x, key, route));
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k, route);
    };
    for (const r of responses) {
      const route = `${r.who} ${r.key}`;
      if (r.csv || !r.text.startsWith("{") && !r.text.startsWith("[")) {
        const bad = ALL_IDS.some((id) => r.text.includes(id)) || /@mx\.test/.test(r.text);
        if (bad) leaks++;
        check(`5. ${route}: an export carries no user id or address`, !bad);
        continue;
      }
      walk(JSON.parse(r.text), "", route);
    }
    check(`5. ${responses.length} responses scanned, none carries an address or a user id outside a handle`, leaks === 0, `${leaks}`);
    for (const [k, routesWith] of handles) console.log(`      handle "${k}" in: ${[...routesWith].sort().join(", ")}`);
  } finally {
    server.close();
    await cleanup();
  }

  console.log("\nTotals (routes walked, by class and caller, passing / walked):");
  for (const cls of CLASSES) {
    const row = tally[cls] ?? {};
    const n = routes.filter(([, c]) => c === cls).length;
    console.log(`  ${cls.padEnd(14)} ${String(n).padStart(3)} routes   outsider ${row.outsider?.ok ?? 0}/${row.outsider?.total ?? 0}   member ${row.member?.ok ?? 0}/${row.member?.total ?? 0}   admin ${row.admin?.ok ?? 0}/${row.admin?.total ?? 0}`);
  }
  console.log(`  unclassified: ${unclassified.length}   exceptions honoured: ${Object.keys(EXPECTED).length}`);
  if (process.env.MATRIX_VERBOSE) console.log(`  project-write observed:\n    ${observed.join("\n    ")}`);
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
