// The screen mockup's "drawing" claim, against a real Postgres.
// Needs DATABASE_URL and truncates runs, tasks, projects and suggestions; see
// ../sequence-verify/README.md for the throwaway-database recipe.
//
// The claim lives inside `suggestions.preview` (jsonb), with no column of its
// own. What cannot be faked in a unit test is whether Postgres re-checks the
// claim's WHERE clause against the row a racing request just committed. Check
// 6 races two claims with one held open in a transaction, and then plants the
// regression (the same UPDATE without its condition) to prove the race can
// fail at all: a concurrency test that cannot fail proves nothing (§15).
import { db, pool, projectsTable, tasksTable, runsTable, suggestionsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

const dialect = new PgDialect();
import { claimMockupSql, completeMockupSql, storedMockup, withMockup } from "../../src/services/preview/mockupService.js";
import type { ChangePreview } from "../../../../shared/types/changePreview.js";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${detail}`); }
};

const U = "u_mockup_1";
const iso = (ms: number) => new Date(Date.UTC(2026, 11, 10, 10, 0, 0) + ms).toISOString();
const STALE_BEFORE = (now: number) => iso(now - 3 * 60_000);

function preview(withUi = true): ChangePreview {
  return {
    version: 1,
    generatedAt: iso(0),
    kinds: [
      { kind: "behavior", files: [{ path: "src/A.tsx", op: "edit", rule: "behavior.code" }], detail: null },
      ...(withUi
        ? [{
            kind: "ui" as const,
            files: [{ path: "src/A.tsx", op: "edit" as const, rule: "ui.component_file" }],
            detail: { styleChanges: { status: "none" as const, files: [] } },
          }]
        : []),
      { kind: "config", files: [{ path: "vite.config.ts", op: "edit", rule: "config.build" }], detail: null },
    ],
    ignored: [],
    unclassified: [],
  };
}

async function reset() {
  await db.delete(suggestionsTable);
  await db.delete(runsTable);
  await db.delete(tasksTable);
  await db.delete(projectsTable);
}

async function seed(p: ChangePreview | null = preview()) {
  const [proj] = await db.insert(projectsTable)
    .values({ userId: U, name: "P", plmProvider: "jira", plmProjectKey: `K${Math.floor(Math.random() * 1e6)}` }).returning();
  const [task] = await db.insert(tasksTable)
    .values({ userId: U, projectId: proj.id, externalId: "PAY-1", source: "jira", type: "task", title: "T" }).returning();
  const [run] = await db.insert(runsTable)
    .values({ userId: U, projectId: proj.id, workItemId: task.id, status: "succeeded", trigger: "manual" }).returning();
  const [s] = await db.insert(suggestionsTable)
    .values({ runId: run.id, agent: "claude", explanation: "e", language: "tsx", preview: p, previewStatus: "ready" }).returning();
  return s.id;
}

const rows = (r: unknown) => (Array.isArray(r) ? r : ((r as { rows?: unknown[] }).rows ?? [])).length;
const claim = async (id: number, at: number, redraw = false) =>
  rows(await db.execute(claimMockupSql(id, iso(at), redraw, STALE_BEFORE(at)))) === 1;
const read = async (id: number) => (await db.select().from(suggestionsTable).where(eq(suggestionsTable.id, id)))[0];

async function main() {
  await reset();

  // 1. A first claim wins; a second, while the first is fresh, loses.
  {
    const id = await seed();
    check("1a first claim succeeds", await claim(id, 0));
    check("1b a second claim one minute later is refused", !(await claim(id, 60_000)));
    const m = storedMockup((await read(id)).preview);
    check("1c the row reads as drawing, with our timestamp", m?.status === "drawing" && m.requestedAt === iso(0));
  }

  // 2. A claim older than three minutes can be taken.
  {
    const id = await seed();
    await claim(id, 0);
    check("2 a stale drawing is reclaimed", await claim(id, 3 * 60_000 + 1));
  }

  // 3. Ready refuses without redraw, and is replaced with it.
  {
    const id = await seed();
    await claim(id, 0);
    const done = rows(await db.execute(completeMockupSql(id, iso(0), {
      status: "ready", requestedAt: iso(0), completedAt: iso(1000), screens: [], notDrawn: [], contextFiles: ["a.css"],
    })));
    check("3a completing our own claim stores the drawing", done === 1 && storedMockup((await read(id)).preview)?.status === "ready");
    check("3b ready, no redraw: refused", !(await claim(id, 10 * 60_000)));
    check("3c ready, redraw: claimed", await claim(id, 10 * 60_000, true));
  }

  // 4. No Screens area, or no preview at all: nothing to claim, and the row is untouched.
  {
    const id = await seed(preview(false));
    const before = JSON.stringify((await read(id)).preview);
    check("4a no ui kind: refused", !(await claim(id, 0)));
    check("4b and the preview is unchanged", JSON.stringify((await read(id)).preview) === before);
    const nullId = await seed(null);
    check("4c a null preview: refused, still null", !(await claim(nullId, 0)) && (await read(nullId)).preview === null);
  }

  // 5. Only the ui kind's detail.mockup changes; order, other kinds and styleChanges survive.
  {
    const id = await seed();
    await claim(id, 0);
    const p = (await read(id)).preview as ChangePreview;
    check("5a kinds keep their order", p.kinds.map((k) => k.kind).join(",") === "behavior,ui,config");
    check("5b other kinds untouched", p.kinds[0].detail === null && p.kinds[2].detail === null);
    check("5c the ui kind keeps its style changes", p.kinds[1].detail?.styleChanges?.status === "none");
  }

  // 6. The race. A holds its claim uncommitted; B claims meanwhile and must
  //    wait, then see A's committed row and update nothing.
  async function race(sqlFor: (id: number, at: number) => ReturnType<typeof sql>) {
    const id = await seed();
    const a = await pool.connect();
    const b = await pool.connect();
    try {
      await a.query("BEGIN");
      const qa = sqlFor(id, 0);
      const compiled = dialect.sqlToQuery(qa);
      const ra = await a.query(compiled.sql, compiled.params as unknown[]);
      const qb = dialect.sqlToQuery(sqlFor(id, 1000));
      const pb = b.query(qb.sql, qb.params as unknown[]);
      await new Promise((r) => setTimeout(r, 300));     // B is now blocked on A's row lock
      await a.query("COMMIT");
      const rb = await pb;
      return [ra.rowCount, rb.rowCount];
    } finally {
      a.release();
      b.release();
    }
  }
  {
    const [ra, rb] = await race((id, at) => claimMockupSql(id, iso(at), false, STALE_BEFORE(at)));
    check("6a racing claims: exactly one wins", ra === 1 && rb === 0, `got [${ra},${rb}]`);

    // The planted regression: the same rewrite with no claim condition. If
    // this ALSO reported one winner, check 6a would prove nothing.
    const unguarded = (id: number, at: number) =>
      sql`UPDATE suggestions s SET preview = ${withMockup({ status: "drawing", requestedAt: iso(at), screens: [], notDrawn: [], contextFiles: [] })}
          WHERE s.id = ${id}
            AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.preview->'kinds') u WHERE u->>'kind' = 'ui')
          RETURNING s.id`;
    const [ua, ub] = await race(unguarded);
    check("6b without the condition both win (the race can fail)", ua === 1 && ub === 1, `got [${ua},${ub}]`);
  }

  // 7. A late finisher whose stale claim was taken does not overwrite the new one.
  {
    const id = await seed();
    await claim(id, 0);
    await claim(id, 4 * 60_000);
    const late = rows(await db.execute(completeMockupSql(id, iso(0), {
      status: "ready", requestedAt: iso(0), screens: [], notDrawn: [], contextFiles: [],
    })));
    const m = storedMockup((await read(id)).preview);
    check("7 the old claim's result is not stored over the new claim", late === 0 && m?.requestedAt === iso(4 * 60_000) && m.status === "drawing");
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
