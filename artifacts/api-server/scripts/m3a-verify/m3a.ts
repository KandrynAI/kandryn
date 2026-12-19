/**
 * Data-layer checks for M-3a (M generation behind an operator switch),
 * against real Postgres, through the real routers.
 *
 *   a. switch off in a VistA workspace: every M action is refused as in M-1
 *   b. switch on in a VistA workspace: the allowed actions pass the M gate,
 *      and test generation, both whole-repository scans, the screen mockup,
 *      the behavior table and remediation are refused with the plain sentence
 *   c. switch set on a Standard workspace (by hand, as a bad row would be):
 *      still refused, "M support is not turned on"
 *   d. no route sets the switch; the operator script does, with a dry run
 *      and an audit entry, and refuses a Standard workspace
 *   e. the release settings: an admin changes them (audited), a member is
 *      refused, an outsider gets 404, a bad value is 400 and changes nothing
 *   f. the run page of an M run carries the early access line and, per
 *      suggestion, the stored "needed, not made" list and the person checks;
 *      a run on another language carries none
 *   g. no response names a user id outside a handle, or an email address
 *
 * Needs DATABASE_URL (see ../sequence-verify/README.md). Creates and deletes
 * only its own rows, prefixed `m3a-verify-`. No model or outside service is
 * called: any outbound request is answered 404 by the fake below.
 *
 *   DATABASE_URL=postgres://... pnpm exec tsx scripts/m3a-verify/m3a.ts
 */
import type { AddressInfo } from "node:net";
import { and, eq, inArray, like, sql } from "drizzle-orm";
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

const P = "m3a-verify-";
const U = { adminS: "user_m3aadmins", adminV: "user_m3aadminv", memberV: "user_m3amemberv", outsider: "user_m3aoutsider" };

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
  // With CLERK_SECRET_KEY set (the six suites that need it share one runner),
  // the run page looks people's display names up in Clerk; that is not a
  // model, repository or tracker call, so it is answered 404 and not counted.
  if (url.hostname !== "api.clerk.com") outbound.push(url.hostname);
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const M_VISTA = { frontend: "none", backend: "vista", database: "unknown", language: "m", testFramework: "none", packageManager: "none" };
const NODE = { frontend: "react", backend: "nodejs", database: "postgresql", language: "typescript", testFramework: "jest", packageManager: "npm" };
const ROUTINE = "ZZXDEMO ;SAMPLE/AB - COUNT ;01/02/2026\n ;;1.0;SAMPLE PACKAGE;**4,12**;Jan 02, 2026\nCOUNT(L) ;\n Q 0\n";

async function cleanup() {
  const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(like(projectsTable.name, `${P}%`));
  const pids = projects.map((p) => p.id);
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(like(teamsTable.name, `${P}%`));
  const tids = teams.map((t) => t.id);
  await db.execute(sql`ALTER TABLE audit_log DISABLE TRIGGER USER`);
  if (pids.length) {
    await db.delete(auditLogTable).where(and(eq(auditLogTable.entityType, "project"), inArray(auditLogTable.entityId, pids)));
    await db.delete(runsTable).where(inArray(runsTable.projectId, pids));
    await db.delete(tasksTable).where(inArray(tasksTable.projectId, pids));
    await db.delete(repositoriesTable).where(inArray(repositoriesTable.projectId, pids));
    await db.delete(projectsTable).where(inArray(projectsTable.id, pids));
  }
  if (tids.length) {
    await db.delete(auditLogTable).where(inArray(auditLogTable.teamId, tids));
    await db.delete(teamMembersTable).where(inArray(teamMembersTable.teamId, tids));
    await db.delete(teamsTable).where(inArray(teamsTable.id, tids));
  }
  await db.execute(sql`ALTER TABLE audit_log ENABLE TRIGGER USER`);
}

