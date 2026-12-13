import { test } from "node:test";
import assert from "node:assert/strict";
import { detectStack, type StackProfile } from "./detector.js";
import { buildStackAwarePrompt, describeStack } from "../services/stackPromptBuilder.js";
import { DetectRepositoryStackResponse, ListRepositoriesResponseItem } from "@workspace/api-zod";

test("Go is detected from go.mod, and only from a file named exactly that", async () => {
  const go = await detectStack(["go.mod", "cmd/main.go"]);
  assert.deepEqual([go.backend, go.language, go.packageManager], ["go", "go", "go"]);
  const nested = await detectStack(["services/api/go.mod"]);
  assert.equal(nested.backend, "go");
  const notGo = await detectStack(["algo.mod", "package.json"]);
  assert.deepEqual([notGo.backend, notGo.language], ["nodejs", "javascript"]);
});

test("the values detection emits pass the API's response schema", async () => {
  const go = await detectStack(["go.mod"]);
  assert.equal(go.database, "unknown");
  assert.doesNotThrow(() => DetectRepositoryStackResponse.parse(go));
});

const BASE: StackProfile = {
  frontend: "react",
  backend: "nodejs",
  database: "postgresql",
  language: "typescript",
  testFramework: "jest",
  packageManager: "npm",
};
const WITH_VERSIONS: StackProfile = {
  ...BASE,
  versions: {
    runtimes: [{ name: "node", version: "20.11.1", exact: true, source: ".nvmrc" }],
    frameworks: [{ name: "react", version: "18.2.0", exact: true, source: "package-lock.json" }],
    snapshotId: 7,
    readAt: "2026-12-13T00:00:00.000Z",
  },
};

test("a profile from before SD-1b (no versions) and one with versions read the same to every existing reader", () => {
  assert.equal(describeStack(WITH_VERSIONS), describeStack(BASE));
  assert.equal(buildStackAwarePrompt(WITH_VERSIONS), buildStackAwarePrompt(BASE));
  // The repository response schema keeps the six fields and drops the new one,
  // so the API's shape is unchanged until a reader asks for versions.
  const row = {
    id: 1, name: "r", provider: "github", url: "https://github.com/o/r", defaultBranch: "main",
    needsReconfiguration: false, needsVerification: false, createdAt: new Date().toISOString(),
  };
  const parsed = ListRepositoriesResponseItem.parse({ ...row, stackProfile: WITH_VERSIONS });
  assert.deepEqual(parsed.stackProfile, BASE);
  assert.deepEqual(ListRepositoriesResponseItem.parse({ ...row, stackProfile: BASE }).stackProfile, BASE);
});
