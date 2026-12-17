/**
 * M-2c: the routine catalog holds text from a customer repository, so it may
 * reach a prompt only through `catalogPromptBlock` (inside `<untrusted>`).
 * Text-level, like the other guards; the wrapping itself is tested in
 * routineFinder.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../..", import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [p] : [];
  });
}

/** Code only: block and line comments may name the functions they describe. */
const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const SOURCES = files(SRC).map((p) => ({ rel: relative(SRC, p).split("\\").join("/"), text: code(readFileSync(p, "utf8")) }));

test("the catalog's raw text and entries are read only inside catalog.ts", () => {
  for (const { rel, text } of SOURCES) {
    if (rel === "services/mIndex/catalog.ts") continue;
    assert.ok(!/\bcatalog\??\.(text|entries\b(?!\.length))/.test(text), `${rel} reads the catalog's text or entries`);
    assert.ok(!/\brenderEntry\s*\(/.test(text), `${rel} renders catalog entries`);
  }
});

test("only the retrieval module builds a catalog or wraps one", () => {
  const allowed = new Set(["services/mIndex/catalog.ts", "services/codeIndexRetrieval.ts"]);
  for (const { rel, text } of SOURCES) {
    if (allowed.has(rel)) continue;
    assert.ok(!/\b(buildRoutineCatalog|catalogPromptBlock)\b/.test(text), `${rel} builds or wraps a catalog`);
  }
});

test("the planner's catalog comes from plannerCatalogBlock and nothing else", () => {
  const run = SOURCES.find((s) => s.rel === "services/runService.ts")!.text;
  const assigned = [...run.matchAll(/routineCatalog\s*:\s*([^,\n}]+)/g)].map((m) => m[1].trim());
  assert.ok(assigned.length > 0, "runService passes a catalog");
  for (const a of assigned) assert.match(a, /^plannerCatalogBlock\(/);
  for (const { rel, text } of SOURCES) {
    if (rel === "services/runService.ts" || rel === "services/planningService.ts") continue;
    assert.ok(!/routineCatalog\s*:/.test(text), `${rel} passes a routine catalog`);
  }
});
