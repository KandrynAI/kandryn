/**
 * M-3d data-layer checks: which VistA packages an M run touches, worked out
 * from the routine index, against a real database and the real runs router,
 * with every outside service faked.
 *
 *   a. one package, owned: one line, marked owned
 *   b. two packages, one not owned, and a call into a third; a candidate that
 *      changed a package the plan did not name carries the stray; the runbook
 *      carries the lines near its top
 *   c. a planner decline (real run pipeline): "Packages considered" on the
 *      page, in the runbook and in the manifest
 *   d. a repository with no package list: "No package (by folder)" with the folder
 *   e. the manifest carries the touched list for the measurement harness
 *   f. a member and an admin see the same lines; an outsider gets not found
 *   g. a non-M run and an M run with M generation off show none of this
 *
 * Needs DATABASE_URL and a throwaway CONFIG_ENCRYPTION_KEY (see
 * ../sequence-verify/README.md). Creates and deletes only its own rows,
 * prefixed `m3d-verify-`. Every routine and package name is made up.
 *
 *   CLERK_SECRET_KEY=sk_test_x CONFIG_ENCRYPTION_KEY=<64 hex> \
 *     DATABASE_URL=postgres://... pnpm exec tsx scripts/m3d-verify/m3d.ts
 */
import type { AddressInfo } from "node:net";
import { eq, inArray, like, sql } from "drizzle-orm";
import express from "express";
import pino from "pino";
import {
  auditLogTable,
  changePlanFilesTable,
  changePlansTable,
  codeIndexBuildsTable,
  codePackagesTable,
  codeUnitsTable,
  db,
  pool,
  projectsTable,
  repositoriesTable,
  runsTable,
  suggestionFilesTable,
  suggestionsTable,
  tasksTable,
  teamIntegrationsTable,
  teamMembersTable,
  teamsTable,
} from "@workspace/db";

const P = "m3d-verify-";
const U = { admin: `${P}admin`, member: `${P}member`, outsider: `${P}outsider` };

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
let plannerReply = "";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const req = input instanceof Request ? input : null;
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  let body = "";
  if (typeof init?.body === "string") body = init.body;
  else if (req) body = await req.clone().text().catch(() => "");
  if (url.hostname === "api.clerk.com") {
    const id = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    return json({ object: "user", id, first_name: "Pat", last_name: id.slice(P.length), username: null, email_addresses: [], phone_numbers: [], web3_wallets: [], external_accounts: [], created_at: 0, updated_at: 0 });
  }
  if (url.hostname === "api.anthropic.com" && url.pathname.endsWith("/messages")) {
    const b = JSON.parse(body) as { model: string };
    return json({ id: "m", type: "message", role: "assistant", model: b.model, content: [{ type: "text", text: plannerReply }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } });
  }
  if (url.hostname === "api.github.com") {
    const p = decodeURIComponent(url.pathname);
    if (/\/git\/trees\//.test(p)) return json({ sha: "t", tree: [], truncated: false });
    if (/\/git\/ref\/heads\//.test(p) || /\/branches\//.test(p)) return json({ ref: "refs/heads/main", object: { sha: "base0" }, name: "main", commit: { sha: "base0" } });
    return json({ message: "Not Found" }, 404);
  }
  return json({ message: "not faked" }, 404);
}) as typeof fetch;

const M_VISTA = { frontend: "none", backend: "vista", database: "unknown", language: "m", testFramework: "none", packageManager: "none" };
const NODE = { frontend: "react", backend: "express", database: "postgres", language: "typescript", testFramework: "node", packageManager: "pnpm" };
const rpath = (folder: string, name: string) => `Packages/${folder}/Routines/${name}.m`;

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

type Unit = { name: string; folder: string; pkg: string | null; source: "packages_csv" | "folder"; calls?: string[]; description?: string };

