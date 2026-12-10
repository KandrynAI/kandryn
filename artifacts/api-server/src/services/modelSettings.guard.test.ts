import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Nothing outside services/modelUpdate.ts writes `model_settings.model_id`
 * (0055).
 *
 * The whole design rests on one rule: a model is switched only by the
 * scheduled check, after a smoke test, with a change-log row and an alert. A
 * second writer (a route, a request path that "helpfully" switches on a 404, a
 * script) would move every customer's runs to another model with none of
 * that. Calls may only FLAG a purpose, which writes `status` and
 * `last_checked_at` and never the id.
 *
 * Scans the server's src/ and scripts/. A hand-applied SQL statement in the
 * Supabase editor is outside the code and outside this guard, on purpose: it
 * is the documented way for a person to set a model.
 */

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
const SCANNED = ["src", "scripts"];
const ALLOWED = new Set(["src/services/modelUpdate.ts", "src/services/modelSettings.guard.test.ts"]);

const WRITES: RegExp[] = [
  // Any insert can set the id, and an upsert can overwrite it.
  /\.insert\(\s*modelSettingsTable\b/,
  /\binsert\s+into\s+model_settings\b/i,
  // An ORM update whose .set({...}) names the id.
  /\.update\(\s*modelSettingsTable\s*\)\s*\.set\(\s*\{[^}]*\bmodelId\b/,
  // A raw update that assigns the column in its SET clause (before any WHERE).
  /\bupdate\s+model_settings\s+set\b(?:(?!\bwhere\b)[\s\S]){0,600}?\bmodel_id\s*=/i,
];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "node_modules") sourceFiles(full, out);
    } else if (/\.(ts|tsx|mts|js|mjs)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

function writersIn(code: string): string[] {
  return WRITES.filter((re) => re.test(code)).map((re) => re.source);
}

test("only the model update module writes model_settings.model_id", () => {
  const offenders: string[] = [];
  for (const dir of SCANNED) {
    for (const full of sourceFiles(join(ROOT, dir))) {
      const rel = relative(ROOT, full).split(sep).join("/");
      if (ALLOWED.has(rel)) continue;
      for (const w of writersIn(readFileSync(full, "utf8"))) offenders.push(`${rel}  matches ${w}`);
    }
  }
  assert.deepEqual(offenders, [], "Switch models only in services/modelUpdate.ts");
});

test("the model update module is still the writer (the guard is not guarding nothing)", () => {
  const code = readFileSync(join(ROOT, "src/services/modelUpdate.ts"), "utf8");
  assert.ok(writersIn(code).length >= 2, "expected the seed insert and the change update");
});

test("the scan catches every shape of write it is meant to, and not a status flag", () => {
  for (const planted of [
    "await db.insert(modelSettingsTable).values({ purpose, modelId })",
    "INSERT INTO model_settings (purpose, model_id) VALUES ('x', 'y')",
    "await db.update(modelSettingsTable).set({ status: 'ok', modelId: next })",
    "await db.update(modelSettingsTable)\n  .set({\n    modelId: next,\n  })",
    "sql`UPDATE model_settings SET model_id = ${next} WHERE purpose = ${p}`",
    "sql`UPDATE model_settings\n  SET status = 'ok',\n      model_id = ${next}`",
  ]) {
    assert.ok(writersIn(planted).length > 0, planted);
  }
  for (const benign of [
    "await db.update(modelSettingsTable).set({ status: 'failing', lastCheckedAt: null }).where(eq(modelSettingsTable.modelId, model))",
    "db.select({ modelId: modelSettingsTable.modelId }).from(modelSettingsTable)",
    "sql`UPDATE model_settings SET status = 'failing' WHERE model_id = ${m}`",
  ]) {
    assert.deepEqual(writersIn(benign), [], benign);
  }
});
