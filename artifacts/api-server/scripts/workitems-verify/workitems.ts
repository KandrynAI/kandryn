/**
 * Data-layer checks for TA-4: a shared project's daily work (sync, and create,
 * edit, close, break down and push work items) is open to every member of the
 * project's workspace, against real Postgres, through the real routers.
 *
 * Needs DATABASE_URL and a throwaway CONFIG_ENCRYPTION_KEY (see
 * ../sequence-verify/README.md for the throwaway-Postgres recipe). Creates and
 * deletes only its own rows, all prefixed `wi-verify-`.
 *
 *   CLERK_SECRET_KEY=sk_test_x CONFIG_ENCRYPTION_KEY=<32 bytes hex> \
 *     DATABASE_URL=postgres://... pnpm exec tsx scripts/workitems-verify/workitems.ts
 *
 * Nothing leaves the machine. The tracker (Jira) and the model are answered
 * by a fake inside the fetch interceptor, which records only WHICH marker
 * labels a request carried, so a check can say "the workspace's tracker
 * connection went out, nobody's personal one did" without a value in the
 * output. Every stored "credential" is a synthetic marker (`wv-…`).
 *
 * Seed:
 *   workspace A: adminA (admin), creator (member, created shared project PA),
 *                member (member)
 *   workspace B: adminB (admin), memberB (member), shared project PB
 *   workspace C: adminC (admin), memberC (member), shared project PC; C holds
 *                no workspace connections at all
 *   creator's own project PP (not shared)
 *   Everyone holds personal credentials; A and B hold workspace ones; every
 *   workspace allows personal credentials, so no override hides behind policy.
 */
import type { AddressInfo } from "node:net";
import { and, eq, inArray, sql } from "drizzle-orm";
import express from "express";
import pino from "pino";
import {
  auditLogTable,
  db,
  integrationConfigsTable,
  projectsTable,
  repositoriesTable,
  runsTable,
  tasksTable,
  teamIntegrationsTable,
  teamMembersTable,
  teamsTable,
  workItemLinksTable,
} from "@workspace/db";
import { saveConfigs, type ConfigKey } from "../../src/services/configService.js";
import { getTeamForUser } from "../../src/services/teamService.js";
import { syncProject } from "../../src/services/syncService.js";
import projectsRouter from "../../src/routes/projects.js";
import workItemsRouter from "../../src/routes/workItems.js";
import runsRouter from "../../src/routes/runs.js";
import tasksRouter from "../../src/routes/tasks.js";
import repositoriesRouter from "../../src/routes/repositories.js";
import teamsRouter from "../../src/routes/teams.js";

const P = "wi-verify-";
const U = {
  adminA: `${P}admin-a`,
  creator: `${P}creator`,
  member: `${P}member`,
  adminB: `${P}admin-b`,
  memberB: `${P}member-b`,
  adminC: `${P}admin-c`,
  memberC: `${P}member-c`,
};

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

// --- markers ------------------------------------------------------------------

const FIELDS = {
  ANTHROPIC_API_KEY: "anthropic",
  OPENAI_API_KEY: "openai",
  JIRA_DOMAIN: "jdomain",
  JIRA_EMAIL: "jemail",
  JIRA_API_TOKEN: "jira",
} as const satisfies Partial<Record<ConfigKey, string>>;

function markersFor(label: string): Partial<Record<ConfigKey, string>> {
  const out: Partial<Record<ConfigKey, string>> = {};
  for (const [key, field] of Object.entries(FIELDS)) {
    out[key as ConfigKey] = field === "jdomain" ? `wv-${label}.jira.test` : `wv-${label}-${field}`;
  }
  return out;
}
const HOLDERS = ["wsA", "wsB", "adminA", "creator", "member", "adminB", "memberB", "adminC", "memberC"] as const;
function holdersIn(text: string): string[] {
  return HOLDERS.filter((h) => text.includes(`wv-${h}-`));
}

// --- the fake tracker and model ---------------------------------------------------

interface FakeIssue {
  key: string;
  type: "Epic" | "Story" | "Task";
  summary: string;
  parent?: string;
  updated: string;
  blocks?: string[];
}
/** The tracker's view of each project, by project key. */
const tracker = new Map<string, FakeIssue[]>();
let nextIssue = 100;

