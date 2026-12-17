/**
 * M-1: every list of stack values agrees. The shared list
 * (shared/types/stack.ts) is the one the detector emits from; the API spec,
 * the validators and client generated from it, and the repository form must
 * hold exactly the same values.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DetectRepositoryStackResponse } from "@workspace/api-zod";
import { STACK_FIELDS, STACK_VALUES, normalizeStackProfile, isMProfile, stackLabel, STACK_LABELS } from "../../../../shared/types/stack.js";
import { STACK_LIFECYCLE_PRODUCTS } from "./securityData/lifecycleProducts.js";
import { discoverFiles, stackLanguage } from "./baselineScanCore.js";
import { mGenerationState, M_GENERATION_READY } from "../../../../shared/types/edition.js";
import type { StackProfile } from "../stack/detector.js";

process.env.DATABASE_URL ??= "postgres://unused@127.0.0.1:1/unused";
const { stackExtensions } = await import("./gitService.js");
const { detectLanguage } = await import("./aiService.js");

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("the API spec's StackProfile enums are exactly the shared lists", () => {
  const spec = read("../../../../lib/api-spec/openapi.yaml");
  const block = spec.slice(spec.indexOf("    StackProfile:"), spec.indexOf("    Repository:"));
  for (const field of STACK_FIELDS) {
    const m = new RegExp(`\\n        ${field}:\\n          type: string\\n          enum: \\[([^\\]]*)\\]`).exec(block);
    assert.ok(m, `no enum for ${field}`);
    assert.deepEqual(m![1].split(",").map((v) => v.trim()), [...STACK_VALUES[field]], field);
  }
});

test("the generated validator accepts every shared value and nothing else", () => {
  const base = normalizeStackProfile({})!;
  for (const field of STACK_FIELDS) {
    for (const value of STACK_VALUES[field]) {
      assert.doesNotThrow(() => DetectRepositoryStackResponse.parse({ ...base, [field]: value }), `${field}=${value}`);
    }
    assert.throws(() => DetectRepositoryStackResponse.parse({ ...base, [field]: "not-a-value" }), field);
  }
});

test("the generated client's types list the same values", () => {
  const client = read("../../../../lib/api-client-react/src/generated/api.schemas.ts");
  for (const field of STACK_FIELDS) {
    for (const value of STACK_VALUES[field]) assert.ok(client.includes(`"${value}"`), `${field}=${value}`);
  }
});

test("the repository form takes its options and its validation from the shared list", () => {
  const form = read("../../../dev-copilot/src/pages/repositories.tsx");
  for (const field of STACK_FIELDS) {
    assert.match(form, new RegExp(`${field}: z\\.enum\\(STACK_VALUES\\.${field}\\)`), field);
    assert.match(form, new RegExp(`stackOptions\\("${field}"\\)`), field);
  }
  // No stack option is written out by hand any more.
  assert.doesNotMatch(form, /<SelectItem value="(nodejs|react|typescript|jest|npm|postgresql)">/);
});

test("every shared value has a label", () => {
  for (const field of STACK_FIELDS) {
    for (const v of STACK_VALUES[field]) {
      assert.ok(Object.hasOwn(STACK_LABELS, v), `${field}: ${v} has no label`);
      if (v !== "unknown") assert.notEqual(stackLabel(v), "Unknown", v);
    }
  }
});

// ---------------------------------------------------------------------------
// What depends on the language follows the detected one.
// ---------------------------------------------------------------------------

const M: StackProfile = { frontend: "none", backend: "vista", database: "unknown", language: "m", testFramework: "none", packageManager: "none" };
const NODE: StackProfile = { frontend: "react", backend: "nodejs", database: "unknown", language: "javascript", testFramework: "none", packageManager: "npm" };

test("context file selection: an M repository's context is its routines", () => {
  assert.deepEqual(stackExtensions(M), [".m"]);
  assert.deepEqual(stackExtensions({ ...M, backend: "m" }), [".m"]);
  assert.ok(!stackExtensions(NODE).includes(".m"));
});

test("scan file lists: routines only in an M repository; .m stays C-family elsewhere", () => {
  const tree = ["Packages/X/Routines/ZZA.m", "tools/x.py", "docs/a.md", "ios/A.m"];
  assert.deepEqual(discoverFiles(null, tree, null, "m").paths, ["Packages/X/Routines/ZZA.m", "ios/A.m"]);
  assert.deepEqual(discoverFiles(null, tree, null, "javascript").paths, ["Packages/X/Routines/ZZA.m", "ios/A.m", "tools/x.py"]);
  assert.deepEqual(discoverFiles(null, tree).paths, discoverFiles(null, tree, null, "javascript").paths);
  assert.equal(stackLanguage({ language: "m" }), "m");
  assert.equal(stackLanguage(null), null);
});

test("end of life: none is looked up for M", () => {
  assert.deepEqual(STACK_LIFECYCLE_PRODUCTS["backend:vista"], []);
  assert.deepEqual(STACK_LIFECYCLE_PRODUCTS["backend:m"], []);
});

test("the language label on a suggestion: mumps in an M repository, unchanged elsewhere", () => {
  assert.equal(detectLanguage("Packages/X/Routines/ZZA.m", M), "mumps");
  assert.equal(detectLanguage("ios/A.m", NODE), "m");
  assert.equal(detectLanguage("ios/A.m"), "m");
  assert.equal(detectLanguage("src/a.ts", M), "typescript");
});

test("isMProfile reads the language only", () => {
  assert.equal(isMProfile(M), true);
  assert.equal(isMProfile(NODE), false);
  assert.equal(isMProfile(null), false);
  assert.equal(isMProfile({ backend: "vista" }), false);
});

test("the M generation state: workspace first, then the switch", () => {
  assert.equal(M_GENERATION_READY, false);
  assert.equal(mGenerationState(false), "not_enabled");
  assert.equal(mGenerationState(true), "not_ready");
  assert.equal(mGenerationState(false, true), "not_enabled");
  assert.equal(mGenerationState(true, true), "ready");
});
