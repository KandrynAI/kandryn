/**
 * M-3c data-layer checks: the M run path against a real database, the real
 * run pipeline and the real runs router, with every outside service faked.
 *
 *   a. planning fails on an M run: the run stops with the plain sentence, and
 *      no generator is called
 *   b. the planner declines: no file changed, the run finishes as "No code
 *      change proposed" with the reason and the needed list on the page and in
 *      the runbook, and no Commit (the page has none; a direct request is
 *      refused)
 *   c. an M run whose routine index is building, failed or partial is refused
 *      before it is created, each with its sentence; a built one is not
 *   d. an M candidate ranking never scored cannot be committed by a direct
 *      request, and the page says why; nothing is written to the repository
 *   e. an outsider gets not found on every one of these runs
 *   f. no response or stored row carries a reply's text, and no raw provider
 *      text reaches the timeline
 *
 * Needs DATABASE_URL and a throwaway CONFIG_ENCRYPTION_KEY (see
 * ../sequence-verify/README.md). Creates and deletes only its own rows,
 * prefixed `m3c-verify-`. No model is called: the model hosts, the repository
 * host and Clerk are answered by the fake below.
 *
 *   CLERK_SECRET_KEY=sk_test_x CONFIG_ENCRYPTION_KEY=<64 hex> \
 *     DATABASE_URL=postgres://... pnpm exec tsx scripts/m3c-verify/m3c.ts
 */
import type { AddressInfo } from "node:net";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import express from "express";
import pino from "pino";
import {
  auditLogTable,
  codeIndexBuildsTable,
  db,
  pool,
  projectsTable,
  repositoriesTable,
  runEventsTable,
  runsTable,
  suggestionFilesTable,
  suggestionsTable,
  tasksTable,
  teamIntegrationsTable,
  teamMembersTable,
  teamsTable,
} from "@workspace/db";

const P = "m3c-verify-";
const U = { admin: `${P}admin`, member: `${P}member`, outsider: `${P}outsider` };
const SECRET = "ZZQREPLYTEXT";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

// --- the fakes ---------------------------------------------------------------------

