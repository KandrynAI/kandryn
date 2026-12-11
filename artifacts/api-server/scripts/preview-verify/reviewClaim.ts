// Veria's "running" claim and the runbook's, against a real Postgres (B4),
// and the failure code each keeps in runs.agent_failures (B3).
// Needs DATABASE_URL and truncates runs, tasks and projects; see
// ../sequence-verify/README.md for the throwaway-database recipe.
//
// The route used to read review_status, then write "running" unconditionally,
// so two clicks inside that gap both called the model. Check 2b plants that
// regression and expects BOTH racers to win, so a pass on 2a means the
// condition is doing the work.
import { db, pool, projectsTable, tasksTable, runsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  claimReviewSql,
  claimRunbookSql,
  NARRATIA_AGENT,
  VERIA_AGENT,
  withAgentFailure,
} from "../../src/services/postCommitClaim.js";

const dialect = new PgDialect();

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${detail}`); }
};

const U = "u_review_1";
const iso = (ms: number) => new Date(Date.UTC(2026, 11, 11, 10, 0, 0) + ms).toISOString();
const STALE_BEFORE = (now: number) => iso(now - 5 * 60_000);

async function reset() {
  await db.delete(runsTable);
  await db.delete(tasksTable);
  await db.delete(projectsTable);
}

async function seed(over: Partial<typeof runsTable.$inferInsert> = {}) {
  const [proj] = await db.insert(projectsTable)
    .values({ userId: U, name: "P", plmProvider: "jira", plmProjectKey: `K${Math.floor(Math.random() * 1e6)}` }).returning();
  const [task] = await db.insert(tasksTable)
    .values({ userId: U, projectId: proj.id, externalId: "PAY-1", source: "jira", type: "task", title: "T" }).returning();
  const [run] = await db.insert(runsTable)
    .values({ userId: U, projectId: proj.id, workItemId: task.id, status: "succeeded", trigger: "manual", committedSuggestionId: 1, ...over })
    .returning();
  return run.id;
}

// jsonb reorders object keys, so lists are compared as "agent:code" strings.
const pairs = (v: unknown) => (Array.isArray(v) ? v.map((f: { agent: string; code: string }) => `${f.agent}:${f.code}`) : v);
const rows = (r: unknown) => (Array.isArray(r) ? r : ((r as { rows?: unknown[] }).rows ?? [])).length;
const claim = async (id: number, at: number, user = U) =>
  rows(await db.execute(claimReviewSql(id, user, iso(at), STALE_BEFORE(at)))) === 1;
const read = async (id: number) => (await db.select().from(runsTable).where(eq(runsTable.id, id)))[0];

async function race(sqlFor: (id: number, at: number) => ReturnType<typeof sql>) {
  const id = await seed();
  const a = await pool.connect();
  const b = await pool.connect();
  try {
    await a.query("BEGIN");
    const qa = dialect.sqlToQuery(sqlFor(id, 0));
    const ra = await a.query(qa.sql, qa.params as unknown[]);
    const qb = dialect.sqlToQuery(sqlFor(id, 1000));
    const pb = b.query(qb.sql, qb.params as unknown[]);
    await new Promise((r) => setTimeout(r, 300)); // B is now blocked on A's row lock
    await a.query("COMMIT");
    const rb = await pb;
    return [ra.rowCount, rb.rowCount];
  } finally {
    a.release();
    b.release();
  }
}

async function main() {
  await reset();

  // 1. First claim wins; a second while it is fresh loses; another user never claims.
  {
    const id = await seed();
    check("1a first claim succeeds", await claim(id, 0));
    const r = await read(id);
    check("1b status running, claim time kept in review", r.reviewStatus === "running" && (r.review as { claimedAt?: string })?.claimedAt === iso(0));
    check("1c a fresh claim refuses a second", !(await claim(id, 60_000)));
    check("1d a stale claim (over 5 minutes) is taken", await claim(id, 5 * 60_000 + 1));
    const other = await seed();
    check("1e another user cannot claim", !(await claim(other, 0, "someone_else")));
  }

  // 2. The race.
  {
    const [ra, rb] = await race((id, at) => claimReviewSql(id, U, iso(at), STALE_BEFORE(at)));
    check("2a racing claims: exactly one wins", ra === 1 && rb === 0, `got [${ra},${rb}]`);
    const unguarded = (id: number, at: number) =>
      sql`UPDATE runs SET review_status = 'running', review = jsonb_build_object('claimedAt', ${iso(at)}::text)
          WHERE id = ${id} AND user_id = ${U} RETURNING id`;
    const [ua, ub] = await race(unguarded);
    check("2b without the condition both win (the race can fail)", ua === 1 && ub === 1, `got [${ua},${ub}]`);
  }

  // 3. A done review is never claimed; a failed one, or a legacy "running" with no time, is.
  {
    const done = await seed({ reviewStatus: "done", review: { summary: "s" } as never });
    check("3a a done review refuses", !(await claim(done, 0)));
    const failed = await seed({ reviewStatus: "failed" });
    check("3b a failed review may be retried", await claim(failed, 0));
    const stuck = await seed({ reviewStatus: "running" });
    check("3c a running row with no claim time (from before) is reclaimable", await claim(stuck, 0));
  }

  // 4. The runbook claim: the same rule as Veria's, with its time in runbook_started_at.
  {
    const rb = (id: number, at: number, user = U) =>
      claimRunbookSql(id, user, "markdown", iso(at), STALE_BEFORE(at));
    const c = async (id: number, at: number, user = U) => rows(await db.execute(rb(id, at, user))) === 1;
    const id = await seed();
    check("4a first runbook claim succeeds", await c(id, 0));
    const [r] = await db.select().from(runsTable).where(eq(runsTable.id, id));
    check("4b status running, claim time kept", r.runbookStatus === "running" && r.runbookStartedAt?.toISOString() === iso(0));
    check("4c a fresh claim refuses a second", !(await c(id, 60_000)));
    check("4d a stale claim (over 5 minutes) is taken", await c(id, 5 * 60_000 + 1));
    await db.update(runsTable).set({ runbookStatus: "done" }).where(eq(runsTable.id, id));
    check("4e a done runbook may be generated for another target", await c(id, 0));
    const stuck = await seed({ runbookStatus: "running" });
    check("4f a running row with no claim time (from before) is reclaimable", await c(stuck, 0));
    const other = await seed();
    check("4g another user cannot claim", !(await c(other, 0, "someone_else")));
    const [ra, rbb] = await race((rid, at) => rb(rid, at));
    check("4h racing runbook claims: exactly one wins", ra === 1 && rbb === 0, `got [${ra},${rbb}]`);
  }

  // 5. The failure code: one entry per agent, other agents' entries kept, null removes.
  {
    const id = await seed({ agentFailures: [{ agent: "openai", code: "rate_limited" }] });
    const setF = (agent: string, code: Parameters<typeof withAgentFailure>[1]) =>
      db.update(runsTable).set({ agentFailures: withAgentFailure(agent, code) }).where(eq(runsTable.id, id));
    await setF(VERIA_AGENT, "declined");
    await setF(VERIA_AGENT, "timed_out");
    await setF(NARRATIA_AGENT, "no_credentials");
    let r = await read(id);
    const sorted = (r.agentFailures ?? []).map((f) => `${f.agent}:${f.code}`).sort();
    check("5a one entry per agent, the latest code, others kept", JSON.stringify(sorted) === JSON.stringify(["narratia:no_credentials", "openai:rate_limited", "veria:timed_out"]), JSON.stringify(sorted));
    await setF(VERIA_AGENT, null);
    await setF(NARRATIA_AGENT, null);
    r = await read(id);
    check("5b null removes only that agent", JSON.stringify(pairs(r.agentFailures)) === JSON.stringify(["openai:rate_limited"]), JSON.stringify(r.agentFailures));
    await db.update(runsTable).set({ agentFailures: null }).where(eq(runsTable.id, id));
    await setF(VERIA_AGENT, null);
    r = await read(id);
    check("5c clearing an empty list leaves null", r.agentFailures === null, JSON.stringify(r.agentFailures));
    await setF(VERIA_AGENT, "declined");
    r = await read(id);
    check("5d a first failure on a null list", JSON.stringify(pairs(r.agentFailures)) === JSON.stringify(["veria:declined"]), JSON.stringify(r.agentFailures));
  }

  await reset();
  console.log(`\n${pass} passed, ${fail} failed`);
  await pool.end();
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await pool.end();
  process.exit(1);
});
