/**
 * Data-layer checks for M-1 (recognize an M repository), against real
 * Postgres, through the real routers.
 *
 *   a. every action that would send M code to a model is refused on an M
 *      repository with one plain sentence, for a member and an admin, in a
 *      Standard and a VistA workspace (the switch is off in both), and on a
 *      personal project; nothing is created or claimed by a refusal
 *   b. the same actions on a non-M repository are not refused by the M gate
 *   c. the repository page carries the neutral M line, decided by the
 *      project's workspace and the switch; a non-M repository carries none;
 *      the never-read count still works
 *   d. the dependencies card reads "nothing to check" for M and a read is
 *      refused; findings are empty, never a zero result as if checked
 *   e. an outsider gets 404 on every one of these, never the M sentence
 *   f. a run that read no repository file is recorded on its manifest, and a
 *      later read clears it; a run that never got that far is left alone
 *   g. no response carries a user id or an email address
 *
 * Needs DATABASE_URL (see ../sequence-verify/README.md for the throwaway
 * Postgres recipe). Creates and deletes only its own rows, all prefixed
 * `m1-verify-`. Nothing leaves the machine: any outbound request is answered
 * 404 by the fake below.
 *
 *   DATABASE_URL=postgres://... pnpm exec tsx scripts/m1-verify/m1.ts
 */
import type { AddressInfo } from "node:net";
import { and, inArray, like, sql } from "drizzle-orm";
import express from "express";
import pino from "pino";
import {
  auditLogTable,
  db,
  pool,
  projectsTable,
  repositoriesTable,
  runsTable,
  suggestionFilesTable,
  suggestionsTable,
  tasksTable,
  teamMembersTable,
  teamsTable,
} from "@workspace/db";

const P = "m1-verify-";
const U = {
  adminS: "user_m1admins",
  memberS: "user_m1members",
  adminV: "user_m1adminv",
  memberV: "user_m1memberv",
  outsider: "user_m1outsider",
  solo: "user_m1solo",
};

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const realFetch = globalThis.fetch;
const outbound: string[] = [];
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  outbound.push(url.hostname);
  return new Response("{}", { status: 404 });
}) as typeof fetch;

// Self-written sample profiles, as the detector would store them.
const M_VISTA = { frontend: "none", backend: "vista", database: "unknown", language: "m", testFramework: "none", packageManager: "none" };
const NODE = { frontend: "react", backend: "nodejs", database: "postgresql", language: "typescript", testFramework: "jest", packageManager: "npm" };

async function cleanup() {
  const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(like(projectsTable.name, `${P}%`));
  const pids = projects.map((p) => p.id);
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(like(teamsTable.name, `${P}%`));
  const tids = teams.map((t) => t.id);
  if (pids.length) {
    await db.delete(runsTable).where(inArray(runsTable.projectId, pids));
    await db.delete(tasksTable).where(inArray(tasksTable.projectId, pids));
    await db.delete(repositoriesTable).where(inArray(repositoriesTable.projectId, pids));
    await db.delete(projectsTable).where(inArray(projectsTable.id, pids));
  }
  if (tids.length) {
    // 0065: audit rows hold a workspace, so they go first.
    await db.execute(sql`ALTER TABLE audit_log DISABLE TRIGGER USER`);
    await db.delete(auditLogTable).where(inArray(auditLogTable.teamId, tids));
    await db.execute(sql`ALTER TABLE audit_log ENABLE TRIGGER USER`);
    await db.delete(teamMembersTable).where(inArray(teamMembersTable.teamId, tids));
    await db.delete(teamsTable).where(inArray(teamsTable.id, tids));
  }
}

