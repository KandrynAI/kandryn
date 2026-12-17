/**
 * Data-layer checks for TA-3: whose credentials a project's outbound work
 * spends, against real Postgres, through the real services and routers.
 *
 * Needs DATABASE_URL and a throwaway CONFIG_ENCRYPTION_KEY (see
 * ../sequence-verify/README.md for the throwaway-Postgres recipe). Creates and
 * deletes only its own rows, all prefixed `cred-verify-`.
 *
 *   CLERK_SECRET_KEY=sk_test_x CONFIG_ENCRYPTION_KEY=<32 bytes b64> \
 *     DATABASE_URL=postgres://... pnpm exec tsx scripts/credentials-verify/credentials.ts
 *
 * Every stored "credential" here is a synthetic marker (`cv-…`), never a real
 * secret. Outbound requests are intercepted before they leave the machine and
 * recorded only as WHICH marker labels they carried, so a check can say "the
 * workspace's token went out, nobody's personal one did" without a value in
 * the output.
 *
 * Seed:
 *   workspace A: adminA (admin), creator (member, created project PA), both (member)
 *   workspace B: adminB (admin), both (member, joined later, so ACTIVE in B)
 *   workspace C: adminC (admin, created project PC), holds no connections
 *   creator's own project PP (not shared)
 *   Everyone holds personal credentials; A and B hold workspace ones; every
 *   workspace allows personal credentials, so no override could hide behind
 *   the policy.
 */
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { eq, inArray, sql } from "drizzle-orm";
import express from "express";
import pino from "pino";
import {
  db,
  domainExtractionsTable,
  integrationConfigsTable,
  projectsTable,
  repositoriesTable,
  runsTable,
  suggestionsTable,
  tasksTable,
  teamIntegrationsTable,
  teamMembersTable,
  teamsTable,
  uiStyleProfilesTable,
  auditLogTable,
} from "@workspace/db";
import { saveConfigs, type ConfigKey } from "../../src/services/configService.js";
import { getTeamForUser } from "../../src/services/teamService.js";
import { loadCredentialProject, resolveProjectCredential } from "../../src/services/projectCredentials.js";
import { createPlmWorkItem, type PlmWriteProject } from "../../src/services/plmWrite.js";
import { dispatchQueuedIndexes } from "../../src/services/graphifyService.js";
import { runExtraction as runDomainExtraction } from "../../src/services/domainExtractService.js";
import { runExtraction as runUiStyleExtraction } from "../../src/services/uiStyleService.js";
import { executeRun } from "../../src/services/runService.js";
import { isWorkspaceAdmin } from "../../src/services/settingsAccess.js";
import projectsRouter from "../../src/routes/projects.js";
import repositoriesRouter from "../../src/routes/repositories.js";
import knowledgeRouter from "../../src/routes/knowledge.js";
import uiStyleRouter from "../../src/routes/uiStyle.js";
import domainRouter from "../../src/routes/domain.js";
import workItemsRouter from "../../src/routes/workItems.js";
import runsRouter from "../../src/routes/runs.js";
import teamsRouter from "../../src/routes/teams.js";

const P = "cred-verify-";
const U = {
  adminA: `${P}admin-a`,
  creator: `${P}creator`,
  both: `${P}both`,
  adminB: `${P}admin-b`,
  adminC: `${P}admin-c`,
};

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

// --- markers ------------------------------------------------------------------
// One per holder and field. A label (`wsA`, `creator`) names the holder; the
// value is `cv-<label>-<field>`, so any request carrying it can be traced back.

const FIELDS = {
  ANTHROPIC_API_KEY: "anthropic",
  OPENAI_API_KEY: "openai",
  GITHUB_TOKEN: "github",
  JIRA_DOMAIN: "jdomain",
  JIRA_EMAIL: "jemail",
  JIRA_API_TOKEN: "jira",
  CONFLUENCE_DOMAIN: "cdomain",
  CONFLUENCE_EMAIL: "cemail",
  CONFLUENCE_API_TOKEN: "confluence",
  CONFLUENCE_SPACE_KEY: "cspace",
} as const satisfies Partial<Record<ConfigKey, string>>;

function markersFor(label: string): Partial<Record<ConfigKey, string>> {
  const out: Partial<Record<ConfigKey, string>> = {};
  for (const [key, field] of Object.entries(FIELDS)) {
    // Jira's domain must be a host the tracker code will call.
    out[key as ConfigKey] = field === "jdomain" ? `cv-${label}.jira.test` : `cv-${label}-${field}`;
  }
  return out;
}
const HOLDERS = ["wsA", "wsB", "adminA", "creator", "both", "adminB", "adminC"] as const;

