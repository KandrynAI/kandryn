/**
 * Data-layer checks for TA-2 (migration 0066), against real Postgres.
 *
 * Needs DATABASE_URL (see ../sequence-verify/README.md for the throwaway
 * Postgres recipe) and a throwaway CONFIG_ENCRYPTION_KEY (the sync reads
 * tracker credentials through the real config store). Creates and deletes
 * only its own rows, all prefixed `ws-verify-`.
 *
 *   CONFIG_ENCRYPTION_KEY=$(openssl rand -hex 32) DATABASE_URL=postgres://... \
 *     pnpm exec tsx scripts/schema-verify/workspace.ts
 *
 * Run it on a database WITHOUT 0066 as well: the sync race and the CHECK must
 * then FAIL, which is what shows the checks can fail at all.
 *
 *  1. Two syncs of one project at the same moment write each item once.
 *  2. A shared project without a workspace is refused by the database.
 *  3. Deleting a repository, a project or a workspace never removes an audit
 *     row or an override decision, and project-owned rows go as 0066 says.
 */
import { eq, inArray, like, sql } from "drizzle-orm";
import {
  db,
  aegisOverridesTable,
  auditLogTable,
  baselineScansTable,
  domainRulesTable,
  knowledgeSourcesTable,
  projectsTable,
  repositoriesTable,
  reviewScansTable,
  runsTable,
  sequenceOverridesTable,
  tasksTable,
  teamsTable,
  uiStyleProfilesTable,
} from "@workspace/db";
import { saveConfigs } from "../../src/services/configService.js";
import { syncProject } from "../../src/services/syncService.js";

const P = "ws-verify-";
const USER = `${P}owner`;
const ITEMS = 25;
const STACK = { language: "typescript", framework: "express", frontend: "none", database: "postgres", testFramework: "node:test", packageManager: "pnpm" } as never;

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

/** The SQLSTATE of a database error; Drizzle puts the driver's on `cause`. */
function sqlState(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.cause?.code ?? e?.code;
}

// --- a fake Jira, so the real syncProject runs end to end -----------------
// Every response waits a little, so both syncs have read "nothing yet" before
// either starts writing: the window the unique key has to close.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname !== "ws-verify.atlassian.net") return realFetch(input, init);
  await new Promise((r) => setTimeout(r, 30));
  const issues = Array.from({ length: ITEMS }, (_, i) => ({
    key: `WSV-${i + 1}`,
    fields: {
      summary: `${P}item ${i + 1}`,
      issuetype: { name: "Story" },
      status: { name: "To Do", statusCategory: { key: "new" } },
      priority: { name: "Medium" },
      updated: "2026-12-01T10:00:00.000Z",
    },
  }));
  return new Response(JSON.stringify({ issues, isLast: true }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}) as typeof fetch;

async function cleanup() {
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(like(teamsTable.name, `${P}%`));
  const teamIds = teams.map((t) => t.id);
  const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(like(projectsTable.name, `${P}%`));
  const projectIds = projects.map((p) => p.id);
  // Decision records and audit rows are this script's own, written below;
  // they are deleted by id-scoped rows, never by relaxing a rule.
  await db.delete(aegisOverridesTable).where(eq(aegisOverridesTable.overriddenBy, USER));
  await db.delete(sequenceOverridesTable).where(eq(sequenceOverridesTable.userId, USER));
  await db.delete(auditLogTable).where(eq(auditLogTable.userId, USER));
  await db.delete(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.userId, USER));
  await db.delete(baselineScansTable).where(eq(baselineScansTable.triggeredBy, USER));
  await db.delete(reviewScansTable).where(eq(reviewScansTable.triggeredBy, USER));
  if (projectIds.length) await db.delete(projectsTable).where(inArray(projectsTable.id, projectIds));
  await db.delete(repositoriesTable).where(eq(repositoriesTable.userId, USER));
  if (teamIds.length) await db.delete(teamsTable).where(inArray(teamsTable.id, teamIds));
  await db.execute(sql`delete from integration_configs where user_id = ${USER}`);
}

async function hasUniqueKey(): Promise<boolean> {
  const r = await db.execute(sql`select 1 from pg_class where relname = 'tasks_project_external_uq'`);
  return r.rows.length > 0;
}