async function seedProject(name: string, teamId: number, stack: object, opts: { units?: Unit[]; packages?: { name: string; folder: string; prefixes: string[] }[]; owned?: object } = {}) {
  const [project] = await db
    .insert(projectsTable)
    .values({ userId: U.admin, name: `${P}${name}`, plmProvider: "jira", plmProjectKey: name.toUpperCase(), teamId, visibility: "team", confidenceThreshold: "0", ...(opts.owned ? { vistaOwned: opts.owned as never } : {}) })
    .returning();
  const [repo] = await db
    .insert(repositoriesTable)
    .values({ userId: U.admin, name: `${P}${name}-repo`, provider: "github", url: `https://github.com/example/${P}${name}`, defaultBranch: "main", projectId: project.id, stackProfile: stack as never })
    .returning();
  if (opts.units) {
    const [build] = await db
      .insert(codeIndexBuildsTable)
      .values({ userId: U.admin, repositoryId: repo.id, language: "m", status: "built", trigger: "connect", sourceRef: "base0", paths: opts.units.map((u) => rpath(u.folder, u.name)), finishedAt: new Date() })
      .returning();
    for (const u of opts.units) {
      const text = `${u.name} ${u.description ?? ""}`;
      await db.insert(codeUnitsTable).values({
        buildId: build.id,
        repositoryId: repo.id,
        userId: U.admin,
        language: "m",
        key: `m:routine:${u.name}`,
        path: rpath(u.folder, u.name),
        name: u.name,
        package: u.pkg,
        packageSource: u.source,
        description: u.description ?? null,
        calls: (u.calls ?? []).map((c) => [`m:entry:EN^${c}`, "EN", "d", 3]) as never,
        calleeKeys: (u.calls ?? []).flatMap((c) => [`m:entry:EN^${c}`, `m:routine:${c}`]),
        search: sql`to_tsvector('simple', ${text})` as unknown as string,
      });
    }
    for (const p of opts.packages ?? []) {
      await db.insert(codePackagesTable).values({ buildId: build.id, repositoryId: repo.id, userId: U.admin, name: p.name, folder: p.folder, prefixes: p.prefixes });
    }
  }
  const [item] = await db
    .insert(tasksTable)
    .values({ userId: U.admin, projectId: project.id, repositoryId: repo.id, title: "Show the sample appointment list", acceptanceCriteria: "The list shows HELD.", externalId: `${name.toUpperCase()}-1`, source: "manual", type: "task", itemType: "task", status: "open", priority: "medium" })
    .returning();
  return { project, repo, item };
}

/** A finished run with a plan and candidates, written directly (no model involved). */
async function seedRun(p: Awaited<ReturnType<typeof seedProject>>, plan: string[], candidates: string[][]) {
  const [run] = await db
    .insert(runsTable)
    .values({ userId: U.admin, runByUserId: U.admin, projectId: p.project.id, workItemId: p.item.id, repositoryId: p.repo.id, status: "succeeded", trigger: "manual" })
    .returning();
  const [planRow] = await db.insert(changePlansTable).values({ runId: run.id, revision: 1, status: "ready", candidateFiles: plan.map((path) => ({ path, symbols: [], source: "code_index" })) }).returning();
  if (plan.length) {
    await db.insert(changePlanFilesTable).values(plan.map((filePath, seq) => ({ planId: planRow.id, seq, op: "edit" as const, filePath, rationale: "the list", addedByUser: false, inCandidates: true })));
  }
  const ids: number[] = [];
  for (const [i, files] of candidates.entries()) {
    const [s] = await db.insert(suggestionsTable).values({ runId: run.id, agent: i === 0 ? "claude" : "openai", model: "x", explanation: "Adds HELD.", language: "mumps", score: 8 - i }).returning();
    ids.push(s.id);
    await db.insert(suggestionFilesTable).values(
      files.map((filePath, seq) => ({ suggestionId: s.id, seq, op: "edit" as const, filePath, content: "ZZ ;x\n ;;1.0\n", resolved: true, applyStatus: "applied" as const, linesAdded: 1, linesRemoved: 0 })),
    );
  }
  return { run, ids };
}

