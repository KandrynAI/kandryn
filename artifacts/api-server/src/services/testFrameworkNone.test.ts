/**
 * M-1: a test framework of "none" is no framework, everywhere. The test prompt
 * used to read "using none in javascript"; the stack block and the test route
 * must never name "none" (or "unknown") as a framework either.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildTestPrompt, TestGenSchema } from "./aiService.js";
import { buildStackAwarePrompt } from "./stackPromptBuilder.js";
import { testFrameworkName } from "../../../../shared/types/stack.js";
import type { StackProfile } from "../stack/detector.js";

const STACK = (testFramework: string): StackProfile => ({
  frontend: "react",
  backend: "nodejs",
  database: "postgresql",
  language: "javascript",
  testFramework,
  packageManager: "npm",
});
const INPUT = (framework: string) => ({
  title: "Add a total",
  acceptanceCriteria: ["Totals add up"],
  files: [{ filePath: "src/total.js", op: "edit" as const, code: "export const t = 1;\n" }],
  suggestionExplanation: "Adds a total.",
  framework,
});

test("testFrameworkName: none, unknown and empty are no framework", () => {
  for (const v of ["none", "None", " none ", "unknown", "", null, undefined, 7]) assert.equal(testFrameworkName(v), null, String(v));
  assert.equal(testFrameworkName("jest"), "jest");
  assert.equal(testFrameworkName("m-unit"), "m-unit");
});

test("the test prompt never says to write tests using none", () => {
  for (const fw of ["none", "unknown", ""]) {
    for (const stackFw of ["none", "unknown"]) {
      const prompt = buildTestPrompt(INPUT(fw), STACK(stackFw), false);
      assert.doesNotMatch(prompt, /using (none|unknown)\b/, `${fw}/${stackFw}`);
      assert.doesNotMatch(prompt, /"framework": "(none|unknown)"/);
      assert.match(prompt, /using the project's test framework/);
    }
  }
  // A real framework is still named.
  assert.match(buildTestPrompt(INPUT(""), STACK("jest"), false), /using jest in javascript/);
  assert.match(buildTestPrompt(INPUT("vitest"), STACK("jest"), false), /using vitest in javascript/);
});

test("the stack block names no framework for none or unknown", () => {
  for (const fw of ["none", "unknown"]) assert.doesNotMatch(buildStackAwarePrompt(STACK(fw)), /Tests \((none|unknown)\)/);
  assert.match(buildStackAwarePrompt(STACK("jest")), /Tests \(jest\)/);
});

test("a generated script whose framework is none is stored with no framework", () => {
  const parsed = TestGenSchema.parse({
    testCases: [{ id: "tc-001", title: "t" }],
    testScript: { filePath: "a.test.js", code: "x", framework: "none" },
  });
  assert.equal(parsed.testScript.framework, "");
});

test("the test route passes no framework name for none", () => {
  const src = readFileSync(new URL("../routes/tests.ts", import.meta.url), "utf8");
  assert.match(src, /framework: testFrameworkName\(stack\?\.testFramework\) \?\? ""/);
  assert.doesNotMatch(src, /framework: stack\?\.testFramework/);
});
