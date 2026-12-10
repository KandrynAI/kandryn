/**
 * Model settings (0055): data-layer checks.
 *
 * The unit tests beside the source cover every decision with an injected
 * store. These cover what only Postgres can say: the conditional claim under
 * a real race, its 24-hour and failing-flag conditions, the store's write of a
 * change with its log row, that a change made by hand during a check stands,
 * and that a call's flag writes the status and never the id.
 *
 * Needs DATABASE_URL. Truncates the three model tables. See README.md.
 */

import { sql, eq } from "drizzle-orm";
import { db, modelChangeLogTable, modelSettingsTable } from "@workspace/db";
import { claimProvider, dbModelStore, seedRows } from "../../src/services/modelUpdate.js";
import { noteModelFailure } from "../../src/services/modelSettings.js";
import type { PurposeOutcome } from "../../src/services/modelUpdateCore.js";

let pass = 0;
let fail = 0;

function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function reset() {
  await db.execute(sql`TRUNCATE model_settings, model_change_log, model_provider_state RESTART IDENTITY`);
  await dbModelStore.seed("anthropic", seedRows("anthropic"));
}

async function race(n: number): Promise<boolean[]> {
  // Raced directly: the claim function, not two whole checks, which would
  // serialize on the pool and pass even with the condition deleted.
  return Promise.all(Array.from({ length: n }, () => claimProvider("anthropic")));
}

async function main() {
  console.log("claim");
  await reset();
  const first = await race(5);
  check("seeded rows are due, and exactly one of five racing claims wins", first.filter(Boolean).length === 1, JSON.stringify(first));
  check("a second claim inside the stale window is refused", (await race(1))[0] === false);

  await db.execute(sql`UPDATE model_provider_state SET claimed_at = now() - interval '5 minutes'`);
  await db.execute(sql`UPDATE model_settings SET last_checked_at = now(), status = 'ok'`);
  check("with every purpose checked today, a stale claim still does not win", (await race(1))[0] === false);

  await db.execute(sql`UPDATE model_settings SET last_checked_at = now() - interval '25 hours' WHERE purpose = 'review'`);
  check("a purpose last checked over a day ago makes the provider due", (await race(1))[0] === true);

  await db.execute(sql`UPDATE model_provider_state SET claimed_at = now() - interval '5 minutes'`);
  await db.execute(sql`UPDATE model_settings SET last_checked_at = now(), status = 'ok'`);
  const [ranking] = await db.select().from(modelSettingsTable).where(eq(modelSettingsTable.purpose, "ranking"));
  await noteModelFailure(ranking.modelId, Object.assign(new Error("not_found_error: model"), { status: 404 }));
  const after = await db.select().from(modelSettingsTable);
  const flagged = after.filter((r) => r.status === "failing");
  check(
    "a call's flag marks every purpose on that model failing and due, and changes no id",
    flagged.length > 0 && flagged.every((r) => r.lastCheckedAt == null && r.modelId === ranking.modelId),
    String(flagged.length),
  );
  check("the flag makes the provider due at once", (await race(1))[0] === true);

  console.log("applyChange");
  await reset();
  const outcome: PurposeOutcome = {
    purpose: "ranking",
    from: ranking.modelId,
    to: "next-model",
    reason: "update",
    status: "ok",
    fallbackIds: [ranking.modelId],
    tried: [{ id: "next-model", passed: true }],
    problem: null,
  };
  check("a change is written", (await dbModelStore.applyChange("anthropic", outcome)) === true);
  const [changed] = await db.select().from(modelSettingsTable).where(eq(modelSettingsTable.purpose, "ranking"));
  check(
    "the row names the new id, keeps the old one first, and says the system did it",
    changed.modelId === "next-model" && changed.fallbackIds[0] === ranking.modelId && changed.updatedBy === "system" && changed.status === "ok",
  );
  const log = await db.select().from(modelChangeLogTable);
  check("one change-log row, with from and to", log.length === 1 && log[0].fromModel === ranking.modelId && log[0].toModel === "next-model");
  check(
    "a row changed by hand meanwhile is left alone, and nothing is logged",
    (await dbModelStore.applyChange("anthropic", outcome)) === false && (await db.select().from(modelChangeLogTable)).length === 1,
  );

  console.log("seed");
  await dbModelStore.seed("anthropic", seedRows("anthropic"));
  const [still] = await db.select().from(modelSettingsTable).where(eq(modelSettingsTable.purpose, "ranking"));
  check("seeding again never overwrites a row", still.modelId === "next-model");

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
