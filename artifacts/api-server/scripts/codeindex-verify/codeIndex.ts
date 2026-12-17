/**
 * Data-layer checks for M-2a (the routine index), against real Postgres,
 * through the real build service and the real routes.
 *
 *   a. building: a fixture M repository with a Packages folder and list, and
 *      one without; packages taken from the list, the folder or the prefix
 *   b. nothing beyond the description line is stored
 *   c. a build that stops mid-way resumes at its cursor and counts once
 *   d. two ticks at once: one claim (raced directly, with the regression
 *      planted), and two dispatcher ticks build one index
 *   e. a rebuild after the default branch moves; the old build is removed
 *   f. nothing is built when the M pack is off: not queued, not built when
 *      turned off after queueing, a non-M repository never
 *   g. never for a project being deleted
 *   h. routes: a member reads the index line and cannot rebuild, an admin
 *      rebuilds, an outsider gets "not found"; no user id in a response
 *   i. the graph service: an M repository is never queued or sent
 *
 * Every routine below is written for this check; none is copied from any
 * real repository. Nothing leaves the machine: the repository host is a fake
 * source, and any other outbound request is answered 404 and recorded.
 *
 * Needs DATABASE_URL with 0070 and 0072 applied (see
 * ../sequence-verify/README.md for the throwaway-Postgres recipe). Truncates
 * the code index tables and repositories; creates its own workspaces and
 * projects, prefixed `ci-verify-`.
 *
 *   DATABASE_URL=postgres://... pnpm exec tsx scripts/codeindex-verify/codeIndex.ts
 */
import type { AddressInfo } from "node:net";
import express from "express";
import pino from "pino";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { auditLogTable, db, pool, projectsTable, teamMembersTable, teamsTable } from "@workspace/db";
import type { IndexSource } from "../../src/services/codeIndexService.js";
import type { ManyRead } from "../../src/services/readMany.js";

const P = "ci-verify-";
const U = { admin: "user_ciadmin", member: "user_cimember", outsider: "user_cioutsider", sadmin: "user_cisadmin" };

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const outbound: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  outbound.push(url.hostname);
  return new Response("{}", { status: 404 });
}) as typeof fetch;

// --- fixture repositories ---------------------------------------------------------

const SECRET_BODY = "CIV-BODY-MARKER-77";
function routineText(name: string, description: string, body: string[] = []): string {
  return [`${name} ;${description}`, ` ;;1.0;FIXTURE;;Jan 01, 2026`, ...body, " Q"].join("\n");
}

/** With a Packages folder and a package list. */
function withPackages(version: number): Record<string, string> {
  const files: Record<string, string> = {
    "Packages.csv": [
      "Package Name,Directory Name,Prefixes,File Numbers",
      "Seed Bank,Seed Bank,SB,9500",
      ",,!SBX,",
      "Weather,Weather,WX,",
    ].join("\n"),
    "Packages/Seed Bank/Routines/SBLOOK.m": routineText("SBLOOK", "seed bank lookups by variety", [
      "FIND(V) ; find a variety",
      ` S X=1 ; ${SECRET_BODY}`,
      " D NOW^WXCLOCK",
    ]),
    "Packages/Seed Bank/Routines/SBSAVE.m": routineText("SBSAVE", "store seed bank entries", [" D FIND^SBLOOK(1)", " S ^SBDATA(1)=2"]),
    "Packages/Weather/Routines/WXCLOCK.m": routineText(
      "WXCLOCK",
      version === 1 ? "weather clock helpers" : "weather clock helpers, second version",
      ["NOW() ; the time", " Q 1"],
    ),
    "Packages/Weather/Routines/NOTM.m": "this file is not an M routine at all\n\n\n",
    "Packages/Weather/README.md": "readme",
    "Packages/Seed Bank/Globals/SB.zwr": "never read",
  };
  if (version === 2) files["Packages/Weather/Routines/WXRAIN.m"] = routineText("WXRAIN", "rain gauge totals");
  return files;
}

/** Flat, no Packages folder and no list. */
const FLAT: Record<string, string> = {
  "src/ABPLAN.m": routineText("ABPLAN", "plan helper", [" D ^ABLOG"]),
  "src/ABLOG.m": routineText("ABLOG", "log helper"),
  "ZZROOT.m": routineText("ZZROOT", "a routine at the root"),
};