async function seedProject(name: string, owner: string, teamId: number | null, stack: object) {
  const key = name.toUpperCase();
  const [project] = await db
    .insert(projectsTable)
    .values({ userId: owner, name: `${P}${name}`, plmProvider: "jira", plmProjectKey: key, teamId, visibility: teamId != null ? "team" : "personal" })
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
      stackProfile: stack,
      neverReadSummary: { total: 3, kinds: [{ kind: "global_export", count: 3 }], countedAt: new Date().toISOString() },
    })
    .returning();
  // Three items: one free to start a run on, one for the parked run, one for
  // the queued run (one active run per item, TA-5).
  const [item, parkedItem, queuedItem] = await db
    .insert(tasksTable)
    .values(
      [1, 2, 3].map((n) => ({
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
  // A committed run with one suggestion, so every per-run action has a target.
  const [run] = await db
    .insert(runsTable)
    .values({ userId: owner, runByUserId: owner, projectId: project.id, workItemId: item.id, repositoryId: repo.id, status: "succeeded", trigger: "manual" })
    .returning();
  const [sug] = await db.insert(suggestionsTable).values({ runId: run.id, agent: "claude", explanation: "x", language: "mumps", score: 8 }).returning();
  await db.insert(suggestionFilesTable).values({
    suggestionId: sug.id,
    seq: 0,
    op: "create",
    filePath: "Packages/Sample/Routines/ZZM1A.m",
    content: "ZZM1A ;sample routine written for this check\n ;;1.0\n Q\n",
    resolved: true,
    applyStatus: "applied",
  });
  await db.execute(sql`UPDATE runs SET committed_suggestion_id = ${sug.id}, status = 'succeeded' WHERE id = ${run.id}`);
  // A parked run for the plan decisions and a queued one for execute.
  const [parked] = await db
    .insert(runsTable)
    .values({ userId: owner, runByUserId: owner, projectId: project.id, workItemId: parkedItem.id, repositoryId: repo.id, status: "awaiting_review", trigger: "manual" })
    .returning();
  const [queued] = await db
    .insert(runsTable)
    .values({ userId: owner, runByUserId: owner, projectId: project.id, workItemId: queuedItem.id, repositoryId: repo.id, status: "queued", trigger: "manual" })
    .returning();
  return { project, repo, item, run, sug, parked, queued };
}
type Seeded = Awaited<ReturnType<typeof seedProject>>;

function actions(s: Seeded): Array<[string, string, string, unknown]> {
  return [
    ["start a run", "POST", `/work-items/${s.item.id}/runs`, {}],
    ["execute", "POST", `/runs/${s.queued.id}/execute`, {}],
    ["revise a plan", "POST", `/runs/${s.parked.id}/plan/revise`, { files: [{ op: "edit", path: "Packages/Sample/Routines/ZZM1A.m", rationale: "x" }] }],
    ["regenerate", "POST", `/runs/${s.run.id}/plan/regenerate`, {}],
    ["approve a plan", "POST", `/runs/${s.parked.id}/plan/approve`, {}],
    ["screen mockup", "POST", `/runs/${s.run.id}/suggestions/${s.sug.id}/screen-mockup`, {}],
    ["behavior table", "POST", `/runs/${s.run.id}/suggestions/${s.sug.id}/behavior-table`, {}],
    ["review", "POST", `/runs/${s.run.id}/review`, {}],
    ["remediation draft", "POST", `/runs/${s.run.id}/remediation-draft`, {}],
    ["security scan", "POST", `/runs/${s.run.id}/security`, {}],
    ["runbook", "POST", `/runs/${s.run.id}/runbook`, { target: "markdown" }],
    ["remediate", "POST", `/runs/${s.run.id}/security/remediate`, { findingId: "f1", action: "push" }],
    ["generate tests", "POST", `/work-items/${s.item.id}/tests/generate`, {}],
    ["baseline estimate", "GET", `/repositories/${s.repo.id}/baseline/estimate`, undefined],
    ["baseline scan", "POST", `/repositories/${s.repo.id}/baseline`, { acknowledgedFileCount: 1 }],
    ["review estimate", "GET", `/repositories/${s.repo.id}/review/estimate`, undefined],
    ["code review", "POST", `/repositories/${s.repo.id}/review`, { acknowledgedFileCount: 1 }],
  ];
}

const NOT_ENABLED = "M support is not turned on for this workspace.";
const NOT_READY = "M generation is not available yet.";

async function main() {
  const { getTeamForUser } = await import("../../src/services/teamService.js");
  const { recordRepositoryFilesRead } = await import("../../src/services/runService.js");
  const routers = await Promise.all(
    ["runs", "tests", "baseline", "review", "repositories", "dependencies"].map(async (r) => (await import(`../../src/routes/${r}.js`)).default),
  );
  await cleanup();

  // --- seed -------------------------------------------------------------------------
  const [teamS] = await db.insert(teamsTable).values({ name: `${P}standard`, ownerUserId: U.adminS }).returning();
  const [teamV] = await db.insert(teamsTable).values({ name: `${P}vista`, ownerUserId: U.adminV }).returning();
  const [teamO] = await db.insert(teamsTable).values({ name: `${P}other`, ownerUserId: U.outsider }).returning();
  await db.execute(sql`UPDATE teams SET edition = 'vista' WHERE id = ${teamV.id}`); // as the operator would
  await db.insert(teamMembersTable).values([
    { teamId: teamS.id, userId: U.adminS, role: "admin" },
    { teamId: teamS.id, userId: U.memberS, role: "member" },
    { teamId: teamV.id, userId: U.adminV, role: "admin" },
    { teamId: teamV.id, userId: U.memberV, role: "member" },
    { teamId: teamO.id, userId: U.outsider, role: "admin" },
  ]);
  const mS = await seedProject("ms", U.memberS, teamS.id, M_VISTA);
  const mV = await seedProject("mv", U.memberV, teamV.id, M_VISTA);
  const mP = await seedProject("mp", U.solo, null, M_VISTA);
  const nV = await seedProject("nv", U.memberV, teamV.id, NODE);

  // --- server -----------------------------------------------------------------------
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
  const texts: string[] = [];
  const call = async (as: string, method: string, path: string, body?: unknown) => {
    const res = await realFetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "x-as": as, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    texts.push(text);
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text);
    } catch {
      /* empty */
    }
    return { status: res.status, body: parsed, text };
  };
  const counts = async () => {
    const r = await db.execute(sql`
      SELECT (SELECT count(*) FROM runs WHERE project_id IN (${mS.project.id}, ${mV.project.id}, ${mP.project.id}))::int AS runs,
             (SELECT count(*) FROM baseline_scans WHERE repository_id IN (${mS.repo.id}, ${mV.repo.id}, ${mP.repo.id}))::int AS scans,
             (SELECT count(*) FROM review_scans WHERE repository_id IN (${mS.repo.id}, ${mV.repo.id}, ${mP.repo.id}))::int AS reviews,
             (SELECT count(*) FROM runs WHERE project_id IN (${mS.project.id}, ${mV.project.id}, ${mP.project.id}) AND status <> 'succeeded' AND status <> 'awaiting_review' AND status <> 'queued')::int AS moved,
             (SELECT count(*) FROM run_action_claims c JOIN runs r ON r.id = c.run_id WHERE r.project_id IN (${mS.project.id}, ${mV.project.id}, ${mP.project.id}))::int AS claims`);
    return JSON.stringify(r.rows[0]);
  };

  try {
    const before = await counts();
    // --- a. refusals ----------------------------------------------------------------
    const cases: Array<[string, Seeded, string[], string]> = [
      ["Standard workspace", mS, [U.adminS, U.memberS], NOT_ENABLED],
      ["VistA workspace", mV, [U.adminV, U.memberV], NOT_READY],
      ["personal project", mP, [U.solo], NOT_ENABLED],
    ];
    for (const [where, s, people, sentence] of cases) {
      for (const who of people) {
        const role = who === U.solo ? "creator" : who.includes("admin") ? "admin" : "member";
        const wrong: string[] = [];
        for (const [name, m, p, b] of actions(s)) {
          const r = await call(who, m, p, b);
          const failure = r.body.failure as { sentence?: string } | undefined;
          if (r.status !== 409 || r.body.error !== sentence || failure?.sentence !== sentence) wrong.push(`${name}:${r.status}:${String(r.body.error).slice(0, 60)}`);
        }
        check(`a. ${where}, ${role}: every model-calling action is refused with "${sentence}"`, wrong.length === 0, wrong.join("; "));
      }
    }
    check("a. a refusal creates, moves or claims nothing", (await counts()) === before, `${before} -> ${await counts()}`);
    check("a. a refusal calls no outside service", outbound.length === 0, outbound.join(","));

    // --- b. a non-M repository is not refused by the M gate --------------------------
    const mGateHits: string[] = [];
    for (const [name, m, p, b] of actions(nV)) {
      const r = await call(U.adminV, m, p, b);
      const code = (r.body.failure as { code?: string } | undefined)?.code ?? "";
      if (/^m_/.test(code) || r.body.error === NOT_READY || r.body.error === NOT_ENABLED) mGateHits.push(name);
    }
    check("b. no action on a non-M repository meets the M gate", mGateHits.length === 0, mGateHits.join(","));

    // --- c. the repository page -------------------------------------------------------
    type RepoBody = { mRepository?: { state: string; sentence: string } | null; neverRead?: { total?: number } | null; stackProfile?: { language?: string } };
    const pageS = (await call(U.memberS, "GET", `/repositories/${mS.repo.id}`)).body as RepoBody;
    const pageV = (await call(U.memberV, "GET", `/repositories/${mV.repo.id}`)).body as RepoBody;
    const pageN = (await call(U.memberV, "GET", `/repositories/${nV.repo.id}`)).body as RepoBody;
    check("c. Standard: the page says M support is not turned on", pageS.mRepository?.state === "not_enabled" && pageS.mRepository.sentence === NOT_ENABLED, JSON.stringify(pageS.mRepository));
    check("c. VistA, switch off: the page says M generation is not available yet", pageV.mRepository?.state === "not_ready" && pageV.mRepository.sentence === NOT_READY, JSON.stringify(pageV.mRepository));
    check("c. a non-M repository has no M line", pageN.mRepository === null);
    check("c. the stack reads M and the never-read count still shows", pageV.stackProfile?.language === "m" && pageV.neverRead?.total === 3, JSON.stringify(pageV.neverRead));
    // An unknown stored value never fails the page (M-1 step 3).
    await db.execute(sql`UPDATE repositories SET stack_profile = '{"language":"cobol","frontend":42,"extra":"x"}'::jsonb WHERE id = ${nV.repo.id}`);
    const odd = await call(U.memberV, "GET", `/repositories/${nV.repo.id}`);
    const list = await call(U.memberV, "GET", `/repositories?projectId=${nV.project.id}`);
    check("c. a stored stack value the code does not know reads as unknown, never a failure", odd.status === 200 && (odd.body as RepoBody).stackProfile?.language === "unknown" && list.status === 200, `${odd.status} ${list.status}`);
    await db.execute(sql`UPDATE repositories SET stack_profile = ${JSON.stringify(NODE)}::jsonb WHERE id = ${nV.repo.id}`);

    // --- d. dependencies -------------------------------------------------------------
    const dep = (await call(U.memberV, "GET", `/repositories/${mV.repo.id}/dependencies`)).body as {
      status?: string;
      notApplicable?: { sentence?: string };
      canReadAgain?: boolean;
      matches?: unknown;
    };
    check("d. the card says M has no package manifest", dep.status === "not_applicable" && dep.notApplicable?.sentence === "M has no package manifest, so there is nothing to check." && dep.canReadAgain === false && dep.matches === null, JSON.stringify(dep));
    const read = await call(U.adminV, "POST", `/repositories/${mV.repo.id}/dependencies/read`, {});
    check("d. a read of an M repository is refused with the same sentence, and nothing is queued", read.status === 409 && read.body.error === "M has no package manifest, so there is nothing to check.", `${read.status}`);
    const queuedDep = await db.execute(sql`SELECT dependencies_requested_at FROM repositories WHERE id = ${mV.repo.id}`);
    check("d. ...the request time is still empty", (queuedDep.rows[0] as { dependencies_requested_at: unknown }).dependencies_requested_at == null);
    const findings = (await call(U.memberV, "GET", `/repositories/${mV.repo.id}/dependencies/findings`)).body as { canReadAgain?: boolean; rows?: unknown[]; findings?: unknown[] };
    check("d. findings are empty and never offer a read", findings.canReadAgain === false && ((findings.rows ?? findings.findings ?? []) as unknown[]).length === 0, JSON.stringify(findings).slice(0, 200));

    // --- e. an outsider -----------------------------------------------------------------
    const leaks: string[] = [];
    for (const [name, m, p, b] of [
      ...actions(mV),
      ["repository page", "GET", `/repositories/${mV.repo.id}`, undefined] as [string, string, string, unknown],
      ["dependencies", "GET", `/repositories/${mV.repo.id}/dependencies`, undefined] as [string, string, string, unknown],
      ["dependency read", "POST", `/repositories/${mV.repo.id}/dependencies/read`, {}] as [string, string, string, unknown],
    ]) {
      const r = await call(U.outsider, m, p, b);
      if (r.status !== 404 || r.text.includes("M (MUMPS)") || r.text.includes(NOT_READY) || r.text.includes("package manifest")) leaks.push(`${name}:${r.status}`);
    }
    check("e. an outsider gets 404 everywhere, never the M sentence", leaks.length === 0, leaks.join(", "));

    // --- f. a run that read no repository file ------------------------------------------
    const events: Array<{ type: string; status?: string; data?: Record<string, unknown> }> = [];
    const emit = (e: { type: string; status?: string; data?: Record<string, unknown> }) => events.push(e);
    const manifestOf = async (id: number) =>
      ((await db.execute(sql`SELECT context_manifest AS m FROM runs WHERE id = ${id}`)).rows[0] as { m: Record<string, unknown> | null }).m;
    const [r0] = await db
      .insert(runsTable)
      .values({ userId: U.memberV, runByUserId: U.memberV, projectId: nV.project.id, workItemId: nV.item.id, repositoryId: nV.repo.id, status: "running", trigger: "manual" })
      .returning();
    await recordRepositoryFilesRead(r0.id, 0, emit as never);
    const m0 = await manifestOf(r0.id);
    check("f. a run with no manifest that read nothing gets one saying 0", m0?.repositoryFilesRead === 0 && m0?.version === 2, JSON.stringify(m0));
    check("f. ...and a warn timeline entry with no text from the repository", events.length === 1 && events[0].type === "context.read" && events[0].status === "warn" && events[0].data?.kind === "repo_files" && events[0].data?.included === 0);
    await db.execute(sql`UPDATE runs SET context_manifest = '{"version":2,"sections":[{"kind":"ancestor"}],"usedTokens":12}'::jsonb WHERE id = ${r0.id}`);
    await recordRepositoryFilesRead(r0.id, 0, emit as never);
    const m1 = await manifestOf(r0.id);
    check("f. an existing manifest keeps what it had and gains the 0", m1?.repositoryFilesRead === 0 && m1?.usedTokens === 12 && Array.isArray(m1?.sections) && (m1!.sections as unknown[]).length === 1);
    await recordRepositoryFilesRead(r0.id, 4, emit as never);
    const m2 = await manifestOf(r0.id);
    check("f. a later regeneration that read files clears the note", m2 != null && !("repositoryFilesRead" in m2) && m2.usedTokens === 12, JSON.stringify(m2));
    await db.execute(sql`UPDATE runs SET context_manifest = NULL WHERE id = ${r0.id}`);
    await recordRepositoryFilesRead(r0.id, 2, emit as never);
    check("f. a run that read files and had no manifest stays without one", (await manifestOf(r0.id)) == null);
    await recordRepositoryFilesRead(r0.id, 0, emit as never);
    await db.execute(sql`UPDATE runs SET status = 'succeeded' WHERE id = ${r0.id}`);
    const shownRes = await call(U.memberV, "GET", `/runs/${r0.id}`);
    const shown = ((shownRes.body.run ?? shownRes.body) as { noRepositoryFiles?: { sentence?: string } | null });
    check("f. the run page carries the amber note", shown.noRepositoryFiles?.sentence === "Generated without reading any file from this repository.", `${shownRes.status} ${shownRes.text.slice(0, 120)}`);
    const otherRes = (await call(U.memberV, "GET", `/runs/${nV.run.id}`)).body;
    const other = (otherRes.run ?? otherRes) as { noRepositoryFiles?: unknown };
    check("f. a run without the record shows no note", other.noRepositoryFiles === null);

    // --- g. no user id or email in any response -------------------------------------------
    // A user id may travel only as a handle (CLAUDE.md §15, TA-8); strip those, then look.
    const stripped = texts.map((t) => t.replace(/"(userId|runByUserId|approvedByUserId)":"[^"]*"/g, ""));
    const leaked = stripped.filter((t) => t.includes("user_m1") || /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/.test(t));
    check("g. no response names a user id outside a handle, or an email address", leaked.length === 0, leaked[0]?.slice(0, 160));
    check("g. the M line and the dependency sentence carry no user id at all", !JSON.stringify([pageS, pageV, dep]).includes("user_m1"));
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
