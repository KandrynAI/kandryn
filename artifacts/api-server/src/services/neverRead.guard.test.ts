import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The never-read filter (M-0) holds only if nothing goes around it. Three
 * guards, each failing the build:
 *
 * 1. A repository read that bypasses the filter: provider file and tree calls
 *    live only in the git layer, every GitService client is wrapped by
 *    NeverReadFilteredClient, the estimate tree is filtered, and every read of
 *    a stored graph goes through `readableGraph`.
 * 2. A never-read path opened outside a registered reader: the unfiltered
 *    client is reached only through `openNeverReadFile`, and only
 *    neverReadReaders.ts calls that.
 * 3. A second list: the never-read extensions and the `.env` rule are written
 *    in shared/types/neverRead.ts and nowhere else (the indexing service's
 *    Python mirror is held equal by neverRead.parity.test.ts).
 */

const SRC = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const ROOT = join(SRC, "../../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

const rel = (f: string) => relative(SRC, f).split(sep).join("/");
const isTest = (f: string) => /\.test\.tsx?$/.test(f);
const serverFiles = walk(SRC).filter((f) => !isTest(f));
const read = (f: string) => readFileSync(f, "utf8");

/** Provider calls that list or read repository files. */
const PROVIDER_READ = /object\(expression|\.getContent\s*\(|\.getTree\s*\(|\.getBlob\s*\(|\/git\/trees\/|\/items\?|\/contents\/|raw\.githubusercontent|clone_from|git clone/;

const GIT_LAYER: Record<string, string> = {
  "services/gitService.ts": "The provider clients. Every one is wrapped by NeverReadFilteredClient in the GitService constructor.",
  "services/fileRead.ts": "Pure decoding of a provider reply; the calls are injected by gitService.ts.",
  "services/readMany.ts": "Batched reads (M-2a); the calls are injected by gitService.ts and every result goes back through NeverReadFilteredClient.",
  "adapters/gitService.ts": "The connect-time estimate tree; its one export returns readablePaths(...).",
};

test("1a. provider file and tree reads live only in the git layer", () => {
  const offenders = serverFiles.filter((f) => PROVIDER_READ.test(read(f)) && !(rel(f) in GIT_LAYER)).map(rel);
  assert.deepEqual(offenders, [], "Read repository files through GitService so the never-read filter applies.");
});

test("1b. every GitService client is filtered", () => {
  const src = read(join(SRC, "services/gitService.ts"));
  assert.match(src, /this\.client = new NeverReadFilteredClient\(client\);/);
  // The provider clients are constructed only in forRepo, then handed to the constructor.
  const ctor = [...src.matchAll(/new (GitHubClient|AzureReposClient)\(/g)];
  assert.equal(ctor.length, 2);
  for (const f of serverFiles.filter((f) => rel(f) !== "services/gitService.ts")) {
    assert.doesNotMatch(read(f), /new (GitHubClient|AzureReposClient|NeverReadFilteredClient)\(/, rel(f));
    assert.doesNotMatch(read(f), /GitService\.forClient\(/, `${rel(f)}: forClient is for tests`);
  }
  // Reads inside GitService go through the filtered client.
  const service = src.slice(src.indexOf("export class GitService"));
  const unfilteredUses = [...service.matchAll(/this\.unfiltered\./g)].length;
  assert.equal(unfilteredUses, 1, "only openNeverReadFile may use the unfiltered client");
});

test("1c. the estimate tree is filtered", () => {
  const src = read(join(SRC, "adapters/gitService.ts"));
  const returns = [...src.matchAll(/return (readablePaths\(await )?(?:await )?(fetchGitHubFilePaths|fetchAzureReposFilePaths)\(/g)];
  assert.equal(returns.length, 2);
  for (const r of returns) assert.ok(r[1], "each provider's list must be wrapped in readablePaths(...)");
});

test("1d. every read of a stored graph goes through readableGraph", () => {
  const offenders: string[] = [];
  for (const f of serverFiles) {
    read(f)
      .split("\n")
      .forEach((line, i) => {
        if (/repo\.graphJson\b/.test(line) && /graphJson\s+as\b/.test(line) && !/readableGraph\(/.test(line)) {
          offenders.push(`${rel(f)}:${i + 1}`);
        }
      });
  }
  assert.deepEqual(offenders, []);
});

test("2. only a registered reader opens a never-read path", () => {
  const callers = serverFiles.filter((f) => /\.openNeverReadFile\s*\(/.test(read(f))).map(rel);
  assert.deepEqual(callers.sort(), ["services/neverReadReaders.ts"]);
  const readers = read(join(SRC, "services/neverReadReaders.ts"));
  assert.match(readers, /export const NAMED_READERS: readonly NamedReader\[\] = Object\.freeze\(\[\]\);/, "the registry ships empty in M-0");
});

/** The list's tells: a never-read extension as a literal, or a `.env` name rule. */
const LIST_LITERAL = /["'`]\.(zwr|gsa|gbl|glo|kid|dat|gld|mjl|sqlite3?|db|mdb|accdb|bak|dump|hl7)["'`]/i;
const ENV_RULE = /startsWith\(\s*["'`]\.env|\/\^\\\.env/;
/** A second list of environment templates (spelled as a literal or a regex). */
const ENV_TEMPLATE_RULE = /\.env\\?\.\(?(example|sample|template|dist|defaults)\b/i;

const SECOND_LIST_ALLOWED: Record<string, string> = {
  "services/preview/classifyRules.ts":
    "REAL_ENV_FILE classifies an environment-file change for the change preview and blanks its content; since M-0 such a change is refused before it can apply, so this is a label, not a read rule.",
};

test("3. the never-read list lives in one file", () => {
  const files = [
    ...serverFiles,
    ...walk(join(ROOT, "artifacts/dev-copilot/src")).filter((f) => !isTest(f)),
    ...walk(join(ROOT, "shared/types")).filter((f) => !f.endsWith(`${sep}neverRead.ts`)),
  ];
  const offenders: string[] = [];
  for (const f of files) {
    const r = relative(ROOT, f).split(sep).join("/");
    const key = r.replace("artifacts/api-server/src/", "");
    const allowed = key in SECOND_LIST_ALLOWED;
    read(f)
      .split("\n")
      .forEach((line, i) => {
        if (/^\s*(\/\/|\*)/.test(line)) return;
        // The template names have no allowlist: not even the preview may keep its own.
        if (ENV_TEMPLATE_RULE.test(line)) offenders.push(`${r}:${i + 1}`);
        else if (!allowed && (LIST_LITERAL.test(line) || ENV_RULE.test(line))) offenders.push(`${r}:${i + 1}`);
      });
  }
  assert.deepEqual(offenders, [], "Use shared/types/neverRead.ts instead of a second list.");
  // The Python service: only its mirror says the extensions.
  for (const name of readdirSync(join(ROOT, "graphify-service"))) {
    if (!name.endsWith(".py") || name === "never_read.py") continue;
    assert.doesNotMatch(read(join(ROOT, "graphify-service", name)), LIST_LITERAL, name);
    assert.doesNotMatch(read(join(ROOT, "graphify-service", name)), ENV_TEMPLATE_RULE, name);
  }
});