async function main() {
  const { getTeamForUser } = await import("../../src/services/teamService.js");
  const { encryptSecret } = await import("../../src/services/configCrypto.js");
  const { executeRun } = await import("../../src/services/runService.js");
  const { recordMPackages } = await import("../../src/services/mGen/runPackages.js");
  const router = (await import("../../src/routes/runs.js")).default;
  await cleanup();

  const [teamV] = await db.insert(teamsTable).values({ name: `${P}vista`, ownerUserId: U.admin }).returning();
  const [teamOff] = await db.insert(teamsTable).values({ name: `${P}vista-off`, ownerUserId: U.admin }).returning();
  const [teamS] = await db.insert(teamsTable).values({ name: `${P}standard`, ownerUserId: U.admin }).returning();
  const [teamO] = await db.insert(teamsTable).values({ name: `${P}other`, ownerUserId: U.outsider }).returning();
  await db.execute(sql`UPDATE teams SET edition = 'vista', m_generation = true WHERE id = ${teamV.id}`);
  await db.execute(sql`UPDATE teams SET edition = 'vista', m_generation = false WHERE id = ${teamOff.id}`);
  await db.insert(teamMembersTable).values([
    { teamId: teamV.id, userId: U.admin, role: "admin" },
    { teamId: teamV.id, userId: U.member, role: "member" },
    { teamId: teamOff.id, userId: U.admin, role: "admin" },
    { teamId: teamS.id, userId: U.admin, role: "admin" },
    { teamId: teamO.id, userId: U.outsider, role: "admin" },
  ]);
  await db.insert(teamIntegrationsTable).values(
    [
      ["ANTHROPIC_API_KEY", "m3d-anthropic"],
      ["OPENAI_API_KEY", "m3d-openai"],
      ["GITHUB_TOKEN", "m3d-github"],
    ].map(([key, value]) => ({ teamId: teamV.id, key, value: encryptSecret(value), setBy: U.admin })),
  );

  const units: Unit[] = [
    { name: "ZZSA1", folder: "Sample Appointments", pkg: "Sample Appointments", source: "packages_csv", calls: ["ZZKN1", "ZZSA2"], description: "sample appointment list" },
    { name: "ZZSA2", folder: "Sample Appointments", pkg: "Sample Appointments", source: "packages_csv", description: "sample appointment list display" },
    { name: "ZZSB1", folder: "Sample Billing", pkg: "Sample Billing", source: "packages_csv", description: "sample billing" },
    { name: "ZZSC1", folder: "Sample Clinic", pkg: "Sample Clinic", source: "packages_csv", description: "sample clinic" },
    { name: "ZZKN1", folder: "Sample Kernel", pkg: "Sample Kernel", source: "packages_csv", description: "sample kernel utility" },
  ];
  const packages = [
    { name: "Sample Appointments", folder: "Sample Appointments", prefixes: ["ZZSA"] },
    { name: "Sample Billing", folder: "Sample Billing", prefixes: ["ZZSB"] },
    { name: "Sample Clinic", folder: "Sample Clinic", prefixes: ["ZZSC"] },
    { name: "Sample Kernel", folder: "Sample Kernel", prefixes: ["ZZKN"] },
  ];
  const vista = await seedProject("vista", teamV.id, M_VISTA, { units, packages, owned: { packages: ["Sample Appointments"], prefixes: [] } });
  const nolist = await seedProject("nolist", teamV.id, M_VISTA, {
    units: [{ name: "ZZSA1", folder: "Sample Appointments", pkg: "Sample Appointments", source: "folder" }],
  });
  const off = await seedProject("off", teamOff.id, M_VISTA, { units, packages });
  const std = await seedProject("standard", teamS.id, NODE);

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
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const get = async (as: string, path: string) => {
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
  type Ref = { name: string | null; folder: string | null; owned: boolean };
  type Page = { mRun?: { packages?: { status: string; touched: { items: Ref[] }; callsInto: { items: Ref[] }; considered: { items: Ref[] } | null; unavailable: unknown } | null; packageStray?: { code: string } } | null; suggestions?: Array<{ id: number; mStrays?: Ref[] | null }> };
  const names = (l: { items: Ref[] } | null | undefined) => (l?.items ?? []).map((i) => `${i.name ?? `folder:${i.folder}`}/${i.owned ? "owned" : "not"}`).join(",");

  try {
    // --- a. one package, owned ---------------------------------------------------------
    const a = await seedRun(vista, [rpath("Sample Appointments", "ZZSA2")], [[rpath("Sample Appointments", "ZZSA2")]]);
    const pa = (await get(U.member, `/runs/${a.run.id}`)).body as Page;
    check(
      "a. one package, owned: one line, marked owned, no calls into, no stray",
      names(pa.mRun?.packages?.touched) === "Sample Appointments/owned" && names(pa.mRun?.packages?.callsInto) === "" && pa.suggestions?.[0]?.mStrays === null,
      JSON.stringify(pa.mRun?.packages),
    );

    // --- b. two packages, a call into a third, a stray ----------------------------------
    const b = await seedRun(
      vista,
      [rpath("Sample Appointments", "ZZSA1"), rpath("Sample Billing", "ZZSB1")],
      [
        [rpath("Sample Appointments", "ZZSA1"), rpath("Sample Billing", "ZZSB1")],
        [rpath("Sample Appointments", "ZZSA1"), rpath("Sample Clinic", "ZZSC1")],
      ],
    );
    const member = await get(U.member, `/runs/${b.run.id}`);
    const pb = member.body as Page;
    check(
      "b. two packages, one not owned, plus the one a candidate strayed into",
      names(pb.mRun?.packages?.touched) === "Sample Appointments/owned,Sample Billing/not,Sample Clinic/not",
      names(pb.mRun?.packages?.touched),
    );
    check("b. calls into the third package the changed routines call but do not change", names(pb.mRun?.packages?.callsInto) === "Sample Kernel/not", names(pb.mRun?.packages?.callsInto));
    const byId = new Map((pb.suggestions ?? []).map((s) => [s.id, s]));
    check(
      "b. the candidate that changed a package the plan did not name carries it; the other does not",
      byId.get(b.ids[0])?.mStrays === null && names({ items: byId.get(b.ids[1])?.mStrays ?? [] }) === "Sample Clinic/not" && pb.mRun?.packageStray?.code === "m_package_outside_plan",
      JSON.stringify([...byId.values()].map((s) => s.mStrays)),
    );

    // --- f. member and admin alike; outsider not found -----------------------------------
    const admin = await get(U.admin, `/runs/${b.run.id}`);
    check(
      "f. a member and an admin see the same lines",
      JSON.stringify((admin.body as Page).mRun?.packages) === JSON.stringify(pb.mRun?.packages) && JSON.stringify((admin.body as Page).suggestions?.map((s) => s.mStrays)) === JSON.stringify(pb.suggestions?.map((s) => s.mStrays)),
    );
    const out = await get(U.outsider, `/runs/${b.run.id}`);
    check("f. an outsider gets not found, and no package name", out.status === 404 && !out.text.includes("Sample"), `${out.status} ${out.text.slice(0, 120)}`);

    // --- e. the manifest, for the measurement harness ------------------------------------
    await recordMPackages(b.run.id);
    const [mb] = await db.select({ m: runsTable.contextManifest }).from(runsTable).where(eq(runsTable.id, b.run.id));
    const mp = (mb.m as { mPackages?: { touched: { items: Ref[] }; callsInto: { items: Ref[] }; strayCandidates: number } } | null)?.mPackages;
    check(
      "e. context_manifest.mPackages carries the touched list, the calls and the stray count",
      names(mp?.touched) === "Sample Appointments/owned,Sample Billing/not,Sample Clinic/not" && names(mp?.callsInto) === "Sample Kernel/not" && mp?.strayCandidates === 1,
      JSON.stringify(mp),
    );

    // --- c. a planner decline through the real pipeline ------------------------------------
    plannerReply = JSON.stringify({ files: [], decline: "The list is a data extract definition, not a routine.", needed: [{ kind: "data_export", text: "Add HELD to the list by hand." }] });
    const [runC] = await db
      .insert(runsTable)
      .values({ userId: U.admin, runByUserId: U.admin, projectId: vista.project.id, workItemId: vista.item.id, repositoryId: vista.repo.id, status: "queued", trigger: "manual" })
      .returning();
    await executeRun(runC.id);
    const [afterC] = await db.select().from(runsTable).where(eq(runsTable.id, runC.id));
    const [planC] = await db.select().from(changePlansTable).where(eq(changePlansTable.runId, runC.id));
    const offered = (planC?.candidateFiles ?? []).map((c) => c.path);
    const pc = (await get(U.member, `/runs/${runC.id}`)).body as Page;
    const considered = names(pc.mRun?.packages?.considered);
    check(
      "c. a declined run shows Packages considered from what the planner was offered, and no Packages touched",
      afterC.status === "succeeded" && offered.length > 0 && considered.length > 0 && considered.includes("Sample Appointments/owned") && names(pc.mRun?.packages?.touched) === "",
      `status ${afterC.status} ${afterC.error} offered ${offered.join(",")} considered ${considered}`,
    );
    const book = afterC.runbook ?? "";
    check(
      "c. the runbook carries Packages considered near its top, before the reason",
      /^# No code change proposed/.test(book) && book.indexOf("Packages considered: ") > 0 && book.indexOf("Packages considered: ") < book.indexOf("## Why"),
      book.slice(0, 300),
    );
    const mc = (afterC.contextManifest as { mPackages?: { considered: { items: Ref[] } | null } } | null)?.mPackages;
    check("c. the manifest carries the packages considered", names(mc?.considered) === considered, JSON.stringify(mc));

    // --- d. no package list -----------------------------------------------------------
    const d = await seedRun(nolist, [rpath("Sample Appointments", "ZZSA1")], [[rpath("Sample Appointments", "ZZSA1")]]);
    const pd = (await get(U.member, `/runs/${d.run.id}`)).body as Page;
    check(
      "d. a repository with no package list shows No package (by folder) with the folder",
      names(pd.mRun?.packages?.touched) === "folder:Sample Appointments/not",
      JSON.stringify(pd.mRun?.packages?.touched),
    );

    // --- d2. no usable index ------------------------------------------------------------
    await db.delete(codeIndexBuildsTable).where(eq(codeIndexBuildsTable.repositoryId, nolist.repo.id));
    const pd2 = (await get(U.member, `/runs/${d.run.id}`)).body as Page;
    check(
      "d. with no usable routine index the page says the packages could not be worked out",
      pd2.mRun?.packages?.status === "no_index" && (pd2.mRun.packages.unavailable as { code?: string } | null)?.code === "m_packages_unknown",
      JSON.stringify(pd2.mRun?.packages),
    );

    // --- g. not for other languages, nor with M generation off -------------------------
    const g1 = await seedRun(std, ["src/a.ts"], [["src/a.ts"]]);
    const pg1 = await get(U.admin, `/runs/${g1.run.id}`);
    check(
      "g. a non-M run carries no package lines",
      pg1.status === 200 && (pg1.body as Page).mRun === null && (pg1.body as Page).suggestions?.every((s) => s.mStrays == null) === true && !pg1.text.includes("Packages"),
      pg1.text.slice(0, 200),
    );
    const g2 = await seedRun(off, [rpath("Sample Appointments", "ZZSA1")], [[rpath("Sample Clinic", "ZZSC1")]]);
    const pg2 = (await get(U.admin, `/runs/${g2.run.id}`)).body as Page;
    check(
      "g. an M run where M generation is off carries none of it",
      pg2.mRun != null && pg2.mRun.packages === null && pg2.suggestions?.every((s) => s.mStrays == null) === true,
      JSON.stringify(pg2.mRun),
    );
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