async function seedProject(name: string, owner: string, teamId: number, stack: object) {
  const [project] = await db
    .insert(projectsTable)
    .values({ userId: owner, name: `${P}${name}`, plmProvider: "jira", plmProjectKey: name.toUpperCase(), teamId, visibility: "team" })
    .returning();
  const [repo] = await db
    .insert(repositoriesTable)
    .values({ userId: owner, name: `${P}${name}-repo`, provider: "github", url: `https://github.com/example/${P}${name}`, defaultBranch: "main", projectId: project.id, stackProfile: stack })
    .returning();
  const [item, parkedItem, queuedItem] = await db
    .insert(tasksTable)
    .values(
      [1, 2, 3].map((n) => ({
        userId: owner,
        projectId: project.id,
        repositoryId: repo.id,
        title: `${P}${name} item ${n}`,
        externalId: `${name.toUpperCase()}-${n}`,
        source: "manual",
        type: "task",
        itemType: "task" as const,
        status: "open",
        priority: "medium",
      })),
    )
    .returning();
  const [run] = await db
    .insert(runsTable)
    .values({ userId: owner, runByUserId: owner, projectId: project.id, workItemId: item.id, repositoryId: repo.id, status: "succeeded", trigger: "manual" })
    .returning();
  const [sug] = await db
    .insert(suggestionsTable)
    .values({
      runId: run.id,
      agent: "claude",
      explanation: "Counts only entries with a value.",
      language: "mumps",
      mNeeded: [{ kind: "option", text: "A menu option for the new count report" }, { kind: "nonsense", text: "dropped" }],
    })
    .returning();
  await db.insert(suggestionFilesTable).values({
    suggestionId: sug.id,
    seq: 0,
    op: "edit",
    filePath: "Packages/Sample/Routines/ZZXDEMO.m",
    content: ROUTINE,
    resolved: true,
    applyStatus: "applied",
    applyDetail: { mLine2: "patch_added", mRoutine: "do_not_modify_owned", mOtherPackageCalls: [{ call: "EN^DIC", package: "VA FILEMAN" }] },
  });
  await db.update(runsTable).set({ committedSuggestionId: sug.id }).where(eq(runsTable.id, run.id));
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

type Action = [string, string, string, unknown];
const allowed = (s: Seeded): Action[] => [
  ["execute", "POST", `/runs/${s.queued.id}/execute`, {}],
  ["regenerate", "POST", `/runs/${s.run.id}/plan/regenerate`, {}],
  ["approve a plan", "POST", `/runs/${s.parked.id}/plan/approve`, {}],
  ["review", "POST", `/runs/${s.run.id}/review`, {}],
  ["security scan", "POST", `/runs/${s.run.id}/security`, {}],
  ["runbook", "POST", `/runs/${s.run.id}/runbook`, { target: "markdown" }],
];
const refused = (s: Seeded): Action[] => [
  ["screen mockup", "POST", `/runs/${s.run.id}/suggestions/${s.sug.id}/screen-mockup`, {}],
  ["behavior table", "POST", `/runs/${s.run.id}/suggestions/${s.sug.id}/behavior-table`, {}],
  ["remediation draft", "POST", `/runs/${s.run.id}/remediation-draft`, {}],
  ["remediate", "POST", `/runs/${s.run.id}/security/remediate`, { findingId: "f1", action: "push" }],
  ["generate tests", "POST", `/work-items/${s.item.id}/tests/generate`, {}],
  ["baseline estimate", "GET", `/repositories/${s.repo.id}/baseline/estimate`, undefined],
  ["baseline scan", "POST", `/repositories/${s.repo.id}/baseline`, { acknowledgedFileCount: 1 }],
  ["review estimate", "GET", `/repositories/${s.repo.id}/review/estimate`, undefined],
  ["code review", "POST", `/repositories/${s.repo.id}/review`, { acknowledgedFileCount: 1 }],
];
// Starting a run is last: it creates a run on the item.
const start = (s: Seeded): Action => ["start a run", "POST", `/work-items/${s.item.id}/runs`, {}];

const NOT_ENABLED = "M support is not turned on for this workspace.";
const NOT_READY = "M generation is not available yet.";
const UNAVAILABLE = "This step is not available for M repositories yet.";

async function main() {
  const { getTeamForUser } = await import("../../src/services/teamService.js");
  const { canRunMGeneration } = await import("../../src/services/edition.js");
  const { setEdition, OPERATOR_ACTOR } = await import("../set-edition/setEdition.js");
  const routers = await Promise.all(
    ["runs", "tests", "baseline", "review", "teams", "vistaSettings"].map(async (r) => (await import(`../../src/routes/${r}.js`)).default),
  );
  await cleanup();

  const [teamS] = await db.insert(teamsTable).values({ name: `${P}standard`, ownerUserId: U.adminS }).returning();
  const [teamV] = await db.insert(teamsTable).values({ name: `${P}vista`, ownerUserId: U.adminV }).returning();
  const [teamO] = await db.insert(teamsTable).values({ name: `${P}other`, ownerUserId: U.outsider }).returning();
  await db.execute(sql`UPDATE teams SET edition = 'vista' WHERE id = ${teamV.id}`);
  await db.insert(teamMembersTable).values([
    { teamId: teamS.id, userId: U.adminS, role: "admin" },
    { teamId: teamV.id, userId: U.adminV, role: "admin" },
    { teamId: teamV.id, userId: U.memberV, role: "member" },
    { teamId: teamO.id, userId: U.outsider, role: "admin" },
  ]);
  const mS = await seedProject("ms", U.adminS, teamS.id, M_VISTA);
  const mV = await seedProject("mv", U.memberV, teamV.id, M_VISTA);
  const nV = await seedProject("nv", U.memberV, teamV.id, NODE);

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
  const mGateSays = (r: { status: number; body: Record<string, unknown> }) => {
    const code = (r.body.failure as { code?: string } | undefined)?.code ?? "";
    return r.status === 409 && /^m_(not_enabled|generation_unavailable|action_unavailable)$/.test(code) ? String(r.body.error) : null;
  };
  const switchOf = async (teamId: number) =>
    ((await db.execute(sql`SELECT m_generation AS m FROM teams WHERE id = ${teamId}`)).rows[0] as { m: boolean }).m;

  try {
    // --- a. switch off ------------------------------------------------------------------
    check("a. setup: the switch is off by default", (await switchOf(teamV.id)) === false && (await canRunMGeneration(mV.project.id)) === false);
    const offWrong: string[] = [];
    for (const [name, m, p, b] of [...allowed(mV), ...refused(mV), start(mV)]) {
      const said = mGateSays(await call(U.adminV, m, p, b));
      if (said !== NOT_READY) offWrong.push(`${name}:${said}`);
    }
    check("a. switch off: every M action is refused as in M-1", offWrong.length === 0, offWrong.join("; "));

    // --- d (first half). the operator turns it on -----------------------------------------
    const lines: string[] = [];
    const say = (l: string) => lines.push(l);
    const auditCount = async () =>
      ((await db.execute(sql`SELECT count(*)::int AS n FROM audit_log WHERE action = 'workspace.m_generation_changed' AND entity_id IN (${teamS.id}, ${teamV.id})`)).rows[0] as { n: number }).n;
    const dry = await setEdition({ workspaceId: teamV.id, edition: null, mGeneration: true, apply: false }, say);
    check("d. a dry run reports and changes nothing", dry === "would_change" && (await switchOf(teamV.id)) === false && (await auditCount()) === 0, lines.join(" | "));
    const onS = await setEdition({ workspaceId: teamS.id, edition: null, mGeneration: true, apply: true }, say);
    check("d. the script refuses the switch on a Standard workspace", onS === "refused" && (await switchOf(teamS.id)) === false && (await auditCount()) === 0);
    const on = await setEdition({ workspaceId: teamV.id, edition: null, mGeneration: true, apply: true }, say);
    const [entry] = await db.select().from(auditLogTable).where(and(eq(auditLogTable.action, "workspace.m_generation_changed"), eq(auditLogTable.entityId, teamV.id)));
    check("d. a real run turns it on, with one audit entry by the operator", on === "changed" && (await switchOf(teamV.id)) === true && (await auditCount()) === 1 && entry?.userId === OPERATOR_ACTOR, JSON.stringify(entry?.metadata));
    const leave = await setEdition({ workspaceId: teamV.id, edition: "standard", apply: true }, say);
    check("d. the workspace cannot leave VistA while the switch is on", leave === "refused" && (await switchOf(teamV.id)) === true);
    check("d. the script prints no user id or email", !lines.some((l) => /user_|@/.test(l)));

    // --- b. switch on in VistA ------------------------------------------------------------
    check("b. the one function answers yes for the VistA project", (await canRunMGeneration(mV.project.id)) === true);
    const passWrong: string[] = [];
    for (const [name, m, p, b] of [...allowed(mV), start(mV)]) {
      const r = await call(U.adminV, m, p, b);
      if (mGateSays(r) !== null) passWrong.push(`${name}:${r.status}:${String(r.body.error).slice(0, 60)}`);
    }
    check("b. switch on: planning, generation, review, the security scan and the runbook pass the M gate", passWrong.length === 0, passWrong.join("; "));
    const refuseWrong: string[] = [];
    for (const [name, m, p, b] of refused(mV)) {
      const said = mGateSays(await call(U.adminV, m, p, b));
      if (said !== UNAVAILABLE) refuseWrong.push(`${name}:${said}`);
    }
    check("b. switch on: tests, both whole-repository scans, mockup, behavior table and remediation are refused in words", refuseWrong.length === 0, refuseWrong.join("; "));
    const nGate: string[] = [];
    for (const [name, m, p, b] of [...allowed(nV), ...refused(nV)]) if (mGateSays(await call(U.adminV, m, p, b)) !== null) nGate.push(name);
    check("b. a non-M repository in the same workspace never meets the M gate", nGate.length === 0, nGate.join(","));

    // --- c. switch set on a Standard workspace by hand ----------------------------------------
    await db.execute(sql`UPDATE teams SET m_generation = true WHERE id = ${teamS.id}`);
    const stdWrong: string[] = [];
    for (const [name, m, p, b] of [...allowed(mS), ...refused(mS), start(mS)]) {
      const said = mGateSays(await call(U.adminS, m, p, b));
      if (said !== NOT_ENABLED) stdWrong.push(`${name}:${said}`);
    }
    check("c. the switch on a Standard workspace changes nothing: still not turned on", stdWrong.length === 0 && (await canRunMGeneration(mS.project.id)) === false, stdWrong.join("; "));
    await db.execute(sql`UPDATE teams SET m_generation = false WHERE id = ${teamS.id}`);

    // --- d (second half). no route sets it -----------------------------------------------------
    const tries: Array<[string, string, unknown]> = [
      ["PATCH", `/teams/${teamV.id}/settings`, { mGeneration: false, m_generation: false }],
      ["PUT", `/teams/${teamV.id}/settings`, { mGeneration: false, agentKeySource: "workspace_keys" }],
      ["POST", `/teams/${teamV.id}/m-generation`, { on: false }],
      ["PATCH", `/teams/${teamV.id}`, { mGeneration: false }],
      ["POST", "/teams/switch", { teamId: teamV.id, mGeneration: false }],
      ["PUT", `/projects/${mV.project.id}/vista-settings`, { mGeneration: false, release: null }],
    ];
    for (const who of [U.adminV, U.memberV, U.outsider]) for (const [m, p, b] of tries) await call(who, m, p, b);
    check("d. no request by an admin, a member or an outsider changes the switch", (await switchOf(teamV.id)) === true);

    // --- e. release settings ------------------------------------------------------------------
    const release = { packageVersion: "1.0", patchId: "zzx*1.0*12", siteProgrammer: "SAMPLE/AB", testNaming: "zz" };
    const releaseAudits = async () =>
      (await db.select().from(auditLogTable).where(and(eq(auditLogTable.action, "project.vista_release_changed"), eq(auditLogTable.entityId, mV.project.id))));
    const auditsBefore = (await releaseAudits()).length;
    const readM = await call(U.memberV, "GET", `/projects/${mV.project.id}/vista-settings`);
    check("e. a member reads the settings, read only, with no release set", readM.status === 200 && readM.body.canEdit === false && readM.body.release === null);
    const memberPut = await call(U.memberV, "PUT", `/projects/${mV.project.id}/vista-settings`, { release });
    check("e. a member cannot change them", memberPut.status === 403);
    const outsiderGet = await call(U.outsider, "GET", `/projects/${mV.project.id}/vista-settings`);
    const outsiderPut = await call(U.outsider, "PUT", `/projects/${mV.project.id}/vista-settings`, { release });
    check("e. an outsider gets not found, reading or writing", outsiderGet.status === 404 && outsiderPut.status === 404);
    const bad = await call(U.adminV, "PUT", `/projects/${mV.project.id}/vista-settings`, { release: { ...release, patchId: "ZZX*2.0*12" } });
    check("e. a patch id whose version disagrees is refused in words", bad.status === 400 && (bad.body.failure as { code?: string })?.code === "vista_release_invalid");
    const put = await call(U.adminV, "PUT", `/projects/${mV.project.id}/vista-settings`, { release });
    const after = await call(U.adminV, "GET", `/projects/${mV.project.id}/vista-settings`);
    const saved = after.body.release as Record<string, string> | null;
    check("e. an admin saves them, upper-cased", put.status === 200 && saved?.patchId === "ZZX*1.0*12" && saved?.siteProgrammer === "SAMPLE/AB" && saved?.testNaming === "zz", `${put.status} ${put.text} ${after.text}`);
    check("e. ...and the owned list is untouched", (after.body.owned ?? null) === null);
    const audits = await releaseAudits();
    check("e. every change is audited, the refused ones not", audits.length === auditsBefore + 1 && audits.every((a) => a.userId === U.adminV), `${auditsBefore} -> ${audits.length}`);

    // --- f. the run page ---------------------------------------------------------------------
    type RunPage = { mRun?: { earlyAccess: string } | null; suggestions?: Array<{ mView?: { checks: string[]; needed: string[]; notes: string[] } | null }> };
    const page = (await call(U.memberV, "GET", `/runs/${mV.run.id}`)).body as RunPage;
    const view = page.suggestions?.[0]?.mView;
    check("f. an M run carries the early access line", page.mRun?.earlyAccess === "M generation is in early access. Results are not yet measured.");
    check("f. the stored needed list is shown, unknown kinds dropped", JSON.stringify(view?.needed) === JSON.stringify(["Option: A menu option for the new count report"]), JSON.stringify(view?.needed));
    const checks = (view?.checks ?? []).join("\n");
    check(
      // M-3e: the needed item is in its own list only, never repeated here.
      "f. the person checks name the patch, the call into another package, the tests and XINDEX, and do not repeat the needed item",
      /ZZX\*1\.0\*12/.test(checks) && !/Option: A menu option/.test(checks) && /EN\^DIC in VA FILEMAN/.test(checks) && /unit tests/.test(checks) && /XINDEX/.test(checks),
      checks,
    );
    check("f. the do-not-modify note is shown", view?.notes.length === 1 && /should not be modified/.test(view.notes[0]));
    check("f. nothing on the page calls the change compliant, correct or safe", !/\b(compliant|correct|safe)\b/i.test(JSON.stringify({ mRun: page.mRun, view })));
    const other = (await call(U.memberV, "GET", `/runs/${nV.run.id}`)).body as RunPage;
    check("f. a run on another language carries no M blocks", other.mRun === null && other.suggestions?.[0]?.mView === null);
    const outsiderRun = await call(U.outsider, "GET", `/runs/${mV.run.id}`);
    check("f. an outsider gets not found", outsiderRun.status === 404 && !outsiderRun.text.includes("early access"));
    check("f. no outside service was called", outbound.length === 0, outbound.join(","));

    // --- g. ----------------------------------------------------------------------------------
    const stripped = texts.map((t) => t.replace(/"(userId|runByUserId|approvedByUserId)":"[^"]*"/g, ""));
    const leaked = stripped.filter((t) => t.includes("user_m3a") || /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/.test(t));
    check("g. no response names a user id outside a handle, or an email address", leaked.length === 0, leaked[0]?.slice(0, 160));

    // Turn it back off, audited.
    const off = await setEdition({ workspaceId: teamV.id, edition: null, mGeneration: false, apply: true }, say);
    check("d. the script turns it off again, audited", off === "changed" && (await switchOf(teamV.id)) === false && (await auditCount()) === 2);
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
