import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The change preview never runs customer code, and never calls a model.
 *
 * Level 1 (PV-1) classifies a change set from paths and from file text read as
 * TEXT. Three things follow, and none of them is a type error, so they are
 * checked here in the style of `indexClaim.guard.test.ts`,
 * `modelKey.guard.test.ts` and `gitWrite.guard.test.ts`:
 *
 *  1. Nothing under services/preview/ may reach a process. A customer's
 *     `tailwind.config.js` or `knexfile.js` is the obvious temptation — run it
 *     and you get the real values — and running it would execute the
 *     customer's code inside our serverless function. The UI style extractor
 *     (0042) made the same call and parses statically instead.
 *  2. Nothing here may call a model. A classification that asks a model is a
 *     different feature with a different cost and a different failure mode, and
 *     PV-1 is specified as rules only.
 *  3. Nothing here may use `EXCLUDED_PATH` from `baselineScanCore.ts`. It is
 *     the right exclusion list for a SECURITY scan and the wrong one here: it
 *     excludes `migrations/`, and a migration is the single most important
 *     thing this classifier has to report.
 */

const PREVIEW_DIR = fileURLToPath(new URL(".", import.meta.url));

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "node_modules") sourceFiles(full, out);
    } else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

/** This file's own comments name every banned token; they must not trip it. */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

const files = sourceFiles(PREVIEW_DIR).map((full) => ({
  rel: relative(PREVIEW_DIR, full).split(sep).join("/"),
  code: stripComments(readFileSync(full, "utf8")),
}));

test("guard: there are source files to scan", () => {
  // Without this, every assertion below passes on an empty list.
  assert.ok(files.length >= 4, `expected the preview service's files, found ${files.length}`);
  const names = files.map((f) => f.rel).sort();
  for (const expected of ["classify.ts", "classifyRules.ts", "previewService.ts"]) {
    assert.ok(names.includes(expected), `${expected} was not scanned (names: ${names.join(", ")})`);
  }
});

test("nothing under services/preview/ can reach a process or an evaluator", () => {
  const banned = [
    "child_process",
    "node:child_process",
    "spawnSync",
    "execSync",
    "execFileSync",
    "spawn(",
    "exec(",
    "execFile(",
    "eval(",
    "new Function(",
    "vm.runInNewContext",
    "createRequire",
    "require(",
    "import(",
  ];
  const offenders: string[] = [];
  for (const { rel, code } of files) {
    code.split("\n").forEach((line, i) => {
      for (const token of banned) {
        if (line.includes(token)) offenders.push(`${rel}:${i + 1}  ${token}`);
      }
    });
  }
  assert.deepEqual(
    offenders,
    [],
    "The change preview reads a customer's files as TEXT. Running one would " +
      "execute the customer's code inside our function.\n" +
      offenders.join("\n"),
  );
});

test("nothing under services/preview/ calls a model", () => {
  const banned = [
    "@anthropic-ai/sdk",
    "Anthropic(",
    "openai",
    "OpenAI(",
    "resolveModelKey",
    "resolveModelKeys",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "messages.create",
    "chat.completions",
    "aiService",
  ];
  const offenders: string[] = [];
  for (const { rel, code } of files) {
    code.split("\n").forEach((line, i) => {
      for (const token of banned) {
        if (line.includes(token)) offenders.push(`${rel}:${i + 1}  ${token}`);
      }
    });
  }
  assert.deepEqual(
    offenders,
    [],
    "PV-1 is rules only. A model call here is a different feature with a " +
      "different cost and a different failure mode.\n" +
      offenders.join("\n"),
  );
});

test("nothing under services/preview/ makes a network call", () => {
  const banned = ["fetch(", "axios", "undici", "http.request", "https.request", "node:http", "node:https"];
  const offenders: string[] = [];
  for (const { rel, code } of files) {
    code.split("\n").forEach((line, i) => {
      for (const token of banned) {
        if (line.includes(token)) offenders.push(`${rel}:${i + 1}  ${token}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `The preview step is pure classification over rows already stored.\n${offenders.join("\n")}`);
});

test("the security scan's exclusion list is not reused here", () => {
  // It excludes migrations/, and a migration is the most important thing this
  // classifier has to report. The exclusions here are IGNORE_RULES.
  const offenders: string[] = [];
  for (const { rel, code } of files) {
    code.split("\n").forEach((line, i) => {
      if (/EXCLUDED_PATH|baselineScanCore|reviewScanCore/.test(line)) offenders.push(`${rel}:${i + 1}`);
    });
  }
  assert.deepEqual(
    offenders,
    [],
    `EXCLUDED_PATH excludes migrations/. Using it would drop the one kind of ` +
      `file a reviewer most needs to see.\n${offenders.join("\n")}`,
  );
});

test("the classifier writes no file content: every stored field is a path, an id or a count", () => {
  // The leak that matters is `content` reaching the stored shape. Checked
  // structurally: the only places `f.content` may be read are a rule's `match`
  // and `prepareFile`, never an object literal that is returned.
  const classify = files.find((f) => f.rel === "classify.ts");
  assert.ok(classify, "classify.ts not scanned");
  const offenders = classify.code
    .split("\n")
    .map((line, i) => ({ line, i }))
    .filter(({ line }) => /\bcontent\s*[,:}]/.test(line) && /path:|rule:|reason:|push\(/.test(line))
    .map(({ i }) => `classify.ts:${i + 1}`);
  assert.deepEqual(offenders, [], `A stored object carries file content.\n${offenders.join("\n")}`);
});

test("a real environment file's content is blanked before any rule sees it", () => {
  const classify = files.find((f) => f.rel === "classify.ts");
  assert.ok(classify, "classify.ts not scanned");
  // The one line doing this job. Pinned so a refactor cannot quietly drop it.
  assert.match(classify.code, /REAL_ENV_FILE\.test\(/);
  assert.match(classify.code, /secretFile \|\| op === "delete"/);
});
