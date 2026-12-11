// The behavior table's "preparing" claim, against a real Postgres.
// Needs DATABASE_URL and truncates runs, tasks, projects and suggestions; see
// ../sequence-verify/README.md for the throwaway-database recipe.
//
// The claim SQL is shared with the screen mockup (services/preview/detailClaim.ts),
// keyed on the kind and the detail key. Besides the mockup script's checks,
// this one proves the two claims on one row do not disturb each other, and,
// like check 6b there, plants the regression to prove the race can fail.
import { db, pool, projectsTable, tasksTable, runsTable, suggestionsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

const dialect = new PgDialect();
import { claimTableSql, completeTableSql, storedTable } from "../../src/services/preview/behaviorTableService.js";
import { claimMockupSql, storedMockup } from "../../src/services/preview/mockupService.js";
import { withKindDetail } from "../../src/services/preview/detailClaim.js";
import { emptyTable } from "../../src/services/preview/behaviorTableCore.js";
import type { ChangePreview } from "../../../../shared/types/changePreview.js";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${detail}`); }
};

const U = "u_behavior_1";
const iso = (ms: number) => new Date(Date.UTC(2026, 11, 11, 10, 0, 0) + ms).toISOString();
const STALE_BEFORE = (now: number) => iso(now - 3 * 60_000);

function preview(withBehavior = true): ChangePreview {
  return {
    version: 1,
    generatedAt: iso(0),
    kinds: [
      ...(withBehavior
        ? [{ kind: "behavior" as const, files: [{ path: "src/days.ts", op: "edit" as const, rule: "behavior.source" }], detail: null }]
        : []),
      {
        kind: "ui",
        files: [{ path: "src/A.tsx", op: "edit", rule: "ui.component_file" }],
        detail: { styleChanges: { status: "none", files: [] } },
      },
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
    .values({ runId: run.id, agent: "claude", explanation: "e", language: "ts", preview: p, previewStatus: "ready" }).returning();
  return s.id;
}

const rows = (r: unknown) => (Array.isArray(r) ? r : ((r as { rows?: unknown[] }).rows ?? [])).length;
const claim = async (id: number, at: number, redo = false) =>
  rows(await db.execute(claimTableSql(id, iso(at), redo, STALE_BEFORE(at)))) === 1;
const read = async (id: number) => (await db.select().from(suggestionsTable).where(eq(suggestionsTable.id, id)))[0];

async function main() {
  await reset();

  // 1. A first claim wins; a second, while the first is fresh, loses.
  {
    const id = await seed();
    check("1a first claim succeeds", await claim(id, 0));
    check("1b a second claim one minute later is refused", !(await claim(id, 60_000)));
    const t = storedTable((await read(id)).preview);
    check("1c the row reads as preparing, with our timestamp", t?.status === "preparing" && t.requestedAt === iso(0));
  }

  // 2. A claim older than three minutes can be taken.
  {
    const id = await seed();
    await claim(id, 0);
    check("2 a stale preparing claim is reclaimed", await claim(id, 3 * 60_000 + 1));
  }

  // 3. Ready refuses without redo, and is replaced with it.
  {
    const id = await seed();
    await claim(id, 0);
    const done = rows(await db.execute(completeTableSql(id, iso(0), {
      ...emptyTable("ready", iso(0)), completedAt: iso(1000), filesRead: ["src/days.ts"],
    })));
    check("3a completing our own claim stores the table", done === 1 && storedTable((await read(id)).preview)?.status === "ready");
    check("3b ready, no redo: refused", !(await claim(id, 10 * 60_000)));
    check("3c ready, redo: claimed", await claim(id, 10 * 60_000, true));
  }

  // 4. No behavior kind, or no preview at all: nothing to claim, the row untouched.
  {
    const id = await seed(preview(false));
    const before = JSON.stringify((await read(id)).preview);
    check("4a no behavior kind: refused", !(await claim(id, 0)));
    check("4b and the preview is unchanged", JSON.stringify((await read(id)).preview) === before);
    const nullId = await seed(null);
    check("4c a null preview: refused, still null", !(await claim(nullId, 0)) && (await read(nullId)).preview === null);
  }

  // 5. Only the behavior kind's detail.table changes; order and other kinds survive.
  {
    const id = await seed();
    await claim(id, 0);
    const p = (await read(id)).preview as ChangePreview;
    check("5a kinds keep their order", p.kinds.map((k) => k.kind).join(",") === "behavior,ui,config");
    check("5b the ui kind keeps its style changes", p.kinds[1].detail?.styleChanges?.status === "none");
    check("5c the config kind is untouched", p.kinds[2].detail === null);
  }

  // 6. A mockup and a table on one suggestion: each claim sees only its own.
  {
    const id = await seed();
    const m = rows(await db.execute(claimMockupSql(id, iso(0), false, STALE_BEFORE(0)))) === 1;
    const t = await claim(id, 1000);
    const p = (await read(id)).preview;
    check("6a a drawing in progress does not block the table", m && t);
    check("6b both records stand", storedMockup(p)?.status === "drawing" && storedTable(p)?.status === "preparing");
  }

  // 7. The race. A holds its claim uncommitted; B claims meanwhile and must
  //    wait, then see A's committed row and update nothing.
  async function race(sqlFor: (id: number, at: number) => ReturnType<typeof sql>) {
    const id = await seed();
    const a = await pool.connect();
    const b = await pool.connect();
    try {
      await a.query("BEGIN");
      const compiled = dialect.sqlToQuery(sqlFor(id, 0));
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
    const [ra, rb] = await race((id, at) => claimTableSql(id, iso(at), false, STALE_BEFORE(at)));
    check("7a racing claims: exactly one wins", ra === 1 && rb === 0, `got [${ra},${rb}]`);

    // The planted regression: the same rewrite with no claim condition.
    const unguarded = (id: number, at: number) =>
      sql`UPDATE suggestions s SET preview = ${withKindDetail("behavior", "table", emptyTable("preparing", iso(at)))}
          WHERE s.id = ${id}
            AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.preview->'kinds') u WHERE u->>'kind' = 'behavior')
          RETURNING s.id`;
    const [ua, ub] = await race(unguarded);
    check("7b without the condition both win (the race can fail)", ua === 1 && ub === 1, `got [${ua},${ub}]`);
  }

  // 8. A late finisher whose stale claim was taken does not overwrite the new one.
  {
    const id = await seed();
    await claim(id, 0);
    await claim(id, 4 * 60_000);
    const late = rows(await db.execute(completeTableSql(id, iso(0), emptyTable("ready", iso(0)))));
    const t = storedTable((await read(id)).preview);
    check("8 the old claim's result is not stored over the new claim", late === 0 && t?.requestedAt === iso(4 * 60_000) && t.status === "preparing");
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
