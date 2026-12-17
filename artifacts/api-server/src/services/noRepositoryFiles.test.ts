/**
 * M-1: a run whose agents saw no file from the repository is recorded and
 * shown, never failed. The pure halves: counting what each context read, the
 * response note, and the timeline line. The database write is raced in
 * scripts/m1-verify.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { publicRun } from "./failureCopy.js";
import { prepareEvent } from "./runEventCore.js";

// planningService imports the database client, which needs a URL to load;
// nothing here connects.
process.env.DATABASE_URL ??= "postgres://unused@127.0.0.1:1/unused";
const { assemblePlanContext } = await import("./planningService.js");

test("plan context counts the repository files it read, and zero when none could be", async () => {
  const plan = { files: [{ op: "edit" as const, path: "src/a.ts", rationale: "" }, { op: "create" as const, path: "src/b.ts", rationale: "" }] };
  const none = await assemblePlanContext(plan, async () => null, ["src/a.ts"]);
  assert.equal(none.filesRead, 0);
  const some = await assemblePlanContext(plan, async (p) => ({ content: `// ${p}\n`, sha: "s" }), ["src/a.ts", "src/c.ts"]);
  assert.equal(some.filesRead, 2);
  const empty = await assemblePlanContext(plan, async () => ({ content: "", sha: "s" }), ["src/a.ts"]);
  assert.equal(empty.filesRead, 0, "an empty file is not a file read");
});

test("a run whose manifest records zero repository files carries the amber note; others carry none", () => {
  const base = { id: 1, error: null, agentFailures: null, agentKeySource: null };
  const zero = publicRun({ ...base, contextManifest: { version: 2, sections: [], repositoryFilesRead: 0 } });
  assert.equal(zero.noRepositoryFiles?.code, "no_repository_files_read");
  assert.equal(zero.noRepositoryFiles?.sentence, "Generated without reading any file from this repository.");
  assert.equal(zero.error, null, "it is not a failure");
  assert.equal(publicRun({ ...base, contextManifest: null }).noRepositoryFiles, null);
  assert.equal(publicRun({ ...base, contextManifest: { version: 2, sections: [] } }).noRepositoryFiles, null);
  assert.equal(publicRun(base).noRepositoryFiles, null);
});

test("the timeline line says no file was read, in amber, with a count and nothing else", () => {
  const e = prepareEvent({ agent: "system", type: "context.read", status: "warn", data: { kind: "repo_files", included: 0 } });
  assert.ok(e);
  assert.equal(e!.summary, "Read no file from this repository");
  assert.equal(e!.status, "warn");
  assert.deepEqual(e!.data, { kind: "repo_files", included: 0 });
});
