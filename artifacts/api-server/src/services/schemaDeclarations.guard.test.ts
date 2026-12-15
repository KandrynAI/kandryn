import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Every index, constraint and foreign key that 0066 creates is declared in the
 * Drizzle schema under the same name.
 *
 * `drizzle-kit push` silently drops an index, a CHECK or a foreign key that
 * the schema does not declare (CLAUDE.md §15, and the environments report,
 * which watched it remove two keys, a CHECK and nine indexes). 0066 was
 * written together with those declarations, and the comparison on a scratch
 * database showed push with nothing to drop. This keeps a later edit from
 * renaming one side only: TypeScript cannot see a SQL file.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");
const SQL = readFileSync(join(REPO, "docs", "db", "0066_workspace_access.sql"), "utf8");
const SCHEMA_DIR = join(REPO, "lib", "db", "src", "schema");
const SCHEMA = readdirSync(SCHEMA_DIR)
  .filter((f) => f.endsWith(".ts"))
  .map((f) => readFileSync(join(SCHEMA_DIR, f), "utf8"))
  .join("\n");

function namesIn0066(): string[] {
  const code = SQL.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
  const names = new Set<string>();
  for (const m of code.matchAll(/CREATE (?:UNIQUE )?INDEX IF NOT EXISTS (\w+)/g)) names.add(m[1]);
  for (const m of code.matchAll(/ADD CONSTRAINT (\w+)/g)) names.add(m[1]);
  // The foreign keys are rows of a VALUES list: ('table', 'name', 'col', ...).
  for (const m of code.matchAll(/\(\s*'\w+',\s*'(\w+)',\s*'\w+',\s*'\w+',\s*'(?:RESTRICT|SET NULL|CASCADE)'\s*\)/g)) {
    names.add(m[1]);
  }
  return [...names].sort();
}

test("0066 creates the objects this guard expects to find", () => {
  // 1 unique key + 2 read indexes + 9 re-asserted indexes, 2 CHECKs, 14 keys.
  assert.equal(namesIn0066().length, 28, namesIn0066().join(", "));
});

test("every object 0066 creates is declared in the Drizzle schema by the same name", () => {
  const missing = namesIn0066().filter((n) => !SCHEMA.includes(`"${n}"`));
  assert.deepEqual(missing, [], `declare these in lib/db/src/schema or push will drop them: ${missing.join(", ")}`);
});