/** Many routines, to make a build span more than one read slice. */
function many(n: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < n; i++) out[`rtn/MN${i}.m`] = routineText(`MN${i}`, `generated fixture routine ${i}`);
  return out;
}

type Fixture = { head: string; files: Record<string, string>; delayMs?: number; failPaths?: string[] };
const fixtures = new Map<number, Fixture>();
const requests = new Map<number, number>();

function sourceFor(repo: { id: number }): Promise<IndexSource> {
  const f = () => fixtures.get(repo.id)!;
  return Promise.resolve({
    head: async () => f().head,
    treeAt: async () => ({ paths: Object.keys(f().files), truncated: false }),
    readManyAt: async (paths: string[]) => {
      requests.set(repo.id, (requests.get(repo.id) ?? 0) + 1);
      if (f().delayMs) await new Promise((r) => setTimeout(r, f().delayMs));
      const files = new Map<string, ManyRead>();
      for (const p of paths) {
        if (f().failPaths?.includes(p)) files.set(p, { ok: false, reason: "read_failed" });
        else if (/\.zwr$/.test(p)) files.set(p, { ok: false, reason: "never_read" });
        else files.set(p, p in f().files ? { ok: true, content: f().files[p] } : { ok: false, reason: "missing" });
      }
      return { files, requests: 1 };
    },
  });
}

const M_PROFILE = { language: "m", frontend: "none", backend: "unknown", database: "unknown", testFramework: "unknown", packageManager: "unknown" };
const TS_PROFILE = { language: "typescript", frontend: "react", backend: "nodejs", database: "unknown", testFramework: "jest", packageManager: "npm" };

async function cleanup() {
  await db.execute(sql`TRUNCATE code_units, code_packages, code_index_builds RESTART IDENTITY CASCADE`);
  await db.execute(sql`DELETE FROM repositories WHERE name LIKE ${`${P}%`}`);
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(like(teamsTable.name, `${P}%`));
  const ids = teams.map((t) => t.id);
  await db.delete(projectsTable).where(like(projectsTable.name, `${P}%`));
  if (ids.length) {
    await db.execute(sql`ALTER TABLE audit_log DISABLE TRIGGER USER`);
    await db.delete(auditLogTable).where(inArray(auditLogTable.teamId, ids));
    await db.execute(sql`ALTER TABLE audit_log ENABLE TRIGGER USER`);
    await db.delete(teamMembersTable).where(inArray(teamMembersTable.teamId, ids));
    await db.delete(teamsTable).where(inArray(teamsTable.id, ids));
  }
}