/** Which holders' markers a piece of text carries. */
function holdersIn(text: string): string[] {
  return HOLDERS.filter((h) => text.includes(`cv-${h}-`) || text.includes(`cv-${h}.`));
}

// --- outbound recorder ----------------------------------------------------------
// Nothing leaves the machine. Each non-local request is recorded as its host
// and the holders whose markers it carried (headers, decoded basic auth, body).

interface Outbound {
  host: string;
  holders: string[];
}
const outbound: Outbound[] = [];
const local = (host: string) => host === "127.0.0.1" || host === "localhost" || host === "::1";
function decodeBasic(h: string): string {
  const m = /^Basic\s+(.+)$/i.exec(h);
  return m ? Buffer.from(m[1], "base64").toString("utf8") : "";
}
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const req = input instanceof Request ? input : null;
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (local(url.hostname)) return realFetch(input, init);
  const headers = new Headers(init?.headers ?? req?.headers);
  let text = url.href;
  headers.forEach((v) => {
    text += ` ${v} ${decodeBasic(v)}`;
  });
  if (typeof init?.body === "string") text += ` ${init.body}`;
  else if (req) text += ` ${await req.clone().text().catch(() => "")}`;
  outbound.push({ host: url.host, holders: holdersIn(text) });
  throw new Error("outbound call blocked by credentials-verify");
}) as typeof fetch;
for (const mod of [http, https]) {
  const real = mod.request.bind(mod) as (...a: unknown[]) => http.ClientRequest;
  (mod as { request: unknown }).request = (...args: unknown[]) => {
    const first = args[0] as string | URL | { hostname?: string; host?: string; headers?: Record<string, unknown> };
    const host =
      typeof first === "string" ? new URL(first).hostname : first instanceof URL ? first.hostname : (first.hostname ?? first.host ?? "");
    if (!local(String(host))) {
      const hdrs = typeof first === "object" && !(first instanceof URL) ? JSON.stringify(first.headers ?? {}) : "";
      outbound.push({ host: String(host), holders: holdersIn(hdrs) });
    }
    return real(...args);
  };
}
/** The holders seen on outbound calls made while `fn` ran. */
async function during(fn: () => Promise<unknown>): Promise<{ calls: Outbound[]; holders: Set<string> }> {
  const start = outbound.length;
  await fn().catch(() => undefined);
  // Fire-and-forget work inside a service settles on the next turns.
  await new Promise((r) => setTimeout(r, 50));
  const calls = outbound.slice(start);
  return { calls, holders: new Set(calls.flatMap((c) => c.holders)) };
}
const only = (s: Set<string>, holder: string) => s.size === 1 && s.has(holder);

// --- seed -------------------------------------------------------------------------

async function cleanup() {
  const users = Object.values(U);
  const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(sql`${projectsTable.name} LIKE ${P + "%"}`);
  const pids = projects.map((p) => p.id);
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(sql`${teamsTable.name} LIKE ${P + "%"}`);
  const tids = teams.map((t) => t.id);
  if (pids.length) {
    await db.delete(runsTable).where(inArray(runsTable.projectId, pids));
    await db.delete(domainExtractionsTable).where(inArray(domainExtractionsTable.projectId, pids));
    await db.delete(uiStyleProfilesTable).where(inArray(uiStyleProfilesTable.projectId, pids));
    await db.delete(tasksTable).where(inArray(tasksTable.projectId, pids));
    await db.delete(repositoriesTable).where(inArray(repositoriesTable.projectId, pids));
    await db.delete(projectsTable).where(inArray(projectsTable.id, pids));
  }
  await db.delete(integrationConfigsTable).where(inArray(integrationConfigsTable.userId, users));
  if (tids.length) {
    // Audit rows hold a workspace delete (0065), so they go first.
    await db.delete(auditLogTable).where(inArray(auditLogTable.teamId, tids));
    await db.delete(teamsTable).where(inArray(teamsTable.id, tids));
  }
}

const STACK = {
  frontend: "react",
  backend: "nodejs",
  database: "postgresql",
  language: "typescript",
  testFramework: "jest",
  packageManager: "npm",
} as const;

