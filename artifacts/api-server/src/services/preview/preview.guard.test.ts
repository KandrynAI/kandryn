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
 *  2. Nothing here may call a model, with TWO exceptions: `mockupService.ts`,
 *     the screen mockup, and `behaviorTableService.ts`, the behavior table.
 *     Each makes one agent call when a reviewer asks for it. A classification
 *     that asks a model is a different feature with a different cost and a
 *     different failure mode, and PV-1 is specified as rules only. The
 *     exceptions are named here so a third file cannot join them unnoticed,
 *     and their pure halves (`mockupCore.ts`, `behaviorTableCore.ts`) are held
 *     to the rule like everything else.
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

/** The files allowed a model client and the network it needs: each makes one call a reviewer asked for. */
const MODEL_ALLOWED = new Set(["mockupService.ts", "behaviorTableService.ts"]);

test("nothing under services/preview/ calls a model, except the screen mockup and behavior table services", () => {
  const banned = [
    "@anthropic-ai/sdk",
    "Anthropic(",
    "openai",
    "OpenAI(",
    "resolveModelKey",
    "resolveModelKeys",
    "resolveProjectCredential",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "messages.create",
    "chat.completions",
    "aiService",
  ];
  const offenders: string[] = [];
  for (const { rel, code } of files.filter((f) => !MODEL_ALLOWED.has(f.rel))) {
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
  for (const { rel, code } of files.filter((f) => !MODEL_ALLOWED.has(f.rel))) {
    code.split("\n").forEach((line, i) => {
      for (const token of banned) {
        if (line.includes(token)) offenders.push(`${rel}:${i + 1}  ${token}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `The preview step is pure classification over rows already stored.\n${offenders.join("\n")}`);
});

test("the screen mockup service is the one file with a model client, and it exists", () => {
  const svc = files.find((f) => f.rel === "mockupService.ts");
  assert.ok(svc, "mockupService.ts was not scanned");
  assert.match(svc.code, /new Anthropic\(\{ apiKey \}\)/, "the client is built from the resolved key, never the environment");
  // The key is the run's PROJECT's (TA-3), through the one resolver.
  assert.match(svc.code, /resolveProjectCredential\(/);
  // The pure half stays pure: no model, no key, no network.
  const core = files.find((f) => f.rel === "mockupCore.ts");
  assert.ok(core, "mockupCore.ts was not scanned");
  for (const token of ["@anthropic-ai/sdk", "resolveModelKey", "resolveProjectCredential", "messages.create", "fetch(", "@workspace/db"]) {
    assert.ok(!core.code.includes(token), `mockupCore.ts must stay pure (found ${token})`);
  }
});

test("the behavior table service has a model client built from the resolved key, and its pure half stays pure", () => {
  const svc = files.find((f) => f.rel === "behaviorTableService.ts");
  assert.ok(svc, "behaviorTableService.ts was not scanned");
  assert.match(svc.code, /new Anthropic\(\{ apiKey \}\)/, "the client is built from the resolved key, never the environment");
  // The key is the run's PROJECT's (TA-3), through the one resolver.
  assert.match(svc.code, /resolveProjectCredential\(/);
  assert.match(svc.code, /getModel\("behavior_table"\)/, "the model id comes from the settings, never a literal");
  const core = files.find((f) => f.rel === "behaviorTableCore.ts");
  assert.ok(core, "behaviorTableCore.ts was not scanned");
  for (const token of ["@anthropic-ai/sdk", "resolveModelKey", "resolveProjectCredential", "messages.create", "fetch(", "@workspace/db"]) {
    assert.ok(!core.code.includes(token), `behaviorTableCore.ts must stay pure (found ${token})`);
  }
});

test("the behavior table never writes the reserved \"observed\" basis", () => {
  // "observed" belongs to a later step that runs the change in a sandbox.
  // Nothing here runs anything, so the word may not appear as a value.
  for (const rel of ["behaviorTableCore.ts", "behaviorTableService.ts"]) {
    const f = files.find((x) => x.rel === rel);
    assert.ok(f, `${rel} was not scanned`);
    assert.ok(!/["'`]observed["'`]/.test(f.code), `${rel} writes the "observed" basis`);
  }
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
