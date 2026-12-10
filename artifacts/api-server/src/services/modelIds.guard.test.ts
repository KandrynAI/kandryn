import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Model ids live in services/modelIds.ts and nowhere else in the server.
 *
 * The id that retired on 2026-11-30 was written out in a dozen files, so one
 * provider retirement broke generation, ranking, review, runbooks, tests,
 * breakdown, planning and the mockup at once, and fixing it meant finding every
 * copy. This fails the build when an id is written anywhere else, comments and
 * test files included: a comment naming an id is the next stale copy.
 *
 * Scans the server's src/ and scripts/. The only exemptions are the id file,
 * its own tests, and the tests of the model update family rule (0055).
 */

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
const SCANNED = ["src", "scripts"];
const EXEMPT = new Set([
  "src/services/modelIds.ts",
  "src/services/modelIds.test.ts",
  "src/services/modelIds.guard.test.ts",
  // The family rule (0055) is a rule about the shape of real ids; its tests
  // need ids written out.
  "src/services/modelUpdateCore.test.ts",
]);

/**
 * A provider model id: the Anthropic families, OpenAI's gpt-N and quoted
 * o-series ids, Gemini. Exported shape is the regex alone so the planted test
 * below exercises exactly what the scan uses.
 */
const MODEL_ID =
  /\bclaude-(?:sonnet|opus|haiku|fable|mythos|instant|\d)[\w.-]*|\b(?:chat)?gpt-\d[\w.-]*|\bgemini-\d[\w.-]*|["'`]o\d(?:-[a-z]+)*["'`]/;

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

function offenders(): string[] {
  const out: string[] = [];
  for (const dir of SCANNED) {
    for (const full of sourceFiles(join(ROOT, dir))) {
      const rel = relative(ROOT, full).split(sep).join("/");
      if (EXEMPT.has(rel)) continue;
      readFileSync(full, "utf8")
        .split("\n")
        .forEach((line, i) => {
          const m = line.match(MODEL_ID);
          if (m) out.push(`${rel}:${i + 1} ${m[0]}`);
        });
    }
  }
  return out;
}

test("no model id is written outside services/modelIds.ts", () => {
  assert.deepEqual(offenders(), [], "import the id from services/modelIds.ts instead");
});

test("the scan recognises every shape of id it is meant to catch", () => {
  // A guard that cannot fail proves nothing. Each of these, planted in a
  // source line, must be caught; each of the last group must not.
  for (const planted of [
    'model: "claude-sonnet-4-5",',
    'const M = "claude-sonnet-5-5";',
    "// claude-opus-5 is the fallback",
    'model: "claude-fable-5-2"',
    'model: "claude-haiku-4-5-20251001"',
    'model: "claude-3-5-sonnet-20241022"',
    'model: "gpt-4o"',
    'model: "gpt-5.1-mini"',
    'model: "o3"',
    'model: "gemini-2.5-pro"',
  ]) {
    assert.ok(MODEL_ID.test(planted), planted);
  }
  for (const benign of [
    "https://claude.ai/code",
    "claude-code",
    "import Anthropic from \"@anthropic-ai/sdk\";",
    "const o3 = 1;",
    "GOOGLE_GEMINI_API_KEY",
  ]) {
    assert.ok(!MODEL_ID.test(benign), benign);
  }
});