async function main() {
  const svc = await import("../../src/services/codeIndexService.js");
  const { getTeamForUser } = await import("../../src/services/teamService.js");
  const codeIndexRouter = (await import("../../src/routes/codeIndex.js")).default;
  const graphify = await import("../../src/services/graphifyService.js");
  await cleanup();

  // --- workspaces, projects, repositories ------------------------------------------
  const [teamV] = await db.insert(teamsTable).values({ name: `${P}vista`, ownerUserId: U.admin }).returning();
  const [teamS] = await db.insert(teamsTable).values({ name: `${P}standard`, ownerUserId: U.sadmin }).returning();
  const [teamO] = await db.insert(teamsTable).values({ name: `${P}other`, ownerUserId: U.outsider }).returning();
  await db.execute(sql`UPDATE teams SET edition = 'vista' WHERE id IN (${teamV.id}, ${teamO.id})`);
  await db.insert(teamMembersTable).values([
    { teamId: teamV.id, userId: U.admin, role: "admin" },
    { teamId: teamV.id, userId: U.member, role: "member" },
    { teamId: teamS.id, userId: U.sadmin, role: "admin" },
    { teamId: teamO.id, userId: U.outsider, role: "admin" },
  ]);
  const project = async (name: string, owner: string, teamId: number) =>
    (
      await db
        .insert(projectsTable)
        .values({ userId: owner, name: `${P}${name}`, plmProvider: "jira", plmProjectKey: name.toUpperCase(), teamId, visibility: "team" })
        .returning()
    )[0];
  const pV = await project("pv", U.admin, teamV.id);
  const pS = await project("ps", U.sadmin, teamS.id);
  const repo = async (name: string, projectId: number, owner: string, profile: object, files: Record<string, string>, requested = true) => {
    const rows = await db.execute<{ id: number }>(sql`
      INSERT INTO repositories (user_id, name, provider, url, default_branch, project_id, stack_profile, code_index_requested_at)
      VALUES (${owner}, ${`${P}${name}`}, 'github', ${`https://github.com/example/${name}`}, 'main', ${projectId},
              ${JSON.stringify(profile)}::jsonb, ${requested ? sql`now()` : null})
      RETURNING id`);
    const id = rows.rows[0].id;
    fixtures.set(id, { head: "sha-one", files });
    return id;
  };
  const rPkg = await repo("pkg", pV.id, U.admin, M_PROFILE, withPackages(1));
  const rFlat = await repo("flat", pV.id, U.admin, M_PROFILE, FLAT);
  const rStd = await repo("std", pS.id, U.sadmin, M_PROFILE, FLAT);
  const rTs = await repo("ts", pV.id, U.admin, TS_PROFILE, { "src/a.ts": "x" });

  const builds = async (repoId: number) =>
    (await db.execute<{ id: number; status: string; source_ref: string | null; cursor: number; units_indexed: number; units_failed: number; not_units: number; error_code: string | null; trigger: string }>(
      sql`SELECT id, status, source_ref, cursor, units_indexed, units_failed, not_units, error_code, trigger FROM code_index_builds WHERE repository_id = ${repoId} ORDER BY id`,
    )).rows;
  const units = async (buildId: number) =>
    (await db.execute<{ name: string; package: string | null; package_source: string | null; description: string | null }>(
      sql`SELECT name, package, package_source, description FROM code_units WHERE build_id = ${buildId} ORDER BY name`,
    )).rows;
  const far = () => Date.now() + 60_000;

  // --- f. queueing only where the pack is on ------------------------------------------
  const queued = await svc.queueRequestedBuilds();
  check("f. requested M repositories in a VistA workspace are queued", queued === 2, String(queued));
  check("f. an M repository in a Standard workspace is not queued", (await builds(rStd)).length === 0);
  const cleared = await db.execute<{ r: boolean }>(sql`SELECT code_index_requested_at IS NULL AS r FROM repositories WHERE id = ${rStd}`);
  check("f. ...and its request is cleared, nothing built", cleared.rows[0].r === true);
  check("f. a TypeScript repository is never queued", (await builds(rTs)).length === 0 && (await svc.queueBuild(rTs, "admin")) === null);
  check("f. an admin rebuild in a Standard workspace queues nothing", (await svc.queueBuild(rStd, "admin")) === null);

  // --- a, b. building ----------------------------------------------------------------
  const tick1 = await svc.dispatchCodeIndexes(far(), sourceFor);
  const [bPkg] = await builds(rPkg);
  const [bFlat] = await builds(rFlat);
  check("a. one tick builds both", tick1.finished === 2 && bPkg.status === "built" && bFlat.status === "built", JSON.stringify(tick1));
  const uPkg = await units(bPkg.id);
  check("a. every .m file the reader accepts is a routine; the rest are counted, never stored", uPkg.length === 3 && bPkg.not_units === 1, `${uPkg.length} ${bPkg.not_units}`);
  check(
    "a. with a package list, the package comes from it",
    uPkg.every((u) => u.package_source === "packages_csv") && uPkg.find((u) => u.name === "WXCLOCK")?.package === "Weather",
  );
  const pk = await db.execute<{ name: string; prefixes: string[]; excluded_prefixes: string[]; file_numbers: string[] }>(
    sql`SELECT name, prefixes, excluded_prefixes, file_numbers FROM code_packages WHERE build_id = ${bPkg.id} ORDER BY name`,
  );
  check(
    "a. the package list is stored: name, prefixes, exclusions, file numbers",
    pk.rows.length === 2 && pk.rows[0].name === "Seed Bank" && pk.rows[0].prefixes.join() === "SB" && pk.rows[0].excluded_prefixes.join() === "SBX" && pk.rows[0].file_numbers.join() === "9500",
    JSON.stringify(pk.rows),
  );
  const uFlat = await units(bFlat.id);
  check(
    "a. without a list: the folder, else the name prefix, and which was used",
    uFlat.find((u) => u.name === "ABLOG")?.package === "src" &&
      uFlat.find((u) => u.name === "ABLOG")?.package_source === "folder" &&
      uFlat.find((u) => u.name === "ZZROOT")?.package === "ZZ" &&
      uFlat.find((u) => u.name === "ZZROOT")?.package_source === "prefix",
    JSON.stringify(uFlat),
  );
  const callers = await db.execute<{ name: string }>(
    sql`SELECT name FROM code_units WHERE build_id = ${bPkg.id} AND callee_keys @> ARRAY['m:routine:SBLOOK']`,
  );
  check("a. who calls this: SBSAVE calls SBLOOK", callers.rows.map((r) => r.name).join() === "SBSAVE");
  const search = await db.execute<{ name: string }>(
    sql`SELECT name FROM code_units WHERE build_id = ${bPkg.id} AND search @@ plainto_tsquery('simple', 'variety')`,
  );
  check("a. text search over name, description and labels", search.rows.map((r) => r.name).join() === "SBLOOK");

  const everything = await db.execute<{ j: string }>(sql`SELECT row_to_json(u)::text AS j FROM code_units u`);
  const stored = everything.rows.map((r) => r.j).join("\n");
  check("b. no routine text beyond the description line is stored", !stored.includes(SECRET_BODY) && !stored.includes(";;1.0;FIXTURE"));
  check("b. descriptions are line 1's comment only", uPkg.find((u) => u.name === "SBLOOK")?.description === "seed bank lookups by variety");

  // --- c. stop mid-way, resume -------------------------------------------------------
  const rMany = await repo("many", pV.id, U.admin, M_PROFILE, many(svc.READ_SLICE + 120), false);
  fixtures.get(rMany)!.delayMs = 60;
  const qMany = await svc.queueBuild(rMany, "admin");
  const claimed = await svc.claimBuild(qMany!.buildId);
  const first = await svc.runBuild(claimed!, Date.now() + 20, sourceFor);
  const [mid] = await builds(rMany);
  check("c. out of time mid-way: still building, the cursor past the first slice", first === "building" && mid.status === "building" && mid.cursor === svc.READ_SLICE, JSON.stringify(mid));
  const claimRow = await db.execute<{ c: boolean }>(sql`SELECT claimed_at IS NULL AS c FROM code_index_builds WHERE id = ${mid.id}`);
  check("c. ...and its claim is released for the next tick", claimRow.rows[0].c === true);
  fixtures.get(rMany)!.delayMs = 0;
  const resumed = await svc.dispatchCodeIndexes(far(), sourceFor);
  const [done] = await builds(rMany);
  const count = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM code_units WHERE build_id = ${done.id}`);
  check(
    "c. the next tick resumes at the cursor and finishes; each routine once",
    resumed.finished === 1 && done.status === "built" && done.units_indexed === svc.READ_SLICE + 120 && count.rows[0].n === svc.READ_SLICE + 120,
    JSON.stringify(done),
  );

  // --- d. two ticks at once ----------------------------------------------------------
  await db.execute(sql`DELETE FROM code_index_builds WHERE repository_id = ${rFlat}`);
  const qRace = await svc.queueBuild(rFlat, "admin");
  const raced = await Promise.all(Array.from({ length: 5 }, () => svc.claimBuild(qRace!.buildId)));
  check("d. five racing claims, one winner", raced.filter(Boolean).length === 1, String(raced.filter(Boolean).length));
  await db.execute(sql`UPDATE code_index_builds SET status = 'queued', claimed_at = NULL WHERE id = ${qRace!.buildId}`);
  const planted = await Promise.all(
    Array.from({ length: 5 }, () =>
      db.execute(sql`UPDATE code_index_builds SET status = 'building', claimed_at = now() WHERE id = ${qRace!.buildId} RETURNING id`),
    ),
  );
  check("d. planted regression: with the condition removed, several win", planted.filter((r) => r.rows.length > 0).length > 1);
  await db.execute(sql`UPDATE code_index_builds SET status = 'queued', claimed_at = NULL WHERE id = ${qRace!.buildId}`);
  const twoTicks = await Promise.all([svc.dispatchCodeIndexes(far(), sourceFor), svc.dispatchCodeIndexes(far(), sourceFor)]);
  const flatBuilds = await builds(rFlat);
  const flatCount = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM code_units WHERE build_id = ${flatBuilds[0].id}`);
  check(
    "d. two dispatcher ticks at once build one index, each routine once",
    flatBuilds.length === 1 && flatBuilds[0].status === "built" && flatCount.rows[0].n === 3 && twoTicks[0].worked + twoTicks[1].worked === 1,
    JSON.stringify({ flatBuilds, twoTicks }),
  );
  const dupe = await svc.queueBuild(rFlat, "admin");
  const dupe2 = await svc.queueBuild(rFlat, "admin");
  check("d. a second rebuild while one is queued queues nothing new", dupe?.queued === true && dupe2?.queued === false && dupe2.buildId === dupe.buildId);
  await svc.dispatchCodeIndexes(far(), sourceFor);

  // --- e. the branch moved -----------------------------------------------------------
  await db.execute(sql`UPDATE repositories SET code_index_checked_at = now() - interval '25 hours' WHERE id IN (${rPkg}, ${rFlat})`);
  fixtures.set(rPkg, { head: "sha-two", files: withPackages(2) });
  const moved = await svc.checkMovedBranches(sourceFor, far());
  check("e. the daily check queues a rebuild only where the branch moved", moved === 1 && (await builds(rFlat)).filter((b) => b.status === "queued").length === 0);
  const again = await svc.checkMovedBranches(sourceFor, far());
  check("e. a second check inside the day queues nothing", again === 0);
  await svc.dispatchCodeIndexes(far(), sourceFor);
  const pkgBuilds = await builds(rPkg);
  check(
    "e. the rebuild reads the new commit and replaces the old build",
    pkgBuilds.length === 1 && pkgBuilds[0].source_ref === "sha-two" && pkgBuilds[0].trigger === "branch_moved" && (await units(pkgBuilds[0].id)).length === 4,
    JSON.stringify(pkgBuilds),
  );

  // --- f. turned off after queueing -------------------------------------------------
  const qOff = await svc.queueBuild(rPkg, "admin");
  await db.execute(sql`UPDATE teams SET edition = 'standard' WHERE id = ${teamV.id}`);
  await svc.dispatchCodeIndexes(far(), sourceFor);
  const off = (await builds(rPkg)).find((b) => b.id === qOff!.buildId);
  const offUnits = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM code_units WHERE build_id = ${qOff!.buildId}`);
  check("f. a build queued before the pack was turned off is dropped, nothing built", off === undefined && offUnits.rows[0].n === 0, JSON.stringify(off));
  await db.execute(sql`UPDATE teams SET edition = 'vista' WHERE id = ${teamV.id}`);
  check("f. the Standard workspace's M repository still has no build", (await builds(rStd)).length === 0);

  // --- g. a project being deleted ----------------------------------------------------
  const qDel = await svc.queueBuild(rFlat, "admin");
  await db.execute(sql`UPDATE projects SET deleting_at = now() WHERE id = ${pV.id}`);
  check("g. a build for a project being deleted is never claimed", !(await svc.claimableBuilds(10)).includes(qDel!.buildId));
  check("g. ...nor queued", (await svc.queueBuild(rTs, "admin")) === null);
  await db.execute(sql`UPDATE projects SET deleting_at = NULL WHERE id = ${pV.id}`);
  await svc.dispatchCodeIndexes(far(), sourceFor);

  // --- h. routes ---------------------------------------------------------------------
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
  app.use(codeIndexRouter);
  app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(typeof err.status === "number" ? err.status : 500).json({ error: "error" });
  });
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const call = async (as: string, method: string, path: string) => {
    const res = await realFetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "x-as": as } });
    const text = await res.text();
    return { status: res.status, text, body: text ? JSON.parse(text) : null };
  };
  try {
    const member = await call(U.member, "GET", `/repositories/${rPkg}/code-index`);
    check(
      "h. a member reads the index line",
      member.status === 200 && member.body.applicable === true && member.body.state === "built" && member.body.index.routines === 4 && member.body.index.packages === 2,
      member.text,
    );
    check("h. ...and is not offered Rebuild", member.body.canRebuild === false);
    check("h. no user id or email in the response", !Object.values(U).some((u) => member.text.includes(u)) && !member.text.includes("@"));
    const memberPost = await call(U.member, "POST", `/repositories/${rPkg}/code-index/rebuild`);
    check("h. the server refuses a member's rebuild", memberPost.status === 403, String(memberPost.status));
    const admin = await call(U.admin, "GET", `/repositories/${rPkg}/code-index`);
    check("h. an admin is offered Rebuild", admin.body.canRebuild === true);
    const adminPost = await call(U.admin, "POST", `/repositories/${rPkg}/code-index/rebuild`);
    check("h. an admin's rebuild is queued", adminPost.status === 202 && (await builds(rPkg)).some((b) => b.status === "queued" && b.trigger === "admin"));
    const building = await call(U.member, "GET", `/repositories/${rPkg}/code-index`);
    check("h. while queued the state is building, the last index still shown", building.body.state === "building" && building.body.index?.routines === 4, building.text);
    const outsider = await call(U.outsider, "GET", `/repositories/${rPkg}/code-index`);
    const outsiderPost = await call(U.outsider, "POST", `/repositories/${rPkg}/code-index/rebuild`);
    check("h. an outsider gets not found on both", outsider.status === 404 && outsiderPost.status === 404, `${outsider.status} ${outsiderPost.status}`);
    const ts = await call(U.member, "GET", `/repositories/${rTs}/code-index`);
    check("h. a repository that is not M has no index", ts.status === 200 && ts.body.applicable === false && ts.body.canRebuild === false, ts.text);
    const tsPost = await call(U.admin, "POST", `/repositories/${rTs}/code-index/rebuild`);
    check("h. a rebuild of a repository that is not M is refused in failureCopy words", tsPost.status === 409 && tsPost.body.failure?.code === "code_index_not_applicable");
    const std = await call(U.sadmin, "GET", `/repositories/${rStd}/code-index`);
    check("h. M in a Standard workspace: nothing to show", std.status === 200 && std.body.applicable === false);
    await svc.dispatchCodeIndexes(far(), sourceFor);
    fixtures.get(rFlat)!.failPaths = ["src/ABLOG.m"];
    await svc.queueBuild(rFlat, "admin");
    await svc.dispatchCodeIndexes(far(), sourceFor);
    const partial = await call(U.member, "GET", `/repositories/${rFlat}/code-index`);
    check("h. partly built, with the count that failed", partial.body.state === "partial" && partial.body.index.failedFiles === 1, partial.text);
    fixtures.get(rFlat)!.failPaths = Object.keys(FLAT);
    await svc.queueBuild(rFlat, "admin");
    await svc.dispatchCodeIndexes(far(), sourceFor);
    const failed = await call(U.member, "GET", `/repositories/${rFlat}/code-index`);
    check(
      "h. failed, with failureCopy words and a reference",
      failed.body.state === "failed" && failed.body.failure?.code === "code_index_no_files_read" && /^[0-9a-f]{12}$/.test(failed.body.failure?.reference ?? ""),
      failed.text,
    );
  } finally {
    server.close();
  }

  // --- i. the graph service --------------------------------------------------------
  process.env.GRAPHIFY_SERVICE_URL = "https://graph.example.invalid";
  process.env.GRAPHIFY_SERVICE_SECRET = "test";
  outbound.length = 0;
  check("i. an M repository is never queued for the graph service", (await graphify.queueRepoIndex(rPkg, U.admin)) === false);
  check(
    "i. ...nor sent",
    (await graphify.triggerRepoIndex({ repoUrl: "https://github.com/example/pkg", githubToken: "", repoId: rPkg, triggeredBy: U.admin })) === false && outbound.length === 0,
  );
  await db.execute(sql`UPDATE repositories SET graph_status = 'queued' WHERE id = ${rPkg}`);
  await graphify.dispatchQueuedIndexes();
  const g = await db.execute<{ graph_status: string }>(sql`SELECT graph_status FROM repositories WHERE id = ${rPkg}`);
  check("i. one already queued is settled, never sent", g.rows[0].graph_status === "idle" && outbound.length === 0, `${g.rows[0].graph_status} ${outbound.join()}`);

  check("nothing left the machine", outbound.length === 0, outbound.join());
  await cleanup();
  await pool.end();
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await pool.end().catch(() => undefined);
  process.exit(1);
});
