import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_EDITION,
  EDITION_FEATURES,
  EDITION_IDS,
  EDITIONS,
  editionFromSetting,
  editionHasFeature,
  editionLabel,
  parseEdition,
} from "../../../../shared/types/edition.js";

/**
 * The edition file and the database agree (ED-1). The CHECK on teams.edition
 * is written twice, in the migration and in the Drizzle schema; both must list
 * exactly the editions in shared/types/edition.ts, or an edition could exist in
 * one place and be refused (or unknown) in the other.
 */

const REPO = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "..", "..");
const MIGRATION = readFileSync(join(REPO, "docs", "db", "0070_workspace_edition.sql"), "utf8");
const SCHEMA = readFileSync(join(REPO, "lib", "db", "src", "schema", "teams.ts"), "utf8");

function inList(text: string): string[] {
  const m = text.match(/IN\s*\(([^)]*)\)/);
  assert.ok(m, "no IN (...) list found");
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort();
}

test("the migration's CHECK lists exactly the editions in the edition file", () => {
  const code = MIGRATION.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
  const check = code.slice(code.indexOf("teams_edition_check CHECK"));
  assert.deepEqual(inList(check), [...EDITION_IDS].sort());
});

test("the Drizzle CHECK and type list exactly the editions in the edition file", () => {
  const check = SCHEMA.slice(SCHEMA.indexOf('check("teams_edition_check"'));
  assert.deepEqual(inList(check), [...EDITION_IDS].sort());
  const type = SCHEMA.match(/export type WorkspaceEdition = ([^;]+);/);
  assert.ok(type);
  assert.deepEqual([...type[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]).sort(), [...EDITION_IDS].sort());
});

test("the column defaults to the edition file's default, in both places", () => {
  assert.match(MIGRATION, new RegExp(`edition text NOT NULL DEFAULT '${DEFAULT_EDITION}'`));
  assert.match(SCHEMA, new RegExp(`\\.notNull\\(\\)\\.default\\("${DEFAULT_EDITION}"\\)`));
});

test("Standard turns on nothing; VistA turns on the M language pack and nothing else", () => {
  assert.deepEqual(EDITIONS.standard.features, []);
  assert.deepEqual(EDITIONS.vista.features, ["m_language_pack"]);
  for (const f of EDITION_FEATURES) assert.equal(editionHasFeature("standard", f), false);
  assert.equal(editionHasFeature("vista", "m_language_pack"), true);
});

test("an unknown or missing edition reads as Standard, never upward", () => {
  for (const v of [undefined, null, "", "VISTA", "Vista", "enterprise", 1, {}]) {
    assert.equal(parseEdition(v), "standard");
    assert.equal(editionHasFeature(v, "m_language_pack"), false);
    assert.equal(editionLabel(v), null);
  }
});

test("only VistA shows a label, and it names the edition and nothing more", () => {
  assert.equal(editionLabel("standard"), null);
  assert.equal(editionLabel("vista"), "VistA edition");
});

test("DEFAULT_WORKSPACE_EDITION: unset and blank are Standard, a known edition is taken, anything else is Standard and flagged", () => {
  assert.deepEqual(editionFromSetting(undefined), { edition: "standard", invalid: false });
  assert.deepEqual(editionFromSetting("  "), { edition: "standard", invalid: false });
  assert.deepEqual(editionFromSetting("vista"), { edition: "vista", invalid: false });
  assert.deepEqual(editionFromSetting(" vista "), { edition: "vista", invalid: false });
  assert.deepEqual(editionFromSetting("standard"), { edition: "standard", invalid: false });
  assert.deepEqual(editionFromSetting("VistA"), { edition: "standard", invalid: true });
  assert.deepEqual(editionFromSetting("m"), { edition: "standard", invalid: true });
});
