/**
 * M-4 data-layer checks: the standards checker's findings on the run page,
 * against a real database and the real runs router.
 *
 *   a. findings made by the checker are stored on the file row with rule id,
 *      line, severity and origin only: no line text in the row
 *   b. an admin and a member of the project's workspace both see the
 *      "Standards checks" section, new findings first, and the per-run counts
 *   c. an outsider gets not found, with nothing of the section
 *   d. a run on another language in the same workspace carries none of it
 *   e. no response carries the line text, and no outside service is called
 *
 * Needs DATABASE_URL (see ../sequence-verify/README.md). Creates and deletes
 * only its own rows, prefixed `m4-verify-`. No model is called: any outbound
 * request is answered 404 by the fake below.
 *
 *   DATABASE_URL=postgres://... pnpm exec tsx scripts/m4-verify/m4.ts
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
import type { SuggestionFile } from "../../../../shared/types/codeSuggestion.js";

const P = "m4-verify-";
const U = { admin: "user_m4admin", member: "user_m4member", outsider: "user_m4outsider" };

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
  if (url.hostname !== "api.clerk.com") outbound.push(url.hostname);
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const M_VISTA = { frontend: "none", backend: "vista", database: "unknown", language: "m", testFramework: "none", packageManager: "none" };
const NODE = { frontend: "react", backend: "nodejs", database: "postgresql", language: "typescript", testFramework: "jest", packageManager: "npm" };
const L1 = "ZZXDEMO ;SAMPLE/AB - COUNT ;01/02/2026";
const L2 = " ;;1.0;SAMPLE PACKAGE;**4**;Jan 02, 2026;Build 3";
const BEFORE = [L1, L2, "COUNT(L) ;", " S QZOLD=1 ", " Q 0", ""].join("\n");
// A trailing blank (already there), plus a lowercase command and an unbalanced quote (new).
const AFTER = [L1, L2, "COUNT(L) ;", " S QZOLD=1 ", " s QZNEWB=2", ' W "QZNEWC', " Q 0", ""].join("\n");
const PATH = "Packages/Sample/Routines/ZZXDEMO.m";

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

async function seedRun(name: string, owner: string, teamId: number, stack: object, files: SuggestionFile[], manifest: object | null) {
  const [project] = await db
    .insert(projectsTable)
    .values({ userId: owner, name: `${P}${name}`, plmProvider: "jira", plmProjectKey: name.toUpperCase(), teamId, visibility: "team" })
    .returning();
  const [repo] = await db
    .insert(repositoriesTable)
    .values({ userId: owner, name: `${P}${name}-repo`, provider: "github", url: `https://github.com/example/${P}${name}`, defaultBranch: "main", projectId: project.id, stackProfile: stack })
    .returning();
  const [item] = await db
    .insert(tasksTable)
    .values({ userId: owner, projectId: project.id, repositoryId: repo.id, title: `${P}${name} item`, externalId: `${name.toUpperCase()}-1`, source: "manual", type: "task", itemType: "task", status: "open", priority: "medium" })
    .returning();
  const [run] = await db
    .insert(runsTable)
    .values({ userId: owner, runByUserId: owner, projectId: project.id, workItemId: item.id, repositoryId: repo.id, status: "succeeded", trigger: "manual" })
    .returning();
  if (manifest) await db.execute(sql`UPDATE runs SET context_manifest = ${JSON.stringify(manifest)}::jsonb WHERE id = ${run.id}`);
  const [sug] = await db.insert(suggestionsTable).values({ runId: run.id, agent: "claude", explanation: "x", language: "mumps" }).returning();
  await db.insert(suggestionFilesTable).values(
    files.map((f, i) => ({ suggestionId: sug.id, seq: i, op: f.op, filePath: f.filePath, content: f.content, resolved: true, applyStatus: f.applyStatus, applyDetail: f.applyDetail ?? null })),
  );
  return { project, run, sug };
}

async function main() {
  const { getTeamForUser } = await import("../../src/services/teamService.js");
  const { applyStandardsChecks, mStandardsTotals } = await import("../../src/services/mGen/standardsChecks.js");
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

  const logs: string[] = [];
  const sink = { warn: (o: Record<string, unknown>, m: string) => void logs.push(`${JSON.stringify(o)} ${m}`) };
  const file = {
    seq: 0, op: "edit", filePath: PATH, content: AFTER, hunks: null, sourceBlobSha: null, diff: null, resolved: true,
    applyStatus: "applied", applyError: null, applyReason: null, applyDetail: null, deviationReason: null, linesAdded: 2, linesRemoved: 0,
  } as unknown as SuggestionFile;
  const checked = await applyStandardsChecks(M_VISTA, [file], async (p) => (p === PATH ? { content: BEFORE, sha: "s" } : null), null, sink);
  const totals = mStandardsTotals([{ agent: "claude", files: checked.files }]);
  const mV = await seedRun("mv", U.member, teamV.id, M_VISTA, checked.files, { version: 2, mStandards: totals });
  const nV = await seedRun("nv", U.member, teamV.id, NODE, [{ ...file, filePath: "src/a.ts", content: "const a = 1;\n" }], null);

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
  const call = async (as: string, path: string) => {
    const res = await realFetch(`http://127.0.0.1:${port}${path}`, { headers: { "x-as": as } });
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text);
    } catch {
      /* empty */
    }
    return { status: res.status, body, text };
  };

  try {
    // --- a. stored -----------------------------------------------------------------------
    const [row] = await db.select({ d: suggestionFilesTable.applyDetail }).from(suggestionFilesTable).where(eq(suggestionFilesTable.suggestionId, mV.sug.id));
    const stored = JSON.stringify(row?.d ?? null);
    const findings = (row?.d as { mCheck?: { findings: { ruleId: string; origin: string }[] } } | null)?.mCheck?.findings ?? [];
    check(
      "a. the row holds rule id, line, severity and origin: two new, one already there",
      findings.filter((f) => f.origin === "new").length === 2 && findings.filter((f) => f.origin === "existing").length === 1,
      stored,
    );
    check("a. no line text in the stored findings or the log", !/QZ(OLD|NEWB|NEWC)/.test(stored) && !/QZ/.test(logs.join("\n")));

    // --- b. admin and member ---------------------------------------------------------------
    type Page = {
      mRun?: { standards?: { newFatal: number; newStandard: number } | null } | null;
      suggestions?: Array<{ mView?: { standards?: { heading: string; state: string; newFindings: { severity: string }[]; existingLine: string | null } } | null }>;
    };
    for (const [who, label] of [[U.admin, "an admin"], [U.member, "a member"]] as const) {
      const r = await call(who, `/runs/${mV.run.id}`);
      const page = r.body as Page;
      const s = page.suggestions?.[0]?.mView?.standards;
      check(
        `b. ${label} sees the Standards checks section, fatal first, with the collapsed line`,
        r.status === 200 && s?.heading === "Standards checks" && s.state === "new" && s.newFindings.length === 2 && s.newFindings[0].severity === "fatal" && s.existingLine === "1 already in the file before this change",
        `${r.status} ${JSON.stringify(s)?.slice(0, 200)}`,
      );
      check(`b. ${label} sees the per-run counts`, page.mRun?.standards?.newFatal === 1 && page.mRun?.standards?.newStandard === 1, JSON.stringify(page.mRun));
      const section = JSON.stringify({ s, m: page.mRun });
      check(`e. no line text in what ${label} is sent about the checks`, !/QZ/.test(section));
    }

    // --- c. outsider ---------------------------------------------------------------------
    const out = await call(U.outsider, `/runs/${mV.run.id}`);
    check("c. an outsider gets not found, with nothing of the section", out.status === 404 && !out.text.includes("Standards checks") && !out.text.includes("text checks"));

    // --- d. another language ------------------------------------------------------------
    const other = (await call(U.member, `/runs/${nV.run.id}`)).body as Page;
    check("d. a run on another language carries none of it", other.mRun === null && other.suggestions?.[0]?.mView === null);

    // --- f. the per-run counts, written by the run itself ------------------------------
    const { recordMStandards } = await import("../../src/services/runService.js");
    const candidates = [{ agent: "claude", files: checked.files }, { agent: "openai", files: [file] }] as unknown as Parameters<typeof recordMStandards>[1];
    await recordMStandards(nV.run.id, candidates); // a run with no manifest yet (a JSON null)
    await db.execute(sql`UPDATE runs SET context_manifest = '{"version":2,"repositoryFilesRead":3}'::jsonb WHERE id = ${mV.run.id}`);
    await recordMStandards(mV.run.id, candidates);
    const manifests = (await db.execute(sql`SELECT id, context_manifest AS m FROM runs WHERE id IN (${mV.run.id}, ${nV.run.id})`)).rows as { id: number; m: { mStandards?: { newFatal: number; candidates: unknown[] }; repositoryFilesRead?: number } }[];
    const byId = new Map(manifests.map((r) => [r.id, r.m]));
    check(
      "f. the run writes new fatal and new standard counts per candidate to its manifest, keeping what is there",
      byId.get(mV.run.id)?.mStandards?.newFatal === 1 && byId.get(mV.run.id)?.mStandards?.candidates.length === 2 && byId.get(mV.run.id)?.repositoryFilesRead === 3 && byId.get(nV.run.id)?.mStandards?.newFatal === 1,
      JSON.stringify(manifests),
    );

    check("e. no outside service was called", outbound.length === 0, outbound.join(","));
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