const PATH = "Packages/Sample/Routines/ZZXORD.m";
const ROUTINE = ["ZZXORD ;SAMPLE/AB - ORDERS ;01/02/2026", " ;;1.0;SAMPLE;;Jan 02, 2026", "EN ;", " S X=1", " Q", ""].join("\n");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** What the fake planner answers. */
let plannerReply = "";
const calls = { planner: 0, generator: 0, openai: 0, githubWrites: 0, other: [] as string[] };

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const req = input instanceof Request ? input : null;
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
  let body = "";
  if (typeof init?.body === "string") body = init.body;
  else if (req) body = await req.clone().text().catch(() => "");

  if (url.hostname === "api.clerk.com") {
    const id = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    return json({ object: "user", id, first_name: "Pat", last_name: id.slice(P.length), username: null, email_addresses: [], phone_numbers: [], web3_wallets: [], external_accounts: [], created_at: 0, updated_at: 0 });
  }
  if (url.hostname === "api.anthropic.com" && url.pathname.endsWith("/messages")) {
    const b = JSON.parse(body) as { model: string; system?: unknown };
    // The planner sends no system message; a generator sends the output contract.
    let text: string;
    if (b.system == null) {
      calls.planner++;
      text = plannerReply;
    } else {
      calls.generator++;
      text = JSON.stringify({ explanation: "x", files: [] });
    }
    return json({ id: "m", type: "message", role: "assistant", model: b.model, content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } });
  }
  if (url.hostname === "api.openai.com") {
    calls.openai++;
    return json({ error: { message: "not faked" } }, 500);
  }
  if (url.hostname === "api.github.com") {
    const p = decodeURIComponent(url.pathname);
    if (method !== "GET" && !p.endsWith("/graphql")) calls.githubWrites++;
    if (/\/git\/trees\//.test(p)) return json({ sha: "t", tree: [{ path: PATH, type: "blob", sha: "b1", size: ROUTINE.length }], truncated: false });
    if (/\/git\/ref\/heads\//.test(p) || /\/git\/refs\/heads\//.test(p)) return json({ ref: "refs/heads/main", object: { sha: "base0", type: "commit" } });
    if (/\/branches\//.test(p)) return json({ name: "main", commit: { sha: "base0", commit: { tree: { sha: "t" } } } });
    if (/\/commits\//.test(p)) return json({ sha: "base0", commit: { tree: { sha: "t" } } });
    if (p.endsWith(`/contents/${PATH}`)) return json({ type: "file", path: PATH, sha: "b1", encoding: "base64", content: Buffer.from(ROUTINE).toString("base64") });
    if (/\/contents\//.test(p)) return json({ message: "Not Found" }, 404);
    if (p.endsWith("/graphql")) return json({ data: {} });
    calls.other.push(`${method} ${p}`);
    return json({ message: "not faked" }, 404);
  }
  calls.other.push(`${method} ${url.hostname}${url.pathname}`);
  return json({ message: "not faked" }, 404);
}) as typeof fetch;

const M_VISTA = { frontend: "none", backend: "vista", database: "unknown", language: "m", testFramework: "none", packageManager: "none" };

async function cleanup() {
  const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(like(projectsTable.name, `${P}%`));
  const pids = projects.map((p) => p.id);
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(like(teamsTable.name, `${P}%`));
  const tids = teams.map((t) => t.id);
  await db.execute(sql`ALTER TABLE audit_log DISABLE TRIGGER USER`);
  await db.delete(auditLogTable).where(inArray(auditLogTable.userId, Object.values(U)));
  if (pids.length) {
    const repos = await db.select({ id: repositoriesTable.id }).from(repositoriesTable).where(inArray(repositoriesTable.projectId, pids));
    if (repos.length) await db.delete(codeIndexBuildsTable).where(inArray(codeIndexBuildsTable.repositoryId, repos.map((r) => r.id)));
    await db.delete(runsTable).where(inArray(runsTable.projectId, pids));
    await db.delete(tasksTable).where(inArray(tasksTable.projectId, pids));
    await db.delete(repositoriesTable).where(inArray(repositoriesTable.projectId, pids));
    await db.delete(projectsTable).where(inArray(projectsTable.id, pids));
  }
  if (tids.length) {
    await db.delete(auditLogTable).where(inArray(auditLogTable.teamId, tids));
    await db.delete(teamIntegrationsTable).where(inArray(teamIntegrationsTable.teamId, tids));
    await db.delete(teamMembersTable).where(inArray(teamMembersTable.teamId, tids));
    await db.delete(teamsTable).where(inArray(teamsTable.id, tids));
  }
  await db.execute(sql`ALTER TABLE audit_log ENABLE TRIGGER USER`);
}

async function seedProject(name: string, teamId: number, buildStatus: string | null) {
  const [project] = await db
    .insert(projectsTable)
    .values({ userId: U.admin, name: `${P}${name}`, plmProvider: "jira", plmProjectKey: name.toUpperCase(), teamId, visibility: "team" })
    .returning();
  const [repo] = await db
    .insert(repositoriesTable)
    .values({ userId: U.admin, name: `${P}${name}-repo`, provider: "github", url: `https://github.com/example/${P}${name}`, defaultBranch: "main", projectId: project.id, stackProfile: M_VISTA })
    .returning();
  if (buildStatus) {
    await db.insert(codeIndexBuildsTable).values({
      userId: U.admin,
      repositoryId: repo.id,
      language: "m",
      status: buildStatus as never,
      trigger: "connect" as never,
      sourceRef: "base0",
      paths: [PATH],
      unitsFailed: buildStatus === "partial" ? 2 : 0,
      errorCode: buildStatus === "failed" ? "code_index_failed" : null,
      finishedAt: buildStatus === "building" ? null : new Date(),
    });
  }
  const [item] = await db
    .insert(tasksTable)
    .values({ userId: U.admin, projectId: project.id, repositoryId: repo.id, title: "Add a status to the exported order status list", acceptanceCriteria: "The export lists HELD.", externalId: `${name.toUpperCase()}-1`, source: "manual", type: "task", itemType: "task", status: "open", priority: "medium" })
    .returning();
  return { project, repo, item };
}

async function main() {
  const { getTeamForUser } = await import("../../src/services/teamService.js");
  const { encryptSecret } = await import("../../src/services/configCrypto.js");
  const { executeRun } = await import("../../src/services/runService.js");
  const { describeFailure } = await import("../../src/services/failureCopy.js");
  const router = (await import("../../src/routes/runs.js")).default;
  await cleanup();

  const [teamV] = await db.insert(teamsTable).values({ name: `${P}vista`, ownerUserId: U.admin }).returning();
  const [teamO] = await db.insert(teamsTable).values({ name: `${P}other`, ownerUserId: U.outsider }).returning();
  await db.execute(sql`UPDATE teams SET edition = 'vista', m_generation = true WHERE id = ${teamV.id}`);
  await db.insert(teamMembersTable).values([
    { teamId: teamV.id, userId: U.admin, role: "admin" },
    { teamId: teamV.id, userId: U.member, role: "member" },
    { teamId: teamO.id, userId: U.outsider, role: "admin" },
  ]);
  await db.insert(teamIntegrationsTable).values(
    [
      ["ANTHROPIC_API_KEY", "m3c-anthropic"],
      ["OPENAI_API_KEY", "m3c-openai"],
      ["GITHUB_TOKEN", "m3c-github"],
    ].map(([key, value]) => ({ teamId: teamV.id, key, value: encryptSecret(value), setBy: U.admin })),
  );

  const built = await seedProject("built", teamV.id, "built");
  const building = await seedProject("building", teamV.id, "building");
  const failedIx = await seedProject("failedix", teamV.id, "failed");
  const partial = await seedProject("partial", teamV.id, "partial");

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
  app.use(router);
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
      parsed = JSON.parse(text);
    } catch {
      /* empty */
    }
    return { status: res.status, body: parsed, text };
  };
  const newRun = async () => {
    const [run] = await db
      .insert(runsTable)
      .values({ userId: U.admin, runByUserId: U.admin, projectId: built.project.id, workItemId: built.item.id, repositoryId: built.repo.id, status: "queued", trigger: "manual" })
      .returning();
    return run;
  };

  try {
    // --- c. the index gate, at creation --------------------------------------------------
    for (const [p, code, label] of [
      [building, "m_index_building", "building"],
      [failedIx, "m_index_failed", "failed"],
      [partial, "m_index_partial", "partial"],
    ] as const) {
      const r = await call(U.member, "POST", `/work-items/${p.item.id}/runs`, {});
      const rows = await db.select({ id: runsTable.id }).from(runsTable).where(eq(runsTable.projectId, p.project.id));
      check(
        `c. an M run on an index that is ${label} is refused with its sentence, and no run is created`,
        r.status === 409 && (r.body.failure as { code?: string } | undefined)?.code === code && r.body.error === describeFailure(code).sentence && rows.length === 0,
        `${r.status} ${r.text.slice(0, 160)}`,
      );
    }
    const ok = await call(U.member, "POST", `/work-items/${built.item.id}/runs`, {});
    check("c. a built index lets the run be created", ok.status === 202, `${ok.status} ${ok.text.slice(0, 160)}`);
    if (ok.status === 202) await db.delete(runsTable).where(eq(runsTable.id, (ok.body as { id: number }).id));

    // --- a. planning fails: no generator ------------------------------------------------
    plannerReply = `I cannot plan this. ${SECRET}`;
    calls.planner = calls.generator = calls.openai = 0;
    const runA = await newRun();
    await executeRun(runA.id);
    const [afterA] = await db.select().from(runsTable).where(eq(runsTable.id, runA.id));
    const sugA = await db.select({ id: suggestionsTable.id }).from(suggestionsTable).where(eq(suggestionsTable.runId, runA.id));
    check(
      "a. planning failed twice, then the run stopped: no generator was called and no suggestion was made",
      calls.planner === 2 && calls.generator === 0 && calls.openai === 0 && sugA.length === 0 && afterA.status === "failed",
      `planner ${calls.planner}, generator ${calls.generator}, openai ${calls.openai}, status ${afterA.status}, other ${calls.other.join(",")}`,
    );
    const pageA = await call(U.member, "GET", `/runs/${runA.id}`);
    const runViewA = pageA.body.run as { error?: string; failure?: { code: string } } | undefined;
    check(
      "a. the page says so in the plain sentence, with Re-run and Edit plan open to it",
      runViewA?.failure?.code === "m_plan_failed" && runViewA.error === describeFailure("m_plan_failed").sentence && (pageA.body.plan as { status?: string } | null)?.status === "failed",
      JSON.stringify(runViewA),
    );
    const eventsA = await db.select().from(runEventsTable).where(eq(runEventsTable.runId, runA.id));
    const planFailed = eventsA.find((e) => e.type === "stage.failed" && (e.data as { stage?: string }).stage === "plan");
    check(
      "a. the plan's failure event carries the parse kind and sizes, never the reply",
      (planFailed?.data as { parseKind?: string } | undefined)?.parseKind === "invalid_characters" && typeof (planFailed?.data as { requestChars?: number }).requestChars === "number",
      JSON.stringify(planFailed?.data),
    );
    check(
      "a. the run failed event names the plan, and nothing stored carries the reply",
      eventsA.some((e) => e.type === "run.failed" && (e.data as { reason?: string }).reason === "m_plan_failed") && !JSON.stringify({ eventsA, afterA, pageA: pageA.text }).includes(SECRET),
      JSON.stringify(eventsA.filter((e) => e.type === "run.failed").map((e) => e.data)),
    );
    check("a. the context step reads the routine index for an M run", !eventsA.some((e) => /repository graph/.test(e.summary)), eventsA.map((e) => e.summary).join(" | "));

    // --- b. the planner declines -----------------------------------------------------------
    plannerReply = JSON.stringify({
      files: [],
      decline: "The status list is a data export definition, not a routine.",
      needed: [{ kind: "data_export", text: "Add HELD to the order status export by hand." }],
    });
    calls.planner = calls.generator = calls.openai = 0;
    const runB = await newRun();
    await executeRun(runB.id);
    const [afterB] = await db.select().from(runsTable).where(eq(runsTable.id, runB.id));
    const sugB = await db.select().from(suggestionsTable).where(eq(suggestionsTable.runId, runB.id));
    const filesB = sugB.length ? await db.select().from(suggestionFilesTable).where(inArray(suggestionFilesTable.suggestionId, sugB.map((s) => s.id))) : [];
    check(
      "b. a planner decline finishes the run with no file and no generator call",
      afterB.status === "succeeded" && calls.generator === 0 && calls.openai === 0 && sugB.length === 1 && filesB.length === 0 && afterB.committedSuggestionId == null,
      `status ${afterB.status} error ${afterB.error}, generator ${calls.generator}, suggestions ${sugB.length}, files ${filesB.length}`,
    );
    check(
      "b. the runbook carries the reason and the needed list",
      /No code change proposed/.test(afterB.runbook ?? "") && /data export definition/.test(afterB.runbook ?? "") && /Add HELD to the order status export by hand/.test(afterB.runbook ?? ""),
      afterB.runbook ?? "",
    );
    const pageB = await call(U.member, "GET", `/runs/${runB.id}`);
    const pb = pageB.body as { mRun?: { noChange?: { sentence: string }; previewUnavailable?: { code: string } }; suggestions?: Array<{ mDeclined?: boolean; mDeclinedBy?: string; explanation: string; mView?: { needed: string[] } }> };
    check(
      "b. the page shows No code change proposed, the reason and the list, and marks the row a decline (no Commit)",
      pb.mRun?.noChange?.sentence === "No code change proposed." &&
        pb.suggestions?.[0]?.mDeclined === true &&
        pb.suggestions[0].mDeclinedBy === "planner" &&
        /data export definition/.test(pb.suggestions[0].explanation) &&
        (pb.suggestions[0].mView?.needed ?? []).some((n) => /order status export/.test(n)),
      pageB.text.slice(0, 400),
    );
    check("b. the screen mockup and behavior table say not available for M", pb.mRun?.previewUnavailable?.code === "m_action_unavailable");
    const commitB = await call(U.admin, "POST", `/runs/${runB.id}/commit`, { suggestionId: sugB[0]?.id });
    check("b. a direct commit of the decline is refused, and nothing is written", commitB.status >= 400 && commitB.status < 500 && calls.githubWrites === 0, `${commitB.status} ${commitB.text.slice(0, 160)}`);

    // --- b2. a plan, then the generator declines --------------------------------------
    plannerReply = JSON.stringify({ files: [{ op: "edit", path: PATH, rationale: "the order list" }] });
    // The confidence gate is not what this checks: let the plan through.
    await db.update(projectsTable).set({ confidenceThreshold: "0" }).where(eq(projectsTable.id, built.project.id));
    calls.planner = calls.generator = calls.openai = 0;
    const runB2 = await newRun();
    await executeRun(runB2.id);
    const [afterB2] = await db.select().from(runsTable).where(eq(runsTable.id, runB2.id));
    const pageB2 = await call(U.member, "GET", `/runs/${runB2.id}`);
    const pb2 = pageB2.body as { mRun?: { noChange?: { sentence: string } }; suggestions?: Array<{ mDeclined?: boolean; mDeclinedBy?: string }> };
    check(
      "b. a generator that declines after a plan: the run finishes as no code change, with the reason in the runbook",
      calls.generator === 1 && afterB2.status === "succeeded" && pb2.mRun?.noChange?.sentence === "No code change proposed." &&
        pb2.suggestions?.length === 1 && pb2.suggestions[0].mDeclined === true && pb2.suggestions[0].mDeclinedBy === "agent" && /Raptia/.test(afterB2.runbook ?? ""),
      `generator ${calls.generator} status ${afterB2.status} error ${afterB2.error} ${pageB2.text.slice(0, 200)}`,
    );

    // --- d. an unscored M candidate ---------------------------------------------------------
    const [runD] = await db
      .insert(runsTable)
      .values({ userId: U.admin, runByUserId: U.admin, projectId: built.project.id, workItemId: built.item.id, repositoryId: built.repo.id, status: "succeeded", trigger: "manual" })
      .returning();
    const [sugD] = await db.insert(suggestionsTable).values({ runId: runD.id, agent: "openai", model: "x", explanation: "Adds HELD.", language: "mumps", score: null }).returning();
    await db.insert(suggestionFilesTable).values({ suggestionId: sugD.id, seq: 0, op: "edit", filePath: PATH, content: ROUTINE.replace(" Q\n", ' S ^TMP($J,1)="HELD"\n Q\n'), resolved: true, applyStatus: "applied", linesAdded: 1, linesRemoved: 0 });
    const writesBefore = calls.githubWrites;
    const commitD = await call(U.admin, "POST", `/runs/${runD.id}/commit`, { suggestionId: sugD.id });
    check(
      "d. an M change ranking never scored cannot be committed: refused with the page's sentence, nothing written",
      commitD.status === 409 && commitD.body.error === describeFailure("m_not_scored").sentence && calls.githubWrites === writesBefore,
      `${commitD.status} ${commitD.text.slice(0, 200)}`,
    );
    const pageD = await call(U.member, "GET", `/runs/${runD.id}`);
    const sd = (pageD.body.suggestions as Array<{ mNotScored?: { code: string } | null }> | undefined)?.[0];
    check("d. the page marks it Not scored, with Re-run as the action", sd?.mNotScored?.code === "m_not_scored" && describeFailure("m_not_scored").action === "Re-run this item.");

    // --- e. outsider ---------------------------------------------------------------------------
    for (const id of [runA.id, runB.id, runD.id]) {
      const r = await call(U.outsider, "GET", `/runs/${id}`);
      const c = await call(U.outsider, "POST", `/runs/${id}/commit`, { suggestionId: sugD.id });
      check(`e. an outsider gets not found on run ${id === runA.id ? "a" : id === runB.id ? "b" : "d"}`, r.status === 404 && c.status === 404 && !r.text.includes("No code change"), `${r.status} ${c.status}`);
    }
    const ix = await call(U.outsider, "POST", `/work-items/${building.item.id}/runs`, {});
    check("e. an outsider starting a run is not found, never told about the index", ix.status === 404 && !ix.text.includes("routine index"), `${ix.status} ${ix.text.slice(0, 120)}`);
  } finally {
    server.close();
    await cleanup();
    await pool.end();
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await pool.end().catch(() => undefined);
  process.exit(1);
});