async function seedProject(name: string, owner: string, teamId: number | null) {
  const [project] = await db
    .insert(projectsTable)
    .values({
      userId: owner,
      name: `${P}${name}`,
      plmProvider: "jira",
      plmProjectKey: `${name.toUpperCase()}`,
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
      title: `${P}${name} epic`,
      itemType: "epic",
      description: "A standing rule for the verify suite.",
    })
    .returning();
  return { project, repo, item };
}

async function main() {
  await cleanup();
  const [teamA] = await db.insert(teamsTable).values({ name: `${P}A`, ownerUserId: U.adminA, allowPersonalCredentials: true }).returning();
  const [teamB] = await db.insert(teamsTable).values({ name: `${P}B`, ownerUserId: U.adminB, allowPersonalCredentials: true }).returning();
  const [teamC] = await db.insert(teamsTable).values({ name: `${P}C`, ownerUserId: U.adminC, allowPersonalCredentials: true }).returning();
  const t0 = Date.now();
  await db.insert(teamMembersTable).values([
    { teamId: teamA.id, userId: U.adminA, role: "admin", joinedAt: new Date(t0 - 50_000) },
    { teamId: teamA.id, userId: U.creator, role: "member", joinedAt: new Date(t0 - 40_000) },
    { teamId: teamA.id, userId: U.both, role: "member", joinedAt: new Date(t0 - 30_000) },
    { teamId: teamB.id, userId: U.adminB, role: "admin", joinedAt: new Date(t0 - 50_000) },
    { teamId: teamB.id, userId: U.both, role: "member", joinedAt: new Date(t0 - 10_000) },
    { teamId: teamC.id, userId: U.adminC, role: "admin", joinedAt: new Date(t0 - 50_000) },
  ]);
  check("seed: `both` is active in B", (await getTeamForUser(U.both))?.team.id === teamB.id);

  // Personal credentials for everyone (admin of A included).
  for (const u of ["adminA", "creator", "both", "adminB", "adminC"] as const) await saveConfigs(U[u], markersFor(u));
  // Workspace credentials for A and B; C holds none.
  for (const [teamId, label] of [
    [teamA.id, "wsA"],
    [teamB.id, "wsB"],
  ] as const) {
    const entries = Object.entries(markersFor(label));
    const { encryptSecret } = await import("../../src/services/configCrypto.js");
    await db.insert(teamIntegrationsTable).values(
      entries.map(([key, value]) => ({ teamId, key, value: encryptSecret(value!), setBy: U.adminA })),
    );
  }

  const A = await seedProject("pa", U.creator, teamA.id);
  const C = await seedProject("pc", U.adminC, teamC.id);
  const PP = await seedProject("pp", U.creator, null);
  const projA = (await loadCredentialProject(A.project.id))!;
  const projC = (await loadCredentialProject(C.project.id))!;
  const projP = (await loadCredentialProject(PP.project.id))!;

  // ---- 1. the resolver ----------------------------------------------------------
  const holderOf = (v: string | undefined) => holdersIn(v ?? "").join(",") || "none";
  for (const actor of [U.creator, U.both, U.adminA, null]) {
    const who = actor ?? "background";
    const model = await resolveProjectCredential(projA, { kind: "model" }, actor ? { userId: actor } : null);
    const repo = await resolveProjectCredential(projA, { kind: "repository", provider: "github", write: true }, actor ? { userId: actor } : null);
    const tracker = await resolveProjectCredential(projA, { kind: "tracker" }, actor ? { userId: actor } : null);
    const docs = await resolveProjectCredential(projA, { kind: "documentation", target: "confluence" }, actor ? { userId: actor } : null);
    check(
      `shared project, actor ${who}: every kind resolves to workspace A`,
      holderOf(model.anthropic) === "wsA" &&
        holderOf(model.openai) === "wsA" &&
        holderOf(repo.githubToken) === "wsA" &&
        holderOf(tracker.jira?.token) === "wsA" &&
        holderOf(docs.confluence?.token) === "wsA" &&
        !model.refusal && !repo.refusal && !tracker.refusal && !docs.refusal,
      `${holderOf(model.anthropic)}/${holderOf(repo.githubToken)}/${holderOf(tracker.jira?.token)}/${holderOf(docs.confluence?.token)}`,
    );
  }
  const asBoth = await resolveProjectCredential(projA, { kind: "repository", provider: "github" }, { userId: U.both });
  check("person in A and B, active in B, on A's project: A's credentials, never B's", holderOf(asBoth.githubToken) === "wsA");

  const pReads = async () => JSON.stringify(await db.select().from(integrationConfigsTable).where(inArray(integrationConfigsTable.userId, Object.values(U))));
  const personalBefore = await pReads();
  const cModel = await resolveProjectCredential(projC, { kind: "model" }, { userId: U.adminC });
  const cRepo = await resolveProjectCredential(projC, { kind: "repository", provider: "github" }, { userId: U.adminC });
  const cTracker = await resolveProjectCredential(projC, { kind: "tracker" }, null);
  const cDocs = await resolveProjectCredential(projC, { kind: "documentation", target: "confluence" }, null);
  check(
    "workspace with no connection: every kind refused, no credential handed back",
    !!cModel.refusal && !!cRepo.refusal && !!cTracker.refusal && !!cDocs.refusal &&
      !cModel.anthropic && !cModel.openai && !cRepo.githubToken && !cTracker.jira && !cDocs.confluence,
  );
  check("…the admin is told where to connect it", cModel.refusal?.code === "workspace_model_missing_admin");
  check("…background work gets the member wording", cTracker.refusal?.code === "workspace_tracker_missing");
  check("…and no personal credential row changed", (await pReads()) === personalBefore);

  const pModel = await resolveProjectCredential(projP, { kind: "model" }, { userId: U.creator });
  const pRepo = await resolveProjectCredential(projP, { kind: "repository", provider: "github" }, { userId: U.creator });
  const pTracker = await resolveProjectCredential(projP, { kind: "tracker" }, null);
  check(
    "project that is not shared: the creator's own credentials",
    holderOf(pModel.anthropic) === "creator" && holderOf(pRepo.githubToken) === "creator" && holderOf(pTracker.jira?.token) === "creator",
  );

  // ---- 2. the 3c paths and background work, by what actually went out ---------------
  process.env.GRAPHIFY_SERVICE_URL = "https://graphify.cv.test";
  process.env.GRAPHIFY_SERVICE_SECRET = "cv-service-secret";
  await db.update(repositoriesTable).set({ graphStatus: "queued", graphStartedAt: new Date() }).where(eq(repositoriesTable.id, A.repo.id));
  const index = await during(() => dispatchQueuedIndexes());
  check("index rebuild (queued, no actor): workspace A's token", only(index.holders, "wsA"), [...index.holders].join(",") || "no call");

  // A's handoff was refused by the recorder, so A went back to the queue; settle it.
  await db.update(repositoriesTable).set({ graphStatus: "idle" }).where(eq(repositoriesTable.id, A.repo.id));
  await db.update(repositoriesTable).set({ graphStatus: "queued", graphStartedAt: new Date() }).where(eq(repositoriesTable.id, C.repo.id));
  const indexC = await during(() => dispatchQueuedIndexes());
  const [repoC] = await db.select().from(repositoriesTable).where(eq(repositoriesTable.id, C.repo.id));
  check(
    "index rebuild with no workspace token: nothing sent, row failed in words",
    indexC.calls.length === 0 && repoC.graphStatus === "failed" && (repoC.graphError ?? "").startsWith("workspace_repository_missing"),
    `${indexC.calls.length} calls, ${repoC.graphStatus}`,
  );

  const [extraction] = await db
    .insert(domainExtractionsTable)
    .values({ userId: U.creator, projectId: A.project.id, triggeredBy: U.adminA, status: "extracting" })
    .returning();
  const domain = await during(() => runDomainExtraction(extraction));
  check("domain extraction: workspace A's agent key", only(domain.holders, "wsA"), [...domain.holders].join(",") || "no call");

  const [profile] = await db.insert(uiStyleProfilesTable).values({ userId: U.creator, projectId: A.project.id, repositoryId: A.repo.id, status: "extracting" }).returning();
  const ui = await during(() => runUiStyleExtraction(profile));
  check("UI style extraction: workspace A's repository token", only(ui.holders, "wsA"), [...ui.holders].join(",") || "no call");

  const writeProject = { ...projA, plmProvider: "jira", plmProjectKey: "PA" } as PlmWriteProject;
  const write = await during(() => createPlmWorkItem(writeProject, { itemType: "task", title: "x" }, { userId: U.both }));
  check("tracker write by a person active in B: workspace A's tracker", only(write.holders, "wsA"), [...write.holders].join(",") || "no call");

  const [scheduled] = await db
    .insert(runsTable)
    .values({
      userId: U.creator,
      runByUserId: U.creator,
      projectId: A.project.id,
      workItemId: A.item.id,
      repositoryId: A.repo.id,
      status: "queued",
      trigger: "scheduled",
      autoCommit: true,
    })
    .returning();
  const run = await during(() => executeRun(scheduled.id));
  check("scheduled auto-commit run: workspace A's credentials only", only(run.holders, "wsA"), [...run.holders].join(",") || "no call");

  const [scheduledC] = await db
    .insert(runsTable)
    .values({ userId: U.adminC, runByUserId: U.adminC, projectId: C.project.id, workItemId: C.item.id, repositoryId: C.repo.id, status: "queued", trigger: "scheduled" })
    .returning();
  const runC = await during(() => executeRun(scheduledC.id));
  const [afterC] = await db.select().from(runsTable).where(eq(runsTable.id, scheduledC.id));
  check("scheduled run with no workspace connection: fails before any call", runC.calls.length === 0 && afterC.status === "failed");

  // ---- 3. routes -------------------------------------------------------------------
  const logLines: string[] = [];
  const log = pino({ level: "debug" }, { write: (s: string) => void logLines.push(s) });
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
  for (const r of [projectsRouter, repositoriesRouter, knowledgeRouter, uiStyleRouter, domainRouter, workItemsRouter, runsRouter, teamsRouter]) app.use(r);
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
    return { status: res.status, text: await res.text() };
  };

  try {
    // Work-item close: the route is still the item owner's (TA-4), and must
    // spend the project's workspace tracker, not the owner's own.
    const close = await during(() => call(U.creator, "PATCH", `/work-items/${A.item.id}`, { status: "done" }));
    check("work-item close by its creator: workspace A's tracker", only(close.holders, "wsA"), [...close.holders].join(",") || "no call");

    // Settings routes: member refused with the admin-only copy, admin accepted.
    const settings: Array<[string, string, unknown]> = [
      ["PATCH", `/projects/${A.project.id}`, { name: `${P}pa` }],
      ["PATCH", `/repositories/${A.repo.id}`, { name: `${P}pa-repo` }],
      ["PATCH", `/projects/${A.project.id}/ui-style`, { enabled: true }],
      ["POST", `/projects/${A.project.id}/domain/extract`, {}],
      ["POST", `/projects/${A.project.id}/knowledge/uploads`, { fileName: "a.md", mimeType: "text/markdown", sizeBytes: 10, docType: "other", title: "a" }],
      ["GET", `/teams/${teamA.id}/connections`, undefined],
      ["POST", `/teams/${teamA.id}/connections/notion/move`, {}],
      ["POST", `/repositories`, { name: "x", provider: "github", url: "https://github.com/example/x", defaultBranch: "main", projectId: A.project.id, stackProfile: STACK }],
    ];
    for (const [method, path, body] of settings) {
      const asCreator = await call(U.creator, method, path, body);
      check(`member (the project's creator) refused: ${method} ${path}`, asCreator.status === 403 && asCreator.text.includes("admin_only"), `status ${asCreator.status}`);
    }
    const asOther = await call(U.adminB, "PATCH", `/projects/${A.project.id}`, { name: `${P}pa` });
    check("admin of another workspace: 404, not 403", asOther.status === 404);
    const adminPatch = await call(U.adminA, "PATCH", `/projects/${A.project.id}`, { name: `${P}pa` });
    check("admin of the project's workspace: PATCH project accepted", adminPatch.status === 200, `status ${adminPatch.status}`);
    const adminRepo = await call(U.adminA, "PATCH", `/repositories/${A.repo.id}`, { name: `${P}pa-repo` });
    check("admin: PATCH repository accepted", adminRepo.status === 200, `status ${adminRepo.status}`);
    const adminUi = await call(U.adminA, "PATCH", `/projects/${A.project.id}/ui-style`, { enabled: true });
    check("admin: ui-style write gets past the admin check", adminUi.status !== 403, `status ${adminUi.status}`);
    check("isWorkspaceAdmin reads the given workspace, not the active one", (await isWorkspaceAdmin(U.both, teamA.id)) === false && (await isWorkspaceAdmin(U.adminA, teamA.id)) === true);
    const unsharedEdit = await call(U.creator, "PATCH", `/projects/${PP.project.id}`, { name: `${P}pp` });
    check("creator of a project that is not shared: still edits it", unsharedEdit.status === 200, `status ${unsharedEdit.status}`);

    // Connections list: names, flags and counts only.
    const list = await call(U.adminA, "GET", `/teams/${teamA.id}/connections`);
    check("connections list: admin gets it, no value in it", list.status === 200 && holdersIn(list.text).length === 0 && !list.text.includes("enc:v1:"));
    const listC = await call(U.adminC, "GET", `/teams/${teamC.id}/connections`);
    const rows = (JSON.parse(listC.text) as { connections: unknown }).connections as Array<{ connection: string; present: boolean; canMoveOwn: boolean; neededBy: number | null }>;
    const gh = rows.find((r) => r.connection === "github");
    check("workspace C: github missing, needed by 1 project, admin may move their own", gh?.present === false && gh.neededBy === 1 && gh.canMoveOwn === true);

    // Move: admin only; copies the ciphertext; the value is in no response or log.
    const memberMove = await call(U.both, "POST", `/teams/${teamA.id}/connections/github/move`, {});
    check("move: a member is refused", memberMove.status === 403);
    const exists = await call(U.adminA, "POST", `/teams/${teamA.id}/connections/github/move`, {});
    check("move: refused when the workspace already has it", exists.status === 409);
    logLines.length = 0;
    const stdout: string[] = [];
    const realWrite = process.stdout.write.bind(process.stdout);
    (process.stdout as { write: unknown }).write = (chunk: unknown, ...rest: unknown[]) => {
      stdout.push(String(chunk));
      return (realWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
    };
    const moved = await call(U.adminC, "POST", `/teams/${teamC.id}/connections/github/move`, {});
    await new Promise((r) => setTimeout(r, 50)); // the audit write is fire-and-forget
    (process.stdout as { write: unknown }).write = realWrite;
    const [own] = await db
      .select()
      .from(integrationConfigsTable)
      .where(sql`${integrationConfigsTable.userId} = ${U.adminC} AND ${integrationConfigsTable.key} = 'GITHUB_TOKEN'`);
    const [copied] = await db
      .select()
      .from(teamIntegrationsTable)
      .where(sql`${teamIntegrationsTable.teamId} = ${teamC.id} AND ${teamIntegrationsTable.key} = 'GITHUB_TOKEN'`);
    check("move: admin accepted", moved.status === 200, `status ${moved.status}`);
    check("move: the stored ciphertext is copied as is, personal copy kept", !!copied && !!own && copied.value === own.value && copied.value.startsWith("enc:v1:"));
    check(
      "move: no value or ciphertext in the response, the request log or stdout",
      holdersIn(moved.text + logLines.join("") + stdout.join("")).length === 0 &&
        !(moved.text + logLines.join("") + stdout.join("")).includes(own?.value ?? "\u0000"),
    );
    const [movedAudit] = await db
      .select()
      .from(auditLogTable)
      .where(sql`${auditLogTable.teamId} = ${teamC.id} AND ${auditLogTable.action} = 'team_credential.moved'`);
    check("move: audited with key names only", !!movedAudit && holdersIn(JSON.stringify(movedAudit)).length === 0 && JSON.stringify(movedAudit.metadata).includes("GITHUB_TOKEN"));
    const afterMove = await resolveProjectCredential(projC, { kind: "repository", provider: "github" }, null);
    check("after the move workspace C's project resolves (to the moved token)", !afterMove.refusal && holderOf(afterMove.githubToken) === "adminC");

    // Runbook push: a missing documentation connection is refused up front.
    const [suggestion] = await db
      .insert(suggestionsTable)
      .values({ runId: scheduled.id, agent: "claude", explanation: `${P}x`, language: "ts" })
      .returning();
    await db
      .update(runsTable)
      .set({ status: "succeeded", committedSuggestionId: suggestion.id, runbookStatus: null })
      .where(eq(runsTable.id, scheduled.id));
    await db.delete(teamIntegrationsTable).where(sql`${teamIntegrationsTable.teamId} = ${teamA.id} AND ${teamIntegrationsTable.key} LIKE 'CONFLUENCE_%'`);
    let runbook = { status: 0, text: "" };
    const docsRefused = await during(async () => {
      runbook = await call(U.creator, "POST", `/runs/${scheduled.id}/runbook`, { target: "confluence" });
    });
    check(
      "runbook to Confluence with no workspace Confluence (creator holds one): refused, nothing sent",
      runbook.status === 424 && runbook.text.includes("workspace_documentation_missing") && docsRefused.calls.length === 0,
      `status ${runbook.status}`,
    );
  } finally {
    server.close();
  }

  console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} FAILED`}`);
}

main()
  .catch((err) => {
    console.error(err);
    failures++;
  })
  .finally(async () => {
    await cleanup().catch(() => undefined);
    process.exit(failures === 0 ? 0 : 1);
  });