// ---------------------------------------------------------------------------
async function syncRace() {
  console.log(`\n# 1. Two syncs at once (unique key present: ${await hasUniqueKey()})`);
  await saveConfigs(USER, {
    JIRA_DOMAIN: "ws-verify.atlassian.net",
    JIRA_EMAIL: "ws-verify@example.invalid",
    JIRA_API_TOKEN: "not-a-real-token",
  });
  const [proj] = await db
    .insert(projectsTable)
    .values({ userId: USER, name: `${P}sync`, plmProvider: "jira", plmProjectKey: "WSV", visibility: "personal" })
    .returning();

  for (let round = 1; round <= 3; round++) {
    if (round > 1) await db.delete(tasksTable).where(eq(tasksTable.projectId, proj.id));
    const results = await Promise.allSettled([syncProject(USER, proj.id), syncProject(USER, proj.id)]);
    const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    const rows = await db
      .select({ externalId: tasksTable.externalId, n: sql<number>`count(*)::int` })
      .from(tasksTable)
      .where(eq(tasksTable.projectId, proj.id))
      .groupBy(tasksTable.externalId);
    const dupes = rows.filter((r) => r.n > 1).length;
    const created = results.reduce((s, r) => s + (r.status === "fulfilled" ? r.value.created : 0), 0);
    check(`round ${round}: both syncs succeed`, rejected.length === 0, rejected.map((r) => String(r.reason)).join("; "));
    check(`round ${round}: each of ${ITEMS} items exists once`, rows.length === ITEMS && dupes === 0, `${rows.length} ids, ${dupes} duplicated`);
    check(`round ${round}: the two syncs together created ${ITEMS}`, created === ITEMS, `created ${created}`);
  }

  // A later sync finds everything and writes nothing new.
  const again = await syncProject(USER, proj.id);
  check("a third sync afterwards creates nothing", again.created === 0 && again.unchanged === ITEMS, JSON.stringify(again));
}

// ---------------------------------------------------------------------------
async function visibilityCheck() {
  console.log("\n# 2. A shared project needs a workspace");
  let state: string | undefined;
  try {
    await db
      .insert(projectsTable)
      .values({ userId: USER, name: `${P}shared-no-ws`, plmProvider: "jira", plmProjectKey: "WSV2", visibility: "team", teamId: null });
  } catch (err) {
    state = sqlState(err);
  }
  check("insert of a shared project with no workspace is refused (23514)", state === "23514", `sqlstate ${state ?? "none"}`);

  const [team] = await db.insert(teamsTable).values({ name: `${P}check-ws`, ownerUserId: USER }).returning();
  const [proj] = await db
    .insert(projectsTable)
    .values({ userId: USER, name: `${P}shared`, plmProvider: "jira", plmProjectKey: "WSV3", visibility: "team", teamId: team.id })
    .returning();
  state = undefined;
  try {
    await db.update(projectsTable).set({ teamId: null }).where(eq(projectsTable.id, proj.id));
  } catch (err) {
    state = sqlState(err);
  }
  check("clearing the workspace of a shared project is refused (23514)", state === "23514", `sqlstate ${state ?? "none"}`);

  const [personal] = await db
    .insert(projectsTable)
    .values({ userId: USER, name: `${P}personal`, plmProvider: "jira", plmProjectKey: "WSV4", visibility: "personal", teamId: null })
    .returning();
  check("a personal project with no workspace is still allowed", !!personal);
}