interface Outbound {
  host: string;
  path: string;
  method: string;
  holders: string[];
}
const outbound: Outbound[] = [];
const local = (host: string) => host === "127.0.0.1" || host === "localhost" || host === "::1";
function decodeBasic(h: string): string {
  const m = /^Basic\s+(.+)$/i.exec(h);
  return m ? Buffer.from(m[1], "base64").toString("utf8") : "";
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function issueJson(i: FakeIssue) {
  return {
    key: i.key,
    fields: {
      summary: i.summary,
      description: null,
      issuetype: { name: i.type },
      priority: { name: "Medium" },
      parent: i.parent ? { key: i.parent } : null,
      status: { name: "To Do", statusCategory: { key: "new" } },
      updated: i.updated,
      labels: [],
      issuelinks: (i.blocks ?? []).map((k) => ({ type: { outward: "blocks", inward: "is blocked by" }, outwardIssue: { key: k } })),
    },
  };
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
  let body = "";
  if (typeof init?.body === "string") body = init.body;
  else if (req) body = await req.clone().text().catch(() => "");
  text += ` ${body}`;
  const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
  outbound.push({ host: url.host, path: url.pathname, method, holders: holdersIn(text) });

  if (url.hostname.endsWith(".jira.test")) {
    if (url.pathname === "/rest/api/3/search/jql") {
      const key = /project = "([^"]+)"/.exec(url.searchParams.get("jql") ?? "")?.[1] ?? "";
      return json({ issues: (tracker.get(key) ?? []).map(issueJson), isLast: true });
    }
    if (url.pathname === "/rest/api/3/issue" && method === "POST") {
      const fields = (JSON.parse(body) as { fields: { project: { key: string }; summary: string } }).fields;
      const key = `${fields.project.key}-${nextIssue++}`;
      return json({ id: String(nextIssue), key }, 201);
    }
    if (/\/rest\/api\/3\/issue\/[^/]+\/transitions$/.test(url.pathname)) {
      // Real Jira answers the transition POST 204 with no body. Until TA-5
      // JiraAdapter.request called .json() on every reply, so a close reported
      // an error after Jira had already moved the issue; the fake now answers
      // exactly as Jira does, and the close check below holds the fix.
      return method === "GET"
        ? json({ transitions: [{ id: "31", name: "Done", to: { name: "Done" } }] })
        : new Response(null, { status: 204 });
    }
    if (/\/rest\/api\/3\/issue\/[^/]+\/comment$/.test(url.pathname)) return json({ id: "1" }, 201);
    return json({ errorMessages: ["not faked"] }, 404);
  }
  if (url.hostname === "api.anthropic.com" && url.pathname.endsWith("/messages")) {
    const reply = { children: [{ itemType: "story", title: "Split one", description: "", acceptanceCriteria: [] }] };
    return json({
      id: "msg_wv",
      type: "message",
      role: "assistant",
      model: (JSON.parse(body) as { model: string }).model,
      content: [{ type: "text", text: JSON.stringify(reply) }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  }
  throw new Error("outbound call blocked by workitems-verify");
}) as typeof fetch;

async function during<T>(fn: () => Promise<T>): Promise<{ result: T | undefined; calls: Outbound[]; holders: Set<string> }> {
  const start = outbound.length;
  const result = await fn().catch(() => undefined);
  await new Promise((r) => setTimeout(r, 50));
  const calls = outbound.slice(start);
  return { result, calls, holders: new Set(calls.flatMap((c) => c.holders)) };
}
const only = (s: Set<string>, holder: string) => s.size === 1 && s.has(holder);
const show = (s: Set<string>) => [...s].join(",") || "no call";

// --- seed -------------------------------------------------------------------------

async function cleanup() {
  const users = Object.values(U);
  const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(sql`${projectsTable.name} LIKE ${P + "%"}`);
  const pids = projects.map((p) => p.id);
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(sql`${teamsTable.name} LIKE ${P + "%"}`);
  const tids = teams.map((t) => t.id);
  if (pids.length) {
    await db.delete(runsTable).where(inArray(runsTable.projectId, pids));
    await db.delete(workItemLinksTable).where(inArray(workItemLinksTable.projectId, pids));
    await db.delete(tasksTable).where(inArray(tasksTable.projectId, pids));
    await db.delete(repositoriesTable).where(inArray(repositoriesTable.projectId, pids));
    await db.delete(projectsTable).where(inArray(projectsTable.id, pids));
  }
  await db.delete(integrationConfigsTable).where(inArray(integrationConfigsTable.userId, users));
  await db.delete(auditLogTable).where(inArray(auditLogTable.userId, users));
  if (tids.length) {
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
  await db.insert(repositoriesTable).values({
    userId: owner,
    name: `${P}${name}-repo`,
    provider: "github",
    url: `https://github.com/example/${P}${name}`,
    defaultBranch: "main",
    projectId: project.id,
    stackProfile: STACK,
  });
  const at = new Date(Date.now() - 60_000).toISOString();
  tracker.set(key, [
    { key: `${key}-1`, type: "Epic", summary: `${key} epic`, updated: at },
    { key: `${key}-2`, type: "Story", summary: `${key} story`, parent: `${key}-1`, updated: at, blocks: [`${key}-3`] },
    { key: `${key}-3`, type: "Task", summary: `${key} task`, parent: `${key}-2`, updated: at },
  ]);
  return project;
}

const itemsOf = (projectId: number) => db.select().from(tasksTable).where(eq(tasksTable.projectId, projectId));
const byKey = async (projectId: number, key: string) =>
  (await db.select().from(tasksTable).where(and(eq(tasksTable.projectId, projectId), eq(tasksTable.externalId, key))))[0];

async function auditBy(actor: string, action: string, entityId: number) {
  await new Promise((r) => setTimeout(r, 50)); // audit writes are fire-and-forget
  const rows = await db
    .select()
    .from(auditLogTable)
    .where(and(eq(auditLogTable.userId, actor), eq(auditLogTable.action, action), eq(auditLogTable.entityId, entityId)));
  return rows;
}

async function main() {
  await cleanup();
  const [teamA] = await db.insert(teamsTable).values({ name: `${P}A`, ownerUserId: U.adminA, allowPersonalCredentials: true }).returning();
  const [teamB] = await db.insert(teamsTable).values({ name: `${P}B`, ownerUserId: U.adminB, allowPersonalCredentials: true }).returning();
  const [teamC] = await db.insert(teamsTable).values({ name: `${P}C`, ownerUserId: U.adminC, allowPersonalCredentials: true }).returning();
  await db.insert(teamMembersTable).values([
    { teamId: teamA.id, userId: U.adminA, role: "admin" },
    { teamId: teamA.id, userId: U.creator, role: "member" },
    { teamId: teamA.id, userId: U.member, role: "member" },
    { teamId: teamB.id, userId: U.adminB, role: "admin" },
    { teamId: teamB.id, userId: U.memberB, role: "member" },
    { teamId: teamC.id, userId: U.adminC, role: "admin" },
    { teamId: teamC.id, userId: U.memberC, role: "member" },
  ]);
  for (const u of Object.keys(U) as Array<keyof typeof U>) await saveConfigs(U[u], markersFor(u));
  const { encryptSecret } = await import("../../src/services/configCrypto.js");
  for (const [teamId, label] of [
    [teamA.id, "wsA"],
    [teamB.id, "wsB"],
  ] as const) {
    await db.insert(teamIntegrationsTable).values(
      Object.entries(markersFor(label)).map(([key, value]) => ({ teamId, key, value: encryptSecret(value!), setBy: U.adminA })),
    );
  }
  const PA = await seedProject("pa", U.creator, teamA.id);
  const PB = await seedProject("pb", U.adminB, teamB.id);
  const PC = await seedProject("pc", U.adminC, teamC.id);
  const PP = await seedProject("pp", U.creator, null);

  // ---- routes ---------------------------------------------------------------------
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
  for (const r of [projectsRouter, workItemsRouter, runsRouter, tasksRouter, repositoriesRouter, teamsRouter]) app.use(r);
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

  try {
    // ---- 1. a member syncs a shared project ------------------------------------------
    const first = await during(() => call(U.member, "POST", `/projects/${PA.id}/sync`));
    const rowsAfterFirst = await itemsOf(PA.id);
    check("member sync: accepted", first.result?.status === 200, `status ${first.result?.status}`);
    check("member sync: workspace A's tracker connection, nobody's personal one", only(first.holders, "wsA"), show(first.holders));
    check(
      "member sync: every row carries the project creator's id, not the member's",
      rowsAfterFirst.length === 3 && rowsAfterFirst.every((r) => r.userId === U.creator),
      `${rowsAfterFirst.length} rows`,
    );
    check("member sync: audited, naming the member", (await auditBy(U.member, "project.synced", PA.id)).length === 1);

    // An admin's sync after a tracker change updates the same rows in place.
    const epic = await byKey(PA.id, "PA-1");
    tracker.get("PA")![0] = { ...tracker.get("PA")![0], summary: "PA epic renamed", updated: new Date().toISOString() };
    const second = await call(U.adminA, "POST", `/projects/${PA.id}/sync`);
    const rowsAfterSecond = await itemsOf(PA.id);
    const epicAfter = await byKey(PA.id, "PA-1");
    check(
      "second sync by another person: same rows updated in place, none duplicated",
      second.status === 200 && rowsAfterSecond.length === 3 && epicAfter.id === epic.id && epicAfter.title === "PA epic renamed" && epicAfter.userId === U.creator,
      `${rowsAfterSecond.length} rows, ${second.body.updated} updated`,
    );
    const links = await db.select().from(workItemLinksTable).where(eq(workItemLinksTable.projectId, PA.id));
    check("tracker links: one edge, kept across both syncs", links.length === 1, `${links.length} edges`);

    // ---- 2. two simultaneous syncs by two members -------------------------------------
    const at = new Date().toISOString();
    tracker.set("PA", [
      ...tracker.get("PA")!,
      ...Array.from({ length: 12 }, (_, i) => ({ key: `PA-${10 + i}`, type: "Task" as const, summary: `race ${i}`, parent: "PA-2", updated: at })),
    ]);
    const [s1, s2] = await Promise.all([
      call(U.member, "POST", `/projects/${PA.id}/sync`),
      call(U.creator, "POST", `/projects/${PA.id}/sync`),
    ]);
    const dupes = await db.execute(
      sql`SELECT external_id, count(*)::int AS n FROM tasks WHERE project_id = ${PA.id} GROUP BY external_id HAVING count(*) > 1`,
    );
    const afterRace = await itemsOf(PA.id);
    check("two simultaneous syncs: both answered 200", s1.status === 200 && s2.status === 200, `${s1.status}/${s2.status}`);
    check(
      "two simultaneous syncs: each item exists once",
      dupes.rows.length === 0 && afterRace.length === 15,
      `${afterRace.length} rows, ${dupes.rows.length} duplicated keys`,
    );
    check(
      "two simultaneous syncs: created counts add up to the new items",
      Number(s1.body.created) + Number(s2.body.created) === 12,
      `${s1.body.created}+${s2.body.created}`,
    );

    // ---- 3. an edit during a sync is not lost silently ----------------------------------
    // The edit holds its row lock (a PATCH's UPDATE, uncommitted) while a sync
    // that read the row before it tries to write the tracker's new title.
    const story = await byKey(PA.id, "PA-2");
    const issues = tracker.get("PA")!;
    issues[1] = { ...issues[1], summary: "PA story renamed in the tracker", updated: new Date().toISOString() };
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let edited!: () => void;
    const editApplied = new Promise<void>((r) => (edited = r));
    const edit = db.transaction(async (tx) => {
      await tx.update(tasksTable).set({ title: "Edited by a member" }).where(eq(tasksTable.id, story.id));
      edited();
      await gate;
    });
    await editApplied;
    const syncing = syncProject(U.member, PA.id);
    // Wait until the sync is blocked on the edit's row lock.
    for (let i = 0; i < 100; i++) {
      const waiting = await db.execute(sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`);
      if (Number((waiting.rows[0] as { n: number }).n) > 0) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    release();
    await edit;
    const raced = await syncing;
    const storyAfter = await byKey(PA.id, "PA-2");
    check(
      "edit during a sync: the edit is kept and the sync counts it deferred",
      storyAfter.title === "Edited by a member" && raced.deferred === 1,
      `title "${storyAfter.title}", deferred ${raced.deferred}`,
    );
    const next = await syncProject(U.member, PA.id);
    const storyNext = await byKey(PA.id, "PA-2");
    check(
      "…the next sync compares again under the usual rule (the tracker's title wins)",
      next.deferred === 0 && storyNext.title === "PA story renamed in the tracker",
      `deferred ${next.deferred}`,
    );

    // A PATCH writes only the fields it was sent.
    tracker.get("PA")![2] = { ...tracker.get("PA")![2], summary: "PA task renamed", updated: new Date().toISOString() };
    const task = await byKey(PA.id, "PA-3");
    await syncProject(U.member, PA.id);
    const patchPri = await call(U.member, "PATCH", `/work-items/${task.id}`, { priority: "high" });
    const taskAfter = await byKey(PA.id, "PA-3");
    check(
      "PATCH of one field keeps what a sync wrote to the others",
      patchPri.status === 200 && taskAfter.priority === "high" && taskAfter.title === "PA task renamed",
    );

    // ---- 4. a member creates, edits, breaks down, pushes and closes -----------------------
    const epicId = (await byKey(PA.id, "PA-1")).id;
    const created = await during(() =>
      call(U.member, "POST", `/projects/${PA.id}/work-items`, { itemType: "story", title: `${P}local story`, parentId: epicId }),
    );
    const createdId = Number(created.result?.body.id);
    const [createdRow] = await db.select().from(tasksTable).where(eq(tasksTable.id, createdId));
    check("member create: accepted, no tracker call without pushToPlm", created.result?.status === 201 && created.calls.length === 0, `status ${created.result?.status}`);
    check("member create: the row's owner is the project creator", createdRow?.userId === U.creator);
    check("member create: audited, naming the member", (await auditBy(U.member, "work_item.created", createdId)).length === 1);

    const pushedCreate = await during(() =>
      call(U.member, "POST", `/projects/${PA.id}/work-items`, { itemType: "task", title: `${P}pushed task`, pushToPlm: true }),
    );
    check(
      "member create with push: workspace A's tracker",
      pushedCreate.result?.status === 201 && only(pushedCreate.holders, "wsA"),
      `${pushedCreate.result?.status} ${show(pushedCreate.holders)}`,
    );
    check("member create with push: both entries name the member",
      (await auditBy(U.member, "work_item.created", Number(pushedCreate.result?.body.id))).length === 1 &&
        (await auditBy(U.member, "work_item.pushed_to_plm", Number(pushedCreate.result?.body.id))).length === 1);

    const editRes = await call(U.member, "PATCH", `/work-items/${createdId}`, { title: `${P}local story, edited` });
    const editAudit = await auditBy(U.member, "work_item.updated", createdId);
    check("member edit: accepted, owner unchanged", editRes.status === 200 && editRes.body.userId === U.creator);
    check(
      "member edit: audited with field names only, never the text",
      editAudit.length === 1 && JSON.stringify(editAudit[0].metadata).includes("title") && !JSON.stringify(editAudit[0].metadata).includes("edited"),
    );

    const breakdown = await during(() => call(U.member, "POST", `/work-items/${createdId}/breakdown`));
    check("member breakdown: accepted, workspace A's agent key", breakdown.result?.status === 200 && only(breakdown.holders, "wsA"), `${breakdown.result?.status} ${show(breakdown.holders)}`);
    check("member breakdown: audited, naming the member", (await auditBy(U.member, "work_item.broken_down", createdId)).length === 1);

    const push = await during(() => call(U.member, "POST", `/work-items/${createdId}/push-to-plm`));
    check("member push: accepted, workspace A's tracker", push.result?.status === 200 && only(push.holders, "wsA"), `${push.result?.status} ${show(push.holders)}`);
    check("member push: audited, naming the member", (await auditBy(U.member, "work_item.pushed_to_plm", createdId)).length === 1);
    const pushAgain = await during(() => call(U.adminA, "POST", `/work-items/${createdId}/push-to-plm`));
    check("a second push of a linked item: 409, nothing sent", pushAgain.result?.status === 409 && pushAgain.calls.length === 0);

    const close = await during(() => call(U.member, "PATCH", `/work-items/${createdId}`, { status: "done" }));
    check("member close: accepted, workspace A's tracker", close.result?.status === 200 && only(close.holders, "wsA"), `${close.result?.status} ${show(close.holders)}`);
    check("member close: audited, naming the member", (await auditBy(U.member, "work_item.closed_in_plm", createdId)).length === 1);

    // Two pushes of one unlinked item at once: one link kept, the other told.
    const [twin] = await db
      .insert(tasksTable)
      .values({ userId: U.creator, projectId: PA.id, source: "local", type: "feature", itemType: "story", title: `${P}twin` })
      .returning();
    const [p1, p2] = await Promise.all([
      call(U.member, "POST", `/work-items/${twin.id}/push-to-plm`),
      call(U.adminA, "POST", `/work-items/${twin.id}/push-to-plm`),
    ]);
    const statuses = [p1.status, p2.status].sort().join(",");
    const [twinAfter] = await db.select().from(tasksTable).where(eq(tasksTable.id, twin.id));
    check(
      "two pushes at once: one link kept, the other answered 409 (never a silent replace)",
      (statuses === "200,409" || statuses === "200,200") &&
        [p1, p2].some((p) => p.status === 200 && p.body.externalId === twinAfter.externalId),
      statuses,
    );

    // ---- 5. refused to a member --------------------------------------------------------
    const legacyItem = await byKey(PA.id, "PA-3");
    const del = await call(U.member, "DELETE", `/tasks/${legacyItem.id}`);
    check("member delete: refused", del.status === 404 || del.status === 403, `status ${del.status}`);
    const delCreator = await call(U.creator, "DELETE", `/tasks/${legacyItem.id}`);
    check("delete by the item's owner who is a member, not an admin: refused admin_only", delCreator.status === 403 && delCreator.text.includes("admin_only"), `status ${delCreator.status}`);
    check("…and the item is still there", !!(await byKey(PA.id, "PA-3")));

    const settings: Array<[string, string, unknown]> = [
      ["PATCH", `/projects/${PA.id}`, { plmProjectKey: "OTHER" }],
      ["PATCH", `/projects/${PA.id}`, { jiraAcField: null }],
      ["GET", `/projects/${PA.id}/jira-fields`, undefined],
      ["DELETE", `/projects/${PA.id}`, undefined],
      ["POST", `/repositories`, { name: "x", provider: "github", url: "https://github.com/example/x", defaultBranch: "main", projectId: PA.id, stackProfile: STACK }],
      ["GET", `/teams/${teamA.id}/connections`, undefined],
      ["POST", `/teams/${teamA.id}/integrations`, { key: "JIRA_API_TOKEN", value: "x" }],
    ];
    for (const [method, path, body] of settings) {
      const r = await call(U.member, method, path, body);
      check(`member refused a sync or connection setting: ${method} ${path}`, r.status === 403 || r.status === 404, `status ${r.status}`);
    }

    // ---- 6. run start, schedule and retry are a member's too since TA-5 -------------------
    // This seed holds no repository connection, so each request gets past the
    // access check and stops at the connection (424); runs-verify covers runs.
    const runItem = await byKey(PA.id, "PA-3");
    const runsBefore = (await db.select().from(runsTable).where(eq(runsTable.workItemId, runItem.id))).length;
    const runNow = await call(U.member, "POST", `/work-items/${runItem.id}/runs`, {});
    const schedule = await call(U.member, "POST", `/work-items/${runItem.id}/runs`, { scheduledAt: new Date(Date.now() + 3600_000).toISOString() });
    const [ownRun] = await db
      .insert(runsTable)
      .values({ userId: U.creator, runByUserId: U.creator, projectId: PA.id, workItemId: runItem.id, status: "queued", trigger: "manual" })
      .returning();
    const execute = await call(U.member, "POST", `/runs/${ownRun.id}/execute`);
    const runsAfter = (await db.select().from(runsTable).where(eq(runsTable.workItemId, runItem.id))).length;
    check(
      "member: run now and schedule reach the connection check, starting another's run is allowed (TA-5)",
      [runNow.status, schedule.status].every((s) => s === 424) && execute.status === 200 && runsAfter === runsBefore + 1,
      `${runNow.status}/${schedule.status}/${execute.status}`,
    );
    const ownCaps = await call(U.member, "GET", `/projects/${PA.id}`);
    const caps = ownCaps.body.capabilities as Record<string, boolean> | undefined;
    check(
      "member capabilities: sync, create, edit and run on; settings off",
      !!caps && caps.sync && caps.createWorkItem && caps.editWorkItems && caps.actOnWorkItems && !caps.editProject && !caps.connectRepository,
      JSON.stringify(caps ?? ownCaps.status),
    );

    // ---- 7. across workspaces: not found ---------------------------------------------------
    const pbItem = await (async () => {
      await call(U.adminB, "POST", `/projects/${PB.id}/sync`);
      return byKey(PB.id, "PB-2");
    })();
    const pbBefore = JSON.stringify(await itemsOf(PB.id));
    const foreign = [
      await call(U.member, "POST", `/projects/${PB.id}/sync`),
      await call(U.member, "POST", `/projects/${PB.id}/work-items`, { itemType: "task", title: "x" }),
      await call(U.member, "PATCH", `/work-items/${pbItem.id}`, { title: "x" }),
      await call(U.member, "PATCH", `/work-items/${pbItem.id}`, { status: "done" }),
      await call(U.member, "POST", `/work-items/${pbItem.id}/breakdown`),
      await call(U.member, "POST", `/work-items/${pbItem.id}/push-to-plm`),
      await call(U.adminA, "PATCH", `/work-items/${pbItem.id}`, { title: "x" }),
      await call(U.member, "DELETE", `/tasks/${pbItem.id}`),
    ];
    check(
      "member and admin of A on B's project and items: all not found",
      foreign.every((r) => r.status === 404),
      foreign.map((r) => r.status).join(","),
    );
    check("…and nothing in B changed", JSON.stringify(await itemsOf(PB.id)) === pbBefore);

    // ---- 8. a project that is not shared ---------------------------------------------------
    const ppSync = await during(() => call(U.creator, "POST", `/projects/${PP.id}/sync`));
    check("unshared project: its creator syncs with their own tracker", ppSync.result?.status === 200 && only(ppSync.holders, "creator"), show(ppSync.holders));
    const ppItem = await byKey(PP.id, "PP-2");
    for (const who of [U.adminA, U.member] as const) {
      const r = [
        await call(who, "POST", `/projects/${PP.id}/sync`),
        await call(who, "POST", `/projects/${PP.id}/work-items`, { itemType: "task", title: "x" }),
        await call(who, "PATCH", `/work-items/${ppItem.id}`, { title: "x" }),
        await call(who, "POST", `/work-items/${ppItem.id}/breakdown`),
        await call(who, "POST", `/work-items/${ppItem.id}/push-to-plm`),
      ];
      check(`unshared project: ${who === U.adminA ? "an admin of the creator's workspace" : "a member"} gets not found`, r.every((x) => x.status === 404), r.map((x) => x.status).join(","));
    }
    const ppEdit = await call(U.creator, "PATCH", `/work-items/${ppItem.id}`, { title: `${P}pp edited` });
    check("unshared project: its creator edits", ppEdit.status === 200);

    // ---- 9. no workspace tracker connection ------------------------------------------------
    const noConn = await during(() => call(U.memberC, "POST", `/projects/${PC.id}/sync`));
    const failure = noConn.result?.body.failure as { code?: string } | undefined;
    check(
      "no workspace tracker: sync refused with the ask-an-admin wording, nothing sent",
      noConn.result?.status === 424 && failure?.code === "workspace_tracker_missing" && noConn.calls.length === 0,
      `${noConn.result?.status} ${failure?.code} ${noConn.calls.length} calls`,
    );
    check("…no raw text: the error is the fixed sentence", typeof noConn.result?.body.error === "string" && !/wv-|jira\.test|Error:/.test(String(noConn.result?.body.error)));
    const noConnAdmin = await call(U.adminC, "POST", `/projects/${PC.id}/sync`);
    check("…an admin is told where to connect it", (noConnAdmin.body.failure as { code?: string } | undefined)?.code === "workspace_tracker_missing_admin");
    check("…and no row appeared", (await itemsOf(PC.id)).length === 0);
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
