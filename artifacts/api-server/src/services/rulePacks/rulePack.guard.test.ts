/**
 * SD-2: rule wording lives in the pack files and nowhere else.
 *
 * Every generator line, scanner line and framing line from every shipped pack
 * is searched for in the code of the API, the app, the shared types and the
 * database schema, tests included. A hit means a second copy of a rule exists,
 * which is how a prompt and the pack quietly drift apart. The pack files, the
 * test-only pack and the stored before-texts (.txt, which pin today's wording
 * on purpose) are the only places it may appear.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { activeRuleSet } from "./rulePack.js";

const API = fileURLToPath(new URL("../../..", import.meta.url));
const ROOT = join(API, "..", "..");
const ROOTS = [
  join(API, "src"),
  join(API, "scripts"),
  join(API, "build.mjs"),
  join(ROOT, "shared"),
  join(ROOT, "lib", "db", "src"),
  join(ROOT, "artifacts", "dev-copilot", "src"),
];
const PACKS = join(API, "src", "services", "rulePacks", "packs");
const TEST_PACK = join(API, "src", "services", "__fixtures__", "rulePack", "testlang.json");

function files(p: string): string[] {
  const st = statSync(p, { throwIfNoEntry: false });
  if (!st) return [];
  if (!st.isDirectory()) return [p];
  return readdirSync(p).flatMap((n) => (n === "node_modules" || n === "dist" ? [] : files(join(p, n))));
}

/** Every piece of rule wording the shipped packs hold. */
function wording(): string[] {
  const set = activeRuleSet();
  const b = set.core.generatorBlock;
  const out = [b.heading.replace(/^#+\s*/, ""), b.intro, ...b.closing];
  for (const p of [set.core, ...set.languages]) for (const r of p.rules) out.push(r.generator, r.scanner, r.severity);
  return out;
}

test("rule wording appears only in the pack files", () => {
  const phrases = wording();
  assert.ok(phrases.length >= 33);
  const hits: string[] = [];
  for (const f of ROOTS.flatMap(files)) {
    if (f.startsWith(PACKS) || f === TEST_PACK) continue;
    if (!/\.(ts|tsx|js|mjs|cjs|json)$/.test(f)) continue;
    const text = readFileSync(f, "utf8");
    for (const p of phrases) if (text.includes(p)) hits.push(`${relative(ROOT, f)}: "${p}"`);
  }
  assert.deepEqual(hits, []);
});
