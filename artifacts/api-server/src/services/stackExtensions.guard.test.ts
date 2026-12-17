/**
 * Every language the stack detector can return maps to the file types a run
 * reads for context. A language missing from STACK_EXTENSIONS falls through to
 * the default list, so a run on such a repository with no plan reads none of
 * its own files: that is how Go repositories read nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Repository } from "@workspace/db";
import { STACK_VALUES } from "../../../../shared/types/stack.js";
import { SUPPORTED_FIXTURES, M_FIXTURES } from "../stack/stackFixtures.js";
import type { GitProviderClient } from "./gitService.js";

// gitService imports @workspace/db, which throws at load without a
// DATABASE_URL. Nothing here queries, so no connection is opened.
process.env.DATABASE_URL ??= "postgres://unused@127.0.0.1:1/unused";
const { GitService, STACK_EXTENSIONS, stackExtensions } = await import("./gitService.js");
const { detectStack } = await import("../stack/detector.js");

test("every language in the shared list has its own file-type entry", () => {
  for (const language of STACK_VALUES.language) {
    if (language === "unknown") continue; // never detected; only a stored value the code does not know
    assert.ok(STACK_EXTENSIONS[language]?.length, `no file types for language "${language}"`);
  }
});

test("every language the detector returns for a fixture has its own file-type entry", async () => {
  for (const [name, fx] of Object.entries({ ...SUPPORTED_FIXTURES, ...M_FIXTURES })) {
    const files = fx.files;
    const profile = await detectStack(Object.keys(files), async (p) => files[p] ?? null);
    assert.ok(STACK_EXTENSIONS[profile.language]?.length, `${name}: no file types for language "${profile.language}"`);
  }
});

test("a Go repository with no plan reads its Go files", async () => {
  const files = SUPPORTED_FIXTURES.go.files;
  const stack = await detectStack(Object.keys(files));
  assert.equal(stack.language, "go");
  assert.ok(stackExtensions(stack).includes(".go"));

  const requested: string[] = [];
  const provider = {
    async fetchFilePaths() {
      return Object.keys(files);
    },
    async fetchFileContent(p: string) {
      requested.push(p);
      return files[p] ?? "";
    },
  } as unknown as GitProviderClient;
  const repo = { id: 1, defaultBranch: "main", stackProfile: stack } as unknown as Repository;
  const git = GitService.forClient(repo, provider);

  // Keywords that match no path: the small-repository rule still reads files.
  const context = await git.fetchFileContext("1", ["invoice"], stack);
  assert.ok(requested.includes("cmd/main.go"), `read ${JSON.stringify(requested)}`);
  assert.match(context, /=== cmd\/main\.go ===/);
});
