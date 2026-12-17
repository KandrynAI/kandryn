/**
 * Data-layer checks for ED-1 (workspace editions), against real Postgres,
 * through the real teams router and the real operator script.
 *
 *   a. the migration makes every existing workspace Standard, refuses an
 *      unknown edition, and is safe to run again
 *   b. isFeatureOnForProject answers from the PROJECT's workspace: not the
 *      actor's active workspace, not the creator's; a personal project is
 *      Standard even when its creator's workspace is VistA
 *   c. a member and an admin of a VistA workspace both see it, an outsider
 *      sees nothing of it, and no request by any of them changes it
 *   d. switching workspaces changes the edition shown, nothing carried across
 *   e. the operator script: a dry run changes nothing; a real run changes the
 *      edition and writes one audit entry; a second identical run changes
 *      nothing; bad input is refused; it never prints a user id or an email
 *   f. a new workspace follows DEFAULT_WORKSPACE_EDITION, and is Standard on
 *      an unknown value or none
 *
 * Needs DATABASE_URL with 0070 applied (see ../sequence-verify/README.md for
 * the throwaway-Postgres recipe). Creates and deletes only its own rows, all
 * prefixed `ed-verify-`. Nothing leaves the machine: any outbound request is
 * answered 404 by the fake below.
 *
 *   DATABASE_URL=postgres://... pnpm exec tsx scripts/edition-verify/edition.ts
 */
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import express from "express";
import pino from "pino";
import { auditLogTable, db, pool, projectsTable, teamMembersTable, teamsTable } from "@workspace/db";

const P = "ed-verify-";
const U = {
  admin: "user_edadmin",
  member: "user_edmember",
  outsider: "user_edoutsider",
  creator: "user_edcreator",
  newcomer1: "user_ednew1",
  newcomer2: "user_ednew2",
  newcomer3: "user_ednew3",
};
const MIGRATION = readFileSync(
  join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "..", "..", "docs", "db", "0070_workspace_edition.sql"),
  "utf8",
);

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  return new Response("{}", { status: 404 });
}) as typeof fetch;

async function cleanup() {
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(like(teamsTable.name, `${P}%`));
  const ids = teams.map((t) => t.id);
  const people = Object.values(U);
  const newTeams = await db
    .select({ id: teamMembersTable.teamId })
    .from(teamMembersTable)
    .where(inArray(teamMembersTable.userId, people));
  const all = [...new Set([...ids, ...newTeams.map((t) => t.id)])];
  await db.delete(projectsTable).where(like(projectsTable.name, `${P}%`));
  if (all.length) {
    // 0065: audit rows hold a workspace, so they go first.
    await db.execute(sql`ALTER TABLE audit_log DISABLE TRIGGER USER`);
    await db.delete(auditLogTable).where(inArray(auditLogTable.teamId, all));
    await db.execute(sql`ALTER TABLE audit_log ENABLE TRIGGER USER`);
    await db.delete(teamMembersTable).where(inArray(teamMembersTable.teamId, all));
    await db.delete(teamsTable).where(inArray(teamsTable.id, all));
  }
}

/** jsonb reorders keys (CLAUDE.md §15), so compare field by field. */
function sameMeta(a: unknown, b: Record<string, string>): boolean {
  const o = (a ?? {}) as Record<string, unknown>;
  return Object.keys(o).length === Object.keys(b).length && Object.entries(b).every(([k, v]) => o[k] === v);
}

async function editionOf(teamId: number): Promise<string> {
  const r = await db.execute(sql`SELECT edition FROM teams WHERE id = ${teamId}`);
  return String((r.rows[0] as { edition: string }).edition);
}

