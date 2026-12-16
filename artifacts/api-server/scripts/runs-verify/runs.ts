/**
 * Data-layer checks for TA-5: the delivery work on a run is open to every
 * member of a shared project's workspace, against real Postgres, through the
 * real routers. Policies (second approver, security override, run order) and
 * cancel hold exactly as before; two people acting at once never lose or
 * double an action.
 *
 * Needs DATABASE_URL, 0067 applied, and a throwaway CONFIG_ENCRYPTION_KEY (see
 * ../sequence-verify/README.md for the throwaway-Postgres recipe). Creates and
 * deletes only its own rows, all prefixed `rv-verify-`.
 *
 *   CLERK_SECRET_KEY=sk_test_x CONFIG_ENCRYPTION_KEY=<32 bytes hex> \
 *     DATABASE_URL=postgres://... pnpm exec tsx scripts/runs-verify/runs.ts
 *
 * A placeholder mail key is set below when none is, so the run emails are
 * built and handed to the fake mail service.
 *
 * Nothing leaves the machine. The repository host, the tracker, the model,
 * Clerk (names and email addresses) and the mail service are answered by a fake
 * inside the fetch interceptor, which records only WHICH marker labels a
 * request carried. Every stored "credential" is a synthetic marker (`rv-…`).
 *
 * Seed:
 *   workspace A: adminA (admin), creator (member, created shared project PA),
 *                starter (member), other (member)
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
  changePlansTable,
  db,
  integrationConfigsTable,
  projectsTable,
  repositoriesTable,
  runActionClaimsTable,
  runEventsTable,
  runsTable,
  sequenceChecksTable,
  sequenceOverridesTable,
  suggestionFilesTable,
  suggestionsTable,
  tasksTable,
  teamIntegrationsTable,
  teamMembersTable,
  teamsTable,
  workItemLinksTable,
} from "@workspace/db";
import type { ConfigKey } from "../../src/services/configService.js";
// The services and routers are imported inside main(), after the fake fetch
// below is installed: the Clerk and GitHub clients take a reference to fetch
// when their modules load, and would otherwise go around the fake.

process.env.RESEND_API_KEY ??= "re_rv_placeholder";

const P = "rv-verify-";
const U = {
  adminA: `${P}admin-a`,
  creator: `${P}creator`,
  starter: `${P}starter`,
  other: `${P}other`,
  adminB: `${P}admin-b`,
  memberB: `${P}member-b`,
  adminC: `${P}admin-c`,
  memberC: `${P}member-c`,
};
type Who = keyof typeof U;
const NAMES: Record<Who, [string, string]> = {
  adminA: ["Ada", "Admin"],
  creator: ["Cy", "Creator"],
  starter: ["Sam", "Starter"],
  other: ["Olu", "Other"],
  adminB: ["Bea", "Admin"],
  memberB: ["Ben", "Member"],
  adminC: ["Cal", "Admin"],
  memberC: ["Cora", "Member"],
};
const whoIs = (id: string) => (Object.keys(U) as Who[]).find((k) => U[k] === id);

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

// --- markers ------------------------------------------------------------------

const FIELDS = {
  ANTHROPIC_API_KEY: "anthropic",
  OPENAI_API_KEY: "openai",
  GITHUB_TOKEN: "github",
  JIRA_DOMAIN: "jdomain",
  JIRA_EMAIL: "jemail",
  JIRA_API_TOKEN: "jira",
} as const satisfies Partial<Record<ConfigKey, string>>;

function markersFor(label: string): Partial<Record<ConfigKey, string>> {
  const out: Partial<Record<ConfigKey, string>> = {};
  for (const [key, field] of Object.entries(FIELDS)) {
    out[key as ConfigKey] = field === "jdomain" ? `rv-${label}.jira.test` : `rv-${label}-${field}`;
  }
  return out;
}
const HOLDERS = ["wsA", "wsB", ...Object.keys(U)] as const;
function holdersIn(text: string): string[] {
  return HOLDERS.filter((h) => text.includes(`rv-${h}-`));
}

// --- the fakes ------------------------------------------------------------------

interface Outbound {
  host: string;
  path: string;
  method: string;
  holders: string[];
}
const outbound: Outbound[] = [];
/** Who the mail service was asked to write to, by seed name. */
const mailedTo: string[] = [];
const local = (host: string) => host === "127.0.0.1" || host === "localhost" || host === "::1";
function decodeBasic(h: string): string {
  const m = /^Basic\s+(.+)$/i.exec(h);
  return m ? Buffer.from(m[1], "base64").toString("utf8") : "";
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let commitSeq = 0;
/** A pause the fake repository host takes before answering a commit, so a race can overlap. */
let commitDelayMs = 0;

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
  if (url.hostname === "api.resend.com") {
    const to = (JSON.parse(body) as { to: string | string[] }).to;
    for (const t of Array.isArray(to) ? to : [to]) mailedTo.push(t.replace(/@rv\.test$/, ""));
    return json({ id: "mail" });
  }

  outbound.push({ host: url.host, path: url.pathname, method, holders: holdersIn(text) });

  if (url.hostname === "api.github.com") {
    const p = decodeURIComponent(url.pathname);
    if (/\/contents\//.test(p)) return json({ message: "Not Found" }, 404);
    if (/\/git\/ref\/heads\//.test(p) || /\/git\/refs\/heads\//.test(p)) {
      if (method === "PATCH") return json({ ref: "refs/heads/x", object: { sha: `c${commitSeq}` } });
      return json({ ref: "refs/heads/main", object: { sha: "base0" } });
    }
    if (p.endsWith("/git/refs") && method === "POST") return json({ message: "Reference already exists" }, 422);
    if (p.endsWith("/git/blobs")) return json({ sha: "blob1" }, 201);
    if (/\/git\/commits\/[^/]+$/.test(p)) return json({ sha: "base0", tree: { sha: "tree0" } });
    if (p.endsWith("/git/trees")) return json({ sha: "tree1" }, 201);
    if (p.endsWith("/git/commits") && method === "POST") {
      if (commitDelayMs) await new Promise((r) => setTimeout(r, commitDelayMs));
      return json({ sha: `c${++commitSeq}` }, 201);
    }
    if (p.endsWith("/pulls") && method === "POST") return json({ html_url: `https://github.com/example/pr/${commitSeq}` }, 201);
    if (p.endsWith("/statuses") || /\/statuses\//.test(p)) return json({}, 201);
    return json({ message: "not faked" }, 404);
  }
  if (url.hostname.endsWith(".jira.test")) return json({ errorMessages: ["not faked"] }, 404);
  if (url.hostname === "api.anthropic.com" && url.pathname.endsWith("/messages")) {
    const wantsTests = /testCases/.test(body);
    const reply = wantsTests
      ? JSON.stringify({
          testCases: [{ id: "tc-1", title: "Saves the thing", given: "a", when: "b", then: "c" }],
          testScript: { filePath: "test/thing.test.ts", code: "test('x', () => {});", framework: "jest" },
        })
      : `# Runbook\n\n## Deploy\n\n${"Ship it carefully and check the logs afterwards. ".repeat(6)}\n\n## Rollback\n\nRevert the commit.`;
    return json({
      id: "msg_rv",
      type: "message",
      role: "assistant",
      model: (JSON.parse(body) as { model: string }).model,
      content: [{ type: "text", text: reply }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  }
  throw new Error("outbound call blocked by runs-verify");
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
  await db.delete(auditLogTable).where(inArray(auditLogTable.userId, users));
  if (tids.length) await db.delete(auditLogTable).where(inArray(auditLogTable.teamId, tids));
  if (pids.length) {
    await db.delete(sequenceOverridesTable).where(inArray(sequenceOverridesTable.projectId, pids));
    await db.delete(sequenceChecksTable).where(inArray(sequenceChecksTable.userId, users));
    await db.delete(runsTable).where(inArray(runsTable.projectId, pids));
    await db.delete(workItemLinksTable).where(inArray(workItemLinksTable.projectId, pids));
    await db.delete(tasksTable).where(inArray(tasksTable.projectId, pids));
    await db.delete(repositoriesTable).where(inArray(repositoriesTable.projectId, pids));
    await db.delete(projectsTable).where(inArray(projectsTable.id, pids));
  }
  await db.delete(integrationConfigsTable).where(inArray(integrationConfigsTable.userId, users));
  if (tids.length) await db.delete(teamsTable).where(inArray(teamsTable.id, tids));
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

/** A run in a given state, started by `starter`, with one applied suggestion. */
async function seedRun(
  p: Awaited<ReturnType<typeof seedProject>>,
  item: number,
  starter: string,
  over: Partial<typeof runsTable.$inferInsert> = {},
) {
  const [run] = await db
    .insert(runsTable)
    .values({
      userId: starter,
      runByUserId: starter,
      projectId: p.project.id,
      workItemId: p.items[item].id,
      repositoryId: p.repo.id,
      status: "succeeded",
      trigger: "manual",
      ...over,
    })
    .returning();
  const [sug] = await db
    .insert(suggestionsTable)
    .values({ runId: run.id, agent: "claude", explanation: "x", language: "typescript", score: 8 })
    .returning();
  await db.insert(suggestionFilesTable).values({
    suggestionId: sug.id,
    seq: 0,
    op: "create",
    filePath: `src/rv-${run.id}.ts`,
    content: "export const x = 1;\n",
    resolved: true,
    applyStatus: "applied",
  });
  return { run, sug };
}

async function auditBy(actor: string, action: string, entityId?: number) {
  await new Promise((r) => setTimeout(r, 60)); // audit writes are fire-and-forget
  const conds = [eq(auditLogTable.userId, actor), eq(auditLogTable.action, action)];
  if (entityId != null) conds.push(eq(auditLogTable.entityId, entityId));
  return db.select().from(auditLogTable).where(and(...conds));
}
const reload = async (id: number) => (await db.select().from(runsTable).where(eq(runsTable.id, id)))[0];

async function main() {
  const { saveConfigs } = await import("../../src/services/configService.js");
  const { getTeamForUser } = await import("../../src/services/teamService.js");
  const projectsRouter = (await import("../../src/routes/projects.js")).default;
  const workItemsRouter = (await import("../../src/routes/workItems.js")).default;
  const runsRouter = (await import("../../src/routes/runs.js")).default;
  const testsRouter = (await import("../../src/routes/tests.js")).default;
  const sequenceRouter = (await import("../../src/routes/sequence.js")).default;
  await cleanup();
  const [teamA] = await db.insert(teamsTable).values({ name: `${P}A`, ownerUserId: U.adminA, allowPersonalCredentials: true }).returning();
  const [teamB] = await db.insert(teamsTable).values({ name: `${P}B`, ownerUserId: U.adminB, allowPersonalCredentials: true }).returning();
  const [teamC] = await db.insert(teamsTable).values({ name: `${P}C`, ownerUserId: U.adminC, allowPersonalCredentials: true }).returning();
  await db.insert(teamMembersTable).values([
    { teamId: teamA.id, userId: U.adminA, role: "admin" },
    { teamId: teamA.id, userId: U.creator, role: "member" },
    { teamId: teamA.id, userId: U.starter, role: "member" },
    { teamId: teamA.id, userId: U.other, role: "member" },
    { teamId: teamB.id, userId: U.adminB, role: "admin" },
    { teamId: teamB.id, userId: U.memberB, role: "member" },
    { teamId: teamC.id, userId: U.adminC, role: "admin" },
    { teamId: teamC.id, userId: U.memberC, role: "member" },
  ]);
  for (const u of Object.keys(U) as Who[]) await saveConfigs(U[u], markersFor(u));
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
  for (const r of [projectsRouter, workItemsRouter, runsRouter, testsRouter, sequenceRouter]) app.use(r);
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
  const failureCode = (b: Record<string, unknown>) => (b.failure as { code?: string } | undefined)?.code;

  try {
    // ---- 1. a member starts a run on a shared project --------------------------------
    const start = await call(U.starter, "POST", `/work-items/${PA.items[0].id}/runs`, {});
    const started = start.body as { id?: number; runByUserId?: string };
    check("member start: 202 with the run", start.status === 202 && started.id != null, `status ${start.status}`);
    check("member start: the run records who started it", started.runByUserId === U.starter);
    check("member start: audited under the member", (await auditBy(U.starter, "run.triggered", started.id)).length === 1);

    // ---- 2. a second run on an item with one in flight ----------------------------------
    const second = await call(U.other, "POST", `/work-items/${PA.items[0].id}/runs`, {});
    check(
      "second run on a busy item: refused 409, naming the starter",
      second.status === 409 && failureCode(second.body) === "run_active" && /Sam Starter/.test(String(second.body.error)),
      `${second.status} ${second.body.error}`,
    );
    const list = await call(U.other, "GET", `/projects/${PA.project.id}/work-items`);
    const listed = (list.body as unknown as Array<{ id: number; activeRun: { startedBy: string; startedByMe: boolean } | null }>).find(
      (i) => i.id === PA.items[0].id,
    );
    check(
      "board list: the item says who started the run, by name",
      listed?.activeRun?.startedBy === "Sam Starter" && listed.activeRun.startedByMe === false,
      JSON.stringify(listed?.activeRun),
    );
    check("board list: no email address leaves", !list.text.includes("@rv.test"));
    // Two people starting on one free item at once: one run, one refusal.
    const [r1, r2] = await Promise.all([
      call(U.starter, "POST", `/work-items/${PA.items[1].id}/runs`, {}),
      call(U.other, "POST", `/work-items/${PA.items[1].id}/runs`, {}),
    ]);
    const onItem1 = await db.select().from(runsTable).where(eq(runsTable.workItemId, PA.items[1].id));
    check(
      "two starts at once on one item: one run created, the other told who started it",
      onItem1.length === 1 && [r1.status, r2.status].sort().join(",") === "202,409",
      `${r1.status}/${r2.status}, ${onItem1.length} runs`,
    );

    // ---- 3. cancel: the starter or an admin ---------------------------------------------
    const queued = await seedRun(PA, 2, U.starter, { status: "queued" });
    const otherCancel = await call(U.other, "POST", `/runs/${queued.run.id}/cancel`);
    check(
      "cancel by another member: refused, run untouched",
      otherCancel.status === 403 && failureCode(otherCancel.body) === "cancel_not_allowed" && (await reload(queued.run.id)).status === "queued",
      `${otherCancel.status}`,
    );
    const adminCancel = await call(U.adminA, "POST", `/runs/${queued.run.id}/cancel`);
    check("cancel by an admin: allowed", adminCancel.status === 200 && (await reload(queued.run.id)).status === "canceled", `${adminCancel.status}`);
    const queued2 = await seedRun(PA, 2, U.starter, { status: "scheduled", trigger: "scheduled", scheduledAt: new Date(Date.now() + 3600_000) });
    const ownCancel = await call(U.starter, "POST", `/runs/${queued2.run.id}/cancel`);
    check("cancel by the starter: allowed", ownCancel.status === 200 && (await reload(queued2.run.id)).status === "canceled", `${ownCancel.status}`);
    check("cancel audited under the actor", (await auditBy(U.adminA, "run.canceled", queued.run.id)).length === 1);

    // ---- 4. plan decisions: the second-approver rule -----------------------------------
    const parked = await seedRun(PA, 3, U.starter, { status: "awaiting_review" });
    // Off: any member decides.
    const approval = await during(() => call(U.other, "POST", `/runs/${parked.run.id}/plan/approve`));
    const memberApproves = approval.result!;
    check(
      "approval, rule off: another member approves, recorded as them",
      memberApproves.status === 200 && (await reload(parked.run.id)).approvedByUserId === U.other,
      `${memberApproves.status}`,
    );
    // RUN SAFETY 2 (a): the approval itself starts the run. No follow-up request from a browser.
    await new Promise((r) => setTimeout(r, 600));
    const startedOnce = async (runId: number) =>
      (await db.select().from(runEventsTable).where(and(eq(runEventsTable.runId, runId), eq(runEventsTable.type, "run.started")))).length;
    const afterApprove = await reload(parked.run.id);
    check(
      "approval with no follow-up request: the run started once, on the server",
      afterApprove.startedAt != null && afterApprove.status !== "queued" && (await startedOnce(parked.run.id)) === 1,
      `${afterApprove.status}, ${await startedOnce(parked.run.id)} starts`,
    );
    check(
      "the run stays the starter's: their name on it, the approver recorded beside it",
      afterApprove.userId === U.starter && afterApprove.runByUserId === U.starter && afterApprove.approvedByUserId === U.other,
    );
    check(
      "the started run used workspace A's connections only",
      approval.calls.length > 0 && only(approval.holders, "wsA"),
      show(approval.holders),
    );
    const lateExecute = await call(U.starter, "POST", `/runs/${parked.run.id}/execute`);
    const lateRegenerate = await call(U.starter, "POST", `/runs/${parked.run.id}/plan/regenerate`);
    await new Promise((r) => setTimeout(r, 300));
    check(
      "a late start request from an older browser does nothing: still one start",
      lateExecute.status === 202 && lateRegenerate.status === 202 && (await startedOnce(parked.run.id)) === 1,
      `${lateExecute.status}/${lateRegenerate.status}, ${await startedOnce(parked.run.id)} starts`,
    );
    check("approval audited under the approver", (await auditBy(U.other, "run.plan_approved", parked.run.id)).length === 1);
    // An edited plan starts on the server too, once, and a late browser request does nothing.
    const edited = await seedRun(PA, 2, U.starter, { status: "awaiting_review" });
    await db.insert(changePlansTable).values({ runId: edited.run.id, revision: 1, status: "ready" });
    const [e1, e2] = await Promise.all([
      call(U.other, "POST", `/runs/${edited.run.id}/plan/revise`, { files: [{ op: "edit", path: "src/a.ts", rationale: "x" }] }),
      call(U.adminA, "POST", `/runs/${edited.run.id}/plan/revise`, { files: [{ op: "edit", path: "src/b.ts", rationale: "y" }] }),
    ]);
    await new Promise((r) => setTimeout(r, 600));
    const lateRegen = await call(U.other, "POST", `/runs/${edited.run.id}/plan/regenerate`);
    await new Promise((r) => setTimeout(r, 300));
    const afterEdit = await reload(edited.run.id);
    check(
      "an edited plan starts on the server: two edits at once, one regeneration, a late request does nothing",
      [e1.status, e2.status].filter((x) => x === 200).length === 1 &&
        afterEdit.startedAt != null &&
        afterEdit.status !== "queued" &&
        lateRegen.status === 202 &&
        (await startedOnce(edited.run.id)) === 1,
      `${e1.status}/${e2.status}, late ${lateRegen.status}, ${afterEdit.status}, ${await startedOnce(edited.run.id)} starts`,
    );
    check("the edited run stays the starter's", afterEdit.userId === U.starter && afterEdit.runByUserId === U.starter);
    // On: the starter may not approve their own, a member may not approve at all, an admin may.
    await db.update(projectsTable).set({ requireSecondApprover: true }).where(eq(projectsTable.id, PA.project.id));
    const parked2 = await seedRun(PA, 3, U.starter, { status: "awaiting_review" });
    const selfApprove = await call(U.starter, "POST", `/runs/${parked2.run.id}/plan/approve`);
    const memberApprove2 = await call(U.other, "POST", `/runs/${parked2.run.id}/plan/approve`);
    const selfEdit = await call(U.starter, "POST", `/runs/${parked2.run.id}/plan/revise`, { files: [{ op: "edit", path: "src/a.ts", rationale: "x" }] });
    check("second approver on: the starter cannot approve their own plan", selfApprove.status === 403, `${selfApprove.status}`);
    check("second approver on: a member who is not an admin cannot approve", memberApprove2.status === 403, `${memberApprove2.status}`);
    check(
      "second approver on: editing a parked plan is a decision and is refused to the starter too",
      selfEdit.status === 403 && (await reload(parked2.run.id)).status === "awaiting_review",
      `${selfEdit.status}`,
    );
    check(
      "second approver on: a refused approval starts nothing",
      (await reload(parked2.run.id)).startedAt == null && (await startedOnce(parked2.run.id)) === 0,
    );
    const [a1, a2, a3] = await Promise.all([
      call(U.adminA, "POST", `/runs/${parked2.run.id}/plan/approve`),
      call(U.adminA, "POST", `/runs/${parked2.run.id}/plan/approve`),
      call(U.adminA, "POST", `/runs/${parked2.run.id}/execute`),
    ]);
    await new Promise((r) => setTimeout(r, 600));
    // One approval records the decision; it starts the run unless the browser's
    // start claimed it first, in which case it answers 202 and starts nothing.
    const decided = [a1, a2].filter((a) => a.status === 200 || a.status === 202);
    check(
      "two approvals of one plan: one decision recorded, the other told it was taken",
      decided.length === 1 && [a1, a2].some((a) => a.status === 409) && (await reload(parked2.run.id)).approvedByUserId === U.adminA,
      `${a1.status}/${a2.status}`,
    );
    check(
      "two approvals plus a browser start at once: started once, and only after the allowed person's approval",
      (await startedOnce(parked2.run.id)) === 1 && [200, 202, 409].includes(a3.status) && [decided[0]?.status, a3.status].filter((x) => x === 200).length === 1,
      `${await startedOnce(parked2.run.id)} starts, approve ${decided[0]?.status}, execute ${a3.status}`,
    );
    await db.update(projectsTable).set({ requireSecondApprover: false }).where(eq(projectsTable.id, PA.project.id));

    // ---- 5. commit: a member, workspace credentials, one commit under a race ------------
    const done = await seedRun(PA, 4, U.starter);
    const runView = await call(U.other, "GET", `/runs/${done.run.id}`);
    const caps = runView.body.capabilities as { act?: boolean; cancel?: boolean } | undefined;
    check("run page: a member may act, may not cancel another's run", caps?.act === true && caps?.cancel === false, JSON.stringify(caps));
    check("run page: who started it, by name", runView.body.startedBy === "Sam Starter");
    commitDelayMs = 300;
    const commitsBefore = commitSeq;
    const [c1, c2] = await Promise.all([
      call(U.other, "POST", `/runs/${done.run.id}/commit`, { suggestionId: done.sug.id }),
      call(U.adminA, "POST", `/runs/${done.run.id}/commit`, { suggestionId: done.sug.id }),
    ]);
    commitDelayMs = 0;
    const prCalls = outbound.filter((o) => o.host === "api.github.com" && o.path.endsWith("/pulls") && o.method === "POST");
    check(
      "two commits at once: one commit, one pull request",
      commitSeq - commitsBefore === 1 && [c1.status, c2.status].sort().join(",") === "200,409",
      `${c1.status}/${c2.status}, ${commitSeq - commitsBefore} commits`,
    );
    const loser = c1.status === 409 ? c1 : c2;
    check(
      "the second commit is told who is committing, or that it is done",
      ["action_busy", "already_committed"].includes(String(failureCode(loser.body))),
      String(failureCode(loser.body)),
    );
    check("commit used workspace A's repository connection only", prCalls.length >= 1 && prCalls.every((c) => c.holders.length === 1 && c.holders[0] === "wsA"), show(new Set(prCalls.flatMap((c) => c.holders))));
    const winner = c1.status === 200 ? U.other : U.adminA;
    check("commit audited under whoever committed", (await auditBy(winner, "run.committed", done.run.id)).length === 1);
    check("commit claim released after the commit", (await db.select().from(runActionClaimsTable).where(eq(runActionClaimsTable.runId, done.run.id))).length === 0);

    // ---- 6. a held action shows the holder, refuses a forced request, and expires -------
    const held = await seedRun(PA, 4, U.starter);
    await db.insert(runActionClaimsTable).values({ runId: held.run.id, action: "commit", userId: U.starter });
    const viewHeld = await call(U.other, "GET", `/runs/${held.run.id}`);
    const busy = viewHeld.body.busy as Record<string, { by: string; byMe: boolean }> | undefined;
    check("while A commits, B sees A's name on Commit", busy?.commit?.by === "Sam Starter" && busy.commit.byMe === false, JSON.stringify(busy));
    const forced = await call(U.other, "POST", `/runs/${held.run.id}/commit`, { suggestionId: held.sug.id });
    check(
      "a forced second commit is refused, naming the holder",
      forced.status === 409 && failureCode(forced.body) === "action_busy" && /Sam Starter is doing this now/.test(String(forced.body.error)),
      `${forced.status} ${forced.body.error}`,
    );
    await db
      .update(runActionClaimsTable)
      .set({ claimedAt: new Date(Date.now() - 6 * 60_000) })
      .where(eq(runActionClaimsTable.runId, held.run.id));
    const afterStale = await call(U.other, "POST", `/runs/${held.run.id}/commit`, { suggestionId: held.sug.id });
    check("a crashed claim past the stale limit no longer holds the action", afterStale.status === 200, `${afterStale.status}`);

    // ---- 7. tests and runbook by a member, on workspace credentials ---------------------
    const tests = await during(() => call(U.other, "POST", `/work-items/${PA.items[4].id}/tests/generate`));
    check("member generates tests", tests.result?.status === 200, `${tests.result?.status}`);
    check("tests used workspace A's model connection only", only(tests.holders, "wsA"), show(tests.holders));
    check("tests audited under the member", (await auditBy(U.other, "tests.generated")).length >= 1);
    const book = await during(() => call(U.other, "POST", `/runs/${held.run.id}/runbook`, { target: "markdown" }));
    check("member generates the runbook", book.result?.status === 200, `${book.result?.status} ${book.result?.text.slice(0, 120)}`);
    check("runbook used workspace A's connections only", only(book.holders, "wsA"), show(book.holders));
    check("runbook audited under the member", (await auditBy(U.other, "narratia.runbook_generated", held.run.id)).length === 1);
    check("runbook claim released", (await db.select().from(runActionClaimsTable).where(and(eq(runActionClaimsTable.runId, held.run.id), eq(runActionClaimsTable.action, "runbook")))).length === 0);

    // ---- 8. the security override policy ------------------------------------------------
    const blocked = await seedRun(PA, 4, U.starter, { securityGate: "blocked", securityScanStatus: "done" });
    const memberOverride = await call(U.other, "POST", `/runs/${blocked.run.id}/security/override`, { reason: "accepted risk for the demo" });
    check("security override: a member is refused, as before", memberOverride.status === 403, `${memberOverride.status}`);
    const outsiderOverride = await call(U.adminB, "POST", `/runs/${blocked.run.id}/security/override`, { reason: "accepted risk for the demo" });
    check("security override: another workspace's admin is told not found", outsiderOverride.status === 404, `${outsiderOverride.status}`);

    // ---- 9. the run-order policy ---------------------------------------------------------
    await db.update(teamsTable).set({ sequencePolicy: "admin_override_only" }).where(eq(teamsTable.id, teamA.id));
    await db.insert(workItemLinksTable).values({
      userId: U.creator,
      teamId: teamA.id,
      projectId: PA.project.id,
      fromItemId: PA.items[2].id,
      toItemId: PA.items[3].id,
      linkType: "blocks",
      source: "tracker",
    });
    await db.update(runsTable).set({ status: "canceled" }).where(eq(runsTable.workItemId, PA.items[3].id));
    const noAck = await call(U.other, "POST", `/work-items/${PA.items[3].id}/runs`, {});
    check("run order: an out-of-order item needs the check", noAck.status === 409 && noAck.body.code === "SEQUENCE_CHECK_REQUIRED", `${noAck.status} ${noAck.body.code}`);
    const memberCheck = noAck.body.check as { checkId: number; findings: Array<{ id: string }> };
    const block = (checkId: number, ids: string[]) => ({
      sequence: {
        checkId,
        decision: "override",
        reasonCategory: "other",
        reasonText: "The blocker is already merged on the default branch.",
        acknowledgedFindingIds: ids,
        acknowledgedImpact: true,
      },
    });
    const memberOv = await call(U.other, "POST", `/work-items/${PA.items[3].id}/runs`, block(memberCheck.checkId, memberCheck.findings.map((f) => f.id)));
    check("run order: admin-only policy refuses a member's override", memberOv.status === 403 && memberOv.body.code === "OVERRIDE_NOT_PERMITTED", `${memberOv.status} ${memberOv.body.code}`);
    const adminCheck = await call(U.adminA, "POST", `/work-items/${PA.items[3].id}/sequence-check`);
    const ac = adminCheck.body as unknown as { checkId: number; findings: Array<{ id: string }> };
    const adminOv = await call(U.adminA, "POST", `/work-items/${PA.items[3].id}/runs`, block(ac.checkId, ac.findings.map((f) => f.id)));
    check("run order: the admin may override, with the record written", adminOv.status === 202, `${adminOv.status} ${adminOv.body.code ?? ""}`);
    await db.update(teamsTable).set({ sequencePolicy: "warn" }).where(eq(teamsTable.id, teamA.id));

    // ---- 10. not found across workspaces, and on someone else's unshared project ------
    const aRun = await seedRun(PA, 4, U.starter, { status: "awaiting_review" });
    const actions: Array<[string, string, unknown?]> = [
      ["GET", `/runs/${aRun.run.id}`],
      ["GET", `/runs/${aRun.run.id}/tree`],
      ["POST", `/runs/${aRun.run.id}/execute`],
      ["POST", `/runs/${aRun.run.id}/plan/approve`],
      ["POST", `/runs/${aRun.run.id}/plan/reject`],
      ["POST", `/runs/${aRun.run.id}/plan/revise`, { files: [{ op: "edit", path: "a.ts", rationale: "x" }] }],
      ["POST", `/runs/${aRun.run.id}/plan/regenerate`],
      ["POST", `/runs/${aRun.run.id}/cancel`],
      ["POST", `/runs/${aRun.run.id}/commit`, { suggestionId: aRun.sug.id }],
      ["POST", `/runs/${aRun.run.id}/review`],
      ["POST", `/runs/${aRun.run.id}/security`, {}],
      ["POST", `/runs/${aRun.run.id}/runbook`, { target: "markdown" }],
      ["POST", `/runs/${aRun.run.id}/remediation-draft`],
      ["POST", `/runs/${aRun.run.id}/security/remediate`, { findingId: "f1", action: "push" }],
      ["POST", `/runs/${aRun.run.id}/security/override`, { reason: "accepted risk for the demo" }],
      ["POST", `/runs/${aRun.run.id}/suggestions/${aRun.sug.id}/screen-mockup`, {}],
      ["POST", `/runs/${aRun.run.id}/suggestions/${aRun.sug.id}/behavior-table`, {}],
      ["POST", `/work-items/${PA.items[4].id}/runs`, {}],
      ["POST", `/work-items/${PA.items[4].id}/sequence-check`],
      ["POST", `/work-items/${PA.items[4].id}/tests/generate`],
      ["POST", `/work-items/${PA.items[4].id}/tests/commit-script`, { filePath: "a.test.ts", code: "x" }],
      ["POST", `/work-items/${PA.items[4].id}/tests/push`, { testCases: [{ title: "t" }] }],
    ];
    const outsiders: string[] = [];
    const quiet = outbound.length;
    for (const [m, path, body] of actions) {
      const r = await call(U.memberB, m, path, body);
      if (r.status !== 404) outsiders.push(`${m} ${path} → ${r.status}`);
    }
    check("another workspace's member: not found on every run action", outsiders.length === 0, outsiders.join("; "));
    check("another workspace's member: nothing went out", outbound.length === quiet, `${outbound.length - quiet} calls`);
    check("another workspace's member: the run is untouched", (await reload(aRun.run.id)).status === "awaiting_review");

    const ppRun = await seedRun(PP, 0, U.creator, { status: "awaiting_review" });
    const ppRefused: string[] = [];
    for (const who of [U.adminA, U.other]) {
      for (const [m, path, body] of [
        ["POST", `/runs/${ppRun.run.id}/plan/approve`],
        ["POST", `/runs/${ppRun.run.id}/cancel`],
        ["POST", `/work-items/${PP.items[1].id}/runs`, {}],
      ] as Array<[string, string, unknown?]>) {
        const r = await call(who, m, path, body);
        if (r.status !== 404) ppRefused.push(`${whoIs(who)} ${m} ${path} → ${r.status}`);
      }
    }
    check("an unshared project: nobody but its creator, admins included", ppRefused.length === 0, ppRefused.join("; "));
    const ppOwn = await call(U.creator, "POST", `/work-items/${PP.items[1].id}/runs`, {});
    check("an unshared project: its creator still starts runs", ppOwn.status === 202, `${ppOwn.status}`);

    // ---- 11. no workspace connection: refused, no personal credential -------------------
    const pcRun = await seedRun(PC, 0, U.memberC);
    const pcDone = await seedRun(PC, 1, U.memberC, { commitHash: "c0", prUrl: "https://github.com/example/pr/0" });
    await db.update(runsTable).set({ committedSuggestionId: pcDone.sug.id }).where(eq(runsTable.id, pcDone.run.id));
    const noConn = await during(() => call(U.memberC, "POST", `/runs/${pcRun.run.id}/commit`, { suggestionId: pcRun.sug.id }));
    check(
      "no workspace repository connection: refused with the ask-an-admin words",
      noConn.result?.status === 424 && /^workspace_repository_missing/.test(String(failureCode(noConn.result.body))),
      `${noConn.result?.status} ${failureCode(noConn.result?.body ?? {})}`,
    );
    check("no workspace repository connection: nothing went out, no personal credential", noConn.calls.length === 0, show(noConn.holders));
    const noModel = await during(() => call(U.memberC, "POST", `/runs/${pcDone.run.id}/runbook`, { target: "markdown" }));
    check(
      "no workspace model connection: refused, nothing went out",
      noModel.result?.status === 424 && noModel.calls.length === 0,
      `${noModel.result?.status} ${show(noModel.holders)}`,
    );

    // ---- 12. who did what: scheduled runs and the email -----------------------------------
    const when = new Date(Date.now() + 3600_000).toISOString();
    const sch = await call(U.other, "POST", `/work-items/${PB.items[0].id}/runs`, { scheduledAt: when });
    check("a member of another workspace cannot schedule here", sch.status === 404, `${sch.status}`);
    const sched = await call(U.other, "POST", `/work-items/${PA.items[4].id}/runs`, { scheduledAt: when, autoCommit: true });
    const schedRow = sched.body as { id: number; runByUserId: string; trigger: string };
    check(
      "a scheduled run with auto commit is attributed to whoever scheduled it",
      sched.status === 202 && schedRow.runByUserId === U.other && schedRow.trigger === "scheduled",
      `${sched.status}`,
    );
    check("scheduling audited under that member", (await auditBy(U.other, "run.scheduled", schedRow.id)).length === 1);
    // An admin starts the member's scheduled run; it fails before any call (the
    // repository has no address), and the failure email goes to the starter.
    await db.update(runsTable).set({ status: "queued", autoCommit: false }).where(eq(runsTable.id, schedRow.id));
    await db.update(repositoriesTable).set({ url: null }).where(eq(repositoriesTable.id, PA.repo.id));
    mailedTo.length = 0;
    const exec = await call(U.adminA, "POST", `/runs/${schedRow.id}/execute`);
    await db.update(repositoriesTable).set({ url: PA.repo.url }).where(eq(repositoriesTable.id, PA.repo.id));
    await new Promise((r) => setTimeout(r, 100));
    check("another person executes it: the run fails in words", exec.status === 200 && (await reload(schedRow.id)).status === "failed", `${exec.status}`);
    check("the email goes to the person who scheduled it, nobody else", mailedTo.length === 1 && mailedTo[0] === "other", mailedTo.join(","));
  } finally {
    server.close();
    await cleanup();
  }
  console.log(failures === 0 ? "\nAll runs-verify checks passed." : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