// ---------------------------------------------------------------------------
async function deletes() {
  console.log("\n# 3. Deletes keep audit rows and decisions");
  const [team] = await db.insert(teamsTable).values({ name: `${P}del-ws`, ownerUserId: USER }).returning();
  const [proj] = await db
    .insert(projectsTable)
    .values({ userId: USER, name: `${P}del`, plmProvider: "jira", plmProjectKey: "WSV5", visibility: "team", teamId: team.id })
    .returning();
  const [repo] = await db
    .insert(repositoriesTable)
    .values({ userId: USER, name: `${P}repo`, provider: "github", url: "https://github.com/ws-verify/repo", projectId: proj.id, stackProfile: STACK })
    .returning();
  const [item] = await db
    .insert(tasksTable)
    .values({ userId: USER, projectId: proj.id, source: "jira", type: "story", title: `${P}item`, externalId: "WSV5-1" })
    .returning();
  const [run] = await db
    .insert(runsTable)
    .values({ userId: USER, projectId: proj.id, workItemId: item.id, repositoryId: repo.id, status: "succeeded", trigger: "manual" })
    .returning();
  const [aegis] = await db
    .insert(aegisOverridesTable)
    .values({ runId: run.id, projectId: proj.id, teamId: team.id, overriddenBy: USER, reason: "verified by hand" })
    .returning();
  const [seq] = await db
    .insert(sequenceOverridesTable)
    .values({
      userId: USER,
      teamId: team.id,
      userRole: "admin",
      workItemId: item.id,
      workItemKey: "WSV5-1",
      workItemTitle: `${P}item`,
      projectId: proj.id,
      runId: run.id,
      verdictAtDecision: "warning",
      impactShown: { summary: "x" } as never,
      impactSource: "deterministic",
      reasonCategory: "other",
      acknowledgedImpact: true,
      policySnapshot: {},
      recordHash: "ws-verify",
    })
    .returning();
  const [audit] = await db
    .insert(auditLogTable)
    .values({ teamId: team.id, userId: USER, action: "ws_verify.seed", entityType: "project", entityId: proj.id })
    .returning();
  const [source] = await db
    .insert(knowledgeSourcesTable)
    .values({ userId: USER, projectId: proj.id, docType: "other", title: "t", fileName: "t.md", mimeType: "text/markdown", sizeBytes: 1, storagePath: `${P}path` })
    .returning();
  const [profile] = await db.insert(uiStyleProfilesTable).values({ userId: USER, projectId: proj.id }).returning();
  const [rule] = await db
    .insert(domainRulesTable)
    .values({ userId: USER, projectId: proj.id, kind: "rule", statement: "s", status: "proposed", origin: "inferred", fingerprint: `${P}fp` })
    .returning();
  const [review] = await db
    .insert(reviewScansTable)
    .values({ repositoryId: repo.id, projectId: proj.id, teamId: team.id, triggeredBy: USER })
    .returning();

  const exists = async (table: typeof aegisOverridesTable | typeof sequenceOverridesTable | typeof auditLogTable, id: number) =>
    (await db.select({ id: table.id }).from(table).where(eq(table.id, id))).length === 1;

  // Repository delete.
  await db.delete(repositoriesTable).where(eq(repositoriesTable.id, repo.id));
  const [runAfterRepo] = await db.select().from(runsTable).where(eq(runsTable.id, run.id));
  check("repository delete: the run stays, its repository link is cleared", runAfterRepo?.repositoryId === null);
  check("repository delete: its code review scan goes with it (CASCADE)",
    (await db.select().from(reviewScansTable).where(eq(reviewScansTable.id, review.id))).length === 0);
  check("repository delete: aegis override kept", await exists(aegisOverridesTable, aegis.id));

  // Project delete.
  await db.delete(projectsTable).where(eq(projectsTable.id, proj.id));
  const [aegisAfter] = await db.select().from(aegisOverridesTable).where(eq(aegisOverridesTable.id, aegis.id));
  const [seqAfter] = await db.select().from(sequenceOverridesTable).where(eq(sequenceOverridesTable.id, seq.id));
  check("project delete: the run is gone (CASCADE, as before)",
    (await db.select().from(runsTable).where(eq(runsTable.id, run.id))).length === 0);
  check("project delete: aegis override kept, run link cleared", !!aegisAfter && aegisAfter.runId === null,
    aegisAfter ? `run_id ${aegisAfter.runId}` : "row gone");
  check("project delete: aegis override keeps its frozen fields", aegisAfter?.reason === "verified by hand" && aegisAfter?.teamId === team.id);
  check("project delete: sequence override kept, links cleared",
    !!seqAfter && seqAfter.projectId === null && seqAfter.runId === null && seqAfter.workItemId === null);
  check("project delete: audit row kept", await exists(auditLogTable, audit.id));
  const [sourceAfter] = await db.select().from(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, source.id));
  check("project delete: knowledge source row kept with project cleared (SET NULL)", !!sourceAfter && sourceAfter.projectId === null);
  check("project delete: ui style profile removed (CASCADE)",
    (await db.select().from(uiStyleProfilesTable).where(eq(uiStyleProfilesTable.id, profile.id))).length === 0);
  check("project delete: domain rule removed (CASCADE)",
    (await db.select().from(domainRulesTable).where(eq(domainRulesTable.id, rule.id))).length === 0);

  // Workspace delete: refused while any audit row or decision names it.
  const refusal = async () => {
    try {
      await db.delete(teamsTable).where(eq(teamsTable.id, team.id));
      return "deleted";
    } catch (err) {
      return sqlState(err) ?? "error";
    }
  };
  check("workspace delete refused while it has audit rows (23503)", (await refusal()) === "23503");
  await db.delete(auditLogTable).where(eq(auditLogTable.id, audit.id));
  check("workspace delete refused while it has an aegis override (23503)", (await refusal()) === "23503");
  check("  ...and the aegis override is still there", await exists(aegisOverridesTable, aegis.id));
  await db.delete(aegisOverridesTable).where(eq(aegisOverridesTable.id, aegis.id));
  check("workspace delete refused while it has a sequence override (23503)", (await refusal()) === "23503");
  check("  ...and the sequence override is still there", await exists(sequenceOverridesTable, seq.id));
  await db.delete(sequenceOverridesTable).where(eq(sequenceOverridesTable.id, seq.id));

  // With no record left, it goes, and a scan of it keeps its row (SET NULL).
  const [repo2] = await db.insert(repositoriesTable).values({ userId: USER, name: `${P}repo2`, provider: "github", stackProfile: STACK }).returning();
  const [scan] = await db
    .insert(baselineScansTable)
    .values({ repositoryId: repo2.id, teamId: team.id, triggeredBy: USER })
    .returning();
  check("workspace with no audit rows or decisions can be deleted", (await refusal()) === "deleted");
  const [scanAfter] = await db.select().from(baselineScansTable).where(eq(baselineScansTable.id, scan.id));
  check("workspace delete: its security scan stays, workspace cleared (SET NULL)", !!scanAfter && scanAfter.teamId === null);
}

async function main() {
  await cleanup();
  try {
    await syncRace();
    await visibilityCheck();
    await deletes();
  } finally {
    await cleanup();
  }
  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