async function main() {
  const { isFeatureOnForProject, projectEdition } = await import("../../src/services/edition.js");
  const { getTeamForUser } = await import("../../src/services/teamService.js");
  const { parseArgs, setEdition, OPERATOR_ACTOR } = await import("../set-edition/setEdition.js");
  const teamsRouter = (await import("../../src/routes/teams.js")).default;
  const projectsRouter = (await import("../../src/routes/projects.js")).default;
  await cleanup();

  // --- a. the migration -------------------------------------------------------------
  await db.execute(sql`ALTER TABLE teams DROP CONSTRAINT IF EXISTS teams_edition_check`);
  await db.execute(sql`ALTER TABLE teams DROP COLUMN IF EXISTS edition`);
  await db.execute(sql`INSERT INTO teams (name, owner_user_id, plan) VALUES (${`${P}old1`}, ${U.admin}, 'free'), (${`${P}old2`}, ${U.admin}, 'pro')`);
  await pool.query(MIGRATION);
  await pool.query(MIGRATION); // safe to run again
  const editions = await db.execute(sql`SELECT DISTINCT edition FROM teams`);
  check("a. after the SQL every existing workspace is Standard", editions.rows.length === 1 && (editions.rows[0] as { edition: string }).edition === "standard", JSON.stringify(editions.rows));
  let refused = false;
  try {
    await db.execute(sql`UPDATE teams SET edition = 'm' WHERE name = ${`${P}old1`}`);
  } catch (err) {
    refused = (err as { cause?: { code?: string } }).cause?.code === "23514" || (err as { code?: string }).code === "23514";
  }
  check("a. the CHECK refuses an edition not in the list", refused);
  const cons = await db.execute(sql`SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'teams_edition_check'`);
  check("a. a second run adds nothing twice", (cons.rows[0] as { n: number }).n === 1);

  // --- seed ---------------------------------------------------------------------------
  const earlier = new Date(Date.now() - 86_400_000);
  const later = new Date(Date.now() - 3_600_000);
  const [teamS] = await db.insert(teamsTable).values({ name: `${P}standard`, ownerUserId: U.admin }).returning();
  const [teamV] = await db.insert(teamsTable).values({ name: `${P}vista`, ownerUserId: U.admin }).returning();
  const [teamO] = await db.insert(teamsTable).values({ name: `${P}other`, ownerUserId: U.outsider }).returning();
  await db.execute(sql`UPDATE teams SET edition = 'vista' WHERE id = ${teamV.id}`); // as the operator would
  await db.insert(teamMembersTable).values([
    // admin and member: active workspace is V (joined later)
    { teamId: teamS.id, userId: U.admin, role: "admin", joinedAt: earlier },
    { teamId: teamV.id, userId: U.admin, role: "admin", joinedAt: later },
    { teamId: teamS.id, userId: U.member, role: "member", joinedAt: earlier },
    { teamId: teamV.id, userId: U.member, role: "member", joinedAt: later },
    { teamId: teamO.id, userId: U.outsider, role: "admin", joinedAt: earlier },
    // the creator's active workspace is V; they also belong to S
    { teamId: teamS.id, userId: U.creator, role: "member", joinedAt: earlier },
    { teamId: teamV.id, userId: U.creator, role: "admin", joinedAt: later },
  ]);
  const project = async (name: string, owner: string, teamId: number, visibility: "team" | "personal") =>
    (
      await db
        .insert(projectsTable)
        .values({ userId: owner, name: `${P}${name}`, plmProvider: "jira", plmProjectKey: name.toUpperCase(), teamId, visibility })
        .returning()
    )[0];
  const inS = await project("ins", U.creator, teamS.id, "team");
  const inV = await project("inv", U.member, teamV.id, "team");
  const personal = await project("personal", U.creator, teamV.id, "personal");

  // --- b. the feature check ------------------------------------------------------------
  check("b. setup: the creator's active workspace is VistA", (await getTeamForUser(U.creator))?.team.id === teamV.id);
  check("b. a project shared in a Standard workspace is off, though its creator's active workspace is VistA", (await isFeatureOnForProject(inS.id, "m_language_pack")) === false);
  check("b. a project shared in a VistA workspace is on", (await isFeatureOnForProject(inV.id, "m_language_pack")) === true);
  await db.update(teamMembersTable).set({ selectedAt: new Date() }).where(and(eq(teamMembersTable.userId, U.member), eq(teamMembersTable.teamId, teamS.id)));
  check("b. ...and stays on when its creator's active workspace becomes Standard", (await getTeamForUser(U.member))?.team.id === teamS.id && (await isFeatureOnForProject(inV.id, "m_language_pack")) === true);
  await db.update(teamMembersTable).set({ selectedAt: null }).where(eq(teamMembersTable.userId, U.member));
  check("b. a personal project is Standard even though its row and its creator's workspace are VistA", (await projectEdition(personal.id)) === "standard" && (await isFeatureOnForProject(personal.id, "m_language_pack")) === false);
  check("b. a project that does not exist is Standard", (await isFeatureOnForProject(2_000_000_000, "m_language_pack")) === false);

  // --- server ------------------------------------------------------------------------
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
  app.use(teamsRouter);
  app.use(projectsRouter);
  app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(typeof err.status === "number" ? err.status : 500).json({ error: "error" });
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
  type Me = { team: { id: number; edition?: string; ownerUserId?: unknown } | null; workspaces?: Array<{ id: number; edition?: string }> };

  try {
    // --- c. who sees it, and nobody changes it ---------------------------------------
    for (const who of ["admin", "member"] as const) {
      const me = (await call(U[who], "GET", "/teams/me")).body as Me;
      check(`c. the ${who} sees the VistA edition on the active workspace`, me.team?.id === teamV.id && me.team.edition === "vista");
      const ws = me.workspaces ?? [];
      check(`c. the ${who}'s switcher carries each workspace's own edition`, ws.find((w) => w.id === teamV.id)?.edition === "vista" && ws.find((w) => w.id === teamS.id)?.edition === "standard");
      check(`c. the raw row's owner id is still not sent to the ${who}`, me.team != null && !("ownerUserId" in me.team));
    }
    const out = await call(U.outsider, "GET", "/teams/me");
    check("c. an outsider sees nothing of the VistA workspace", !out.text.includes(`${P}vista`) && !(out.body as Me).workspaces?.some((w) => w.id === teamV.id));

    const attempts: Array<[string, string, unknown]> = [
      ["PATCH", `/teams/${teamV.id}/settings`, { auditRetentionDays: null, edition: "standard" }],
      ["PUT", `/teams/${teamV.id}/settings`, { edition: "standard", agentKeySource: "workspace_keys" }],
      ["PATCH", `/teams/${teamV.id}/settings`, { edition: "standard" }],
      ["POST", `/teams/${teamV.id}/edition`, { edition: "standard" }],
      ["PATCH", `/teams/${teamV.id}/edition`, { edition: "standard" }],
      ["PUT", `/teams/${teamV.id}`, { edition: "standard" }],
      ["PATCH", `/teams/${teamV.id}`, { edition: "standard" }],
      ["POST", "/teams/switch", { teamId: teamV.id, edition: "standard" }],
      ["POST", "/teams", { name: `${P}x`, edition: "standard" }],
      ["POST", "/teams/bootstrap", { name: `${P}x`, edition: "standard" }],
      ["PATCH", `/projects/${inV.id}`, { edition: "standard" }],
      ["POST", `/teams/${teamV.id}/integrations`, { key: "edition", value: "standard" }],
    ];
    const statuses: string[] = [];
    for (const who of [U.admin, U.member, U.outsider]) {
      for (const [m, p, b] of attempts) statuses.push(`${m} ${p}:${(await call(who, m, p, b)).status}`);
    }
    check("c. no request by an admin, a member or an outsider changes the edition", (await editionOf(teamV.id)) === "vista", statuses.filter((s) => s.endsWith(":200")).join(", "));
    const pathEdits = statuses.filter((s) => /\/edition:/.test(s) && !s.endsWith(":404"));
    check("c. there is no edition route to call", pathEdits.length === 0, pathEdits.join(", "));

    // --- d. switching ----------------------------------------------------------------
    await call(U.member, "POST", "/teams/switch", { teamId: teamS.id });
    const afterSwitch = (await call(U.member, "GET", "/teams/me")).body as Me;
    check("d. switching to the Standard workspace shows Standard, nothing carried across", afterSwitch.team?.id === teamS.id && afterSwitch.team.edition === "standard");
    await call(U.member, "POST", "/teams/switch", { teamId: teamV.id });
    const back = (await call(U.member, "GET", "/teams/me")).body as Me;
    check("d. switching back shows VistA again", back.team?.id === teamV.id && back.team.edition === "vista");

    // --- e. the operator script ------------------------------------------------------
    const lines: string[] = [];
    const say = (l: string) => lines.push(l);
    const auditCount = async () =>
      (await db.select({ id: auditLogTable.id }).from(auditLogTable).where(and(eq(auditLogTable.teamId, teamS.id), eq(auditLogTable.action, "workspace.edition_changed")))).length;

    const dry = await setEdition({ workspaceId: teamS.id, edition: "vista", apply: false }, say);
    check("e. a dry run reports what would change", dry === "would_change" && lines.some((l) => l.includes("standard -> vista")) && lines.some((l) => l.includes(`${P}standard`)));
    check("e. a dry run changes nothing and writes no audit entry", (await editionOf(teamS.id)) === "standard" && (await auditCount()) === 0);

    const real = await setEdition({ workspaceId: teamS.id, edition: "vista", apply: true }, say);
    const [entry] = await db.select().from(auditLogTable).where(and(eq(auditLogTable.teamId, teamS.id), eq(auditLogTable.action, "workspace.edition_changed")));
    check("e. a real run changes the edition", real === "changed" && (await editionOf(teamS.id)) === "vista");
    check("e. ...and writes one audit entry naming the change and the operator", (await auditCount()) === 1 && entry?.userId === OPERATOR_ACTOR && sameMeta(entry?.metadata, { from: "standard", to: "vista", by: "operator" }) && entry?.entityId === teamS.id);
    const again = await setEdition({ workspaceId: teamS.id, edition: "vista", apply: true }, say);
    check("e. a second identical run changes nothing and writes no entry", again === "unchanged" && (await auditCount()) === 1);
    const meS = (await call(U.member, "GET", "/teams/me")).body as Me;
    check("e. the change shows to members on their next read", meS.workspaces?.find((w) => w.id === teamS.id)?.edition === "vista");
    const backDown = await setEdition({ workspaceId: teamS.id, edition: "standard", apply: true }, say);
    check("e. it can set a workspace back to Standard, audited", backDown === "changed" && (await editionOf(teamS.id)) === "standard" && (await auditCount()) === 2);

    const missing = await setEdition({ workspaceId: 2_000_000_000, edition: "vista", apply: true }, say);
    check("e. a workspace that does not exist is refused", missing === "not_found");
    const bad: Array<[string, string[]]> = [
      ["an unknown edition", ["--workspace", String(teamS.id), "--edition", "mumps", "--apply"]],
      ["a wrongly cased edition", ["--workspace", String(teamS.id), "--edition", "VistA", "--apply"]],
      ["no id", ["--edition", "vista", "--apply"]],
      ["a non-numeric id", ["--workspace", "1;DROP", "--edition", "vista", "--apply"]],
      ["a zero id", ["--workspace", "0", "--edition", "vista", "--apply"]],
      ["neither --dry-run nor --apply", ["--workspace", String(teamS.id), "--edition", "vista"]],
      ["both --dry-run and --apply", ["--workspace", String(teamS.id), "--edition", "vista", "--dry-run", "--apply"]],
      ["an unexpected argument", ["--workspace", String(teamS.id), "--edition", "vista", "--apply", "--force"]],
    ];
    for (const [what, argv] of bad) {
      const r = parseArgs(argv);
      check(`e. ${what} is refused without echoing it`, !r.ok && !r.message.includes("mumps") && !r.message.includes("DROP") && !r.message.includes("--force"));
    }
    check("e. a good command line parses", JSON.stringify(parseArgs(["--workspace", "12", "--edition", "vista", "--dry-run"])) === JSON.stringify({ ok: true, args: { workspaceId: 12, edition: "vista", mGeneration: null, apply: false } }));
    check("e. refusals changed nothing", (await editionOf(teamS.id)) === "standard" && (await auditCount()) === 2);
    const printed = lines.join("\n");
    check("e. the script never prints a user id or an email", !/user_|@/.test(printed) && !Object.values(U).some((u) => printed.includes(u)), printed.split("\n").find((l) => /user_|@/.test(l)) ?? "");

    // --- f. new workspaces ---------------------------------------------------------
    const prior = process.env.DEFAULT_WORKSPACE_EDITION;
    const born = async (who: string, value: string | undefined) => {
      if (value === undefined) delete process.env.DEFAULT_WORKSPACE_EDITION;
      else process.env.DEFAULT_WORKSPACE_EDITION = value;
      const r = await call(who, "POST", "/teams/bootstrap", { name: `${P}born-${who}` });
      return { status: r.status, edition: (r.body.team as { edition?: string; id: number } | undefined)?.edition, id: (r.body.team as { id: number } | undefined)?.id };
    };
    const v = await born(U.newcomer1, "vista");
    check("f. with DEFAULT_WORKSPACE_EDITION=vista a new workspace is VistA", v.status === 201 && v.edition === "vista" && v.id != null && (await editionOf(v.id)) === "vista");
    const b = await born(U.newcomer2, "VISTA ");
    check("f. an unknown value falls back to Standard", b.status === 201 && b.edition === "standard" && b.id != null && (await editionOf(b.id)) === "standard");
    const n = await born(U.newcomer3, undefined);
    check("f. unset is Standard", n.status === 201 && n.edition === "standard" && n.id != null && (await editionOf(n.id)) === "standard");
    if (prior === undefined) delete process.env.DEFAULT_WORKSPACE_EDITION;
    else process.env.DEFAULT_WORKSPACE_EDITION = prior;
  } finally {
    server.close();
    await cleanup();
  }

  console.log(failures === 0 ? "\nAll edition checks passed." : `\n${failures} edition check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
