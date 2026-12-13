import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { PER_FILE_PROMPT, baselineFilePrompt, type PreparedAegisFile } from "./aegisService.js";
import { prepareScanFile } from "./aegisRegions.js";
import { computeFileDiff } from "./diffService.js";
import {
  SECURITY_RULES,
  SECURITY_RULES_HEADING,
  buildSecurityRulesBlock,
  scannerChecklist,
} from "./securityRules.js";
import { buildPrompt, buildPlanPrompt } from "../stack/prompts.js";
import type { StackProfile } from "../stack/detector.js";
import type { OwaspCategory } from "../../../../shared/types/aegisResult.js";
import { buildPathRepairInstruction, buildRepairInstruction } from "./aiService.js";

/**
 * SEC-2: the generating agents are shown the list the scanner checks against,
 * and the scanner's text does not move by one character.
 */

const here = fileURLToPath(new URL(".", import.meta.url));
const SRC = join(here, "..");
const fixture = (name: string) => readFileSync(join(here, "__fixtures__", name), "utf8");

// The exact input the fixtures were rendered from, before SEC-2.
const FILE = { filePath: "src/routes/payments.ts", code: "export const x = 1;\n", language: "typescript" };
const ITEM = { itemTitle: "Add refund endpoint", stackDesc: "TypeScript · Express" };

// SEC-1 changed the runtime prompt on purpose (the change, numbered, instead
// of the file's first 8,000 characters; no INFO; an observations list), so it
// is re-pinned here from this input. The checklist inside it is held to the
// baseline fixture's, which did not move.
const BEFORE = "export const x = 0;\nexport const y = 2;\n";
const PREPARED: PreparedAegisFile = {
  ...FILE,
  op: "edit",
  prepared: prepareScanFile({
    filePath: FILE.filePath,
    op: "edit",
    content: "export const x = 1;\nexport const y = 2;\n",
    diff: computeFileDiff(BEFORE, "export const x = 1;\nexport const y = 2;\n").hunks,
  }),
};

test("the scanner prompt is byte-for-byte the pinned SEC-1 prompt", () => {
  assert.equal(PER_FILE_PROMPT(ITEM, PREPARED), fixture("aegisScannerPrompt.txt"));
});

test("the runtime scanner's checklist is the baseline's, character for character", () => {
  const block = (p: string) => p.slice(p.indexOf("Check for:"), p.indexOf("Be specific"));
  assert.equal(block(PER_FILE_PROMPT(ITEM, PREPARED)), block(fixture("aegisBaselinePrompt.txt")));
});

test("the baseline scanner prompt is byte-for-byte what it was before SEC-2", () => {
  assert.equal(baselineFilePrompt(FILE, ITEM.stackDesc), fixture("aegisBaselinePrompt.txt"));
});

test("the scanner checklist is rendered from the shared list, not a copy", () => {
  assert.ok(PER_FILE_PROMPT(ITEM, PREPARED).includes(`Check for:\n${scannerChecklist()}\n\nBe specific`));
  const src = readFileSync(join(here, "aegisService.ts"), "utf8");
  for (const r of SECURITY_RULES) assert.ok(!src.includes(r.scanner), `aegisService.ts still holds "${r.scanner}"`);
});

// Exhaustive by type: adding or removing an OwaspCategory breaks the typecheck
// of this file until the list below, and the rules, are brought back in step.
const CATEGORIES: Record<Exclude<OwaspCategory, "Other">, true> = {
  "A01:Broken Access Control": true,
  "A02:Cryptographic Failures": true,
  "A03:Injection": true,
  "A04:Insecure Design": true,
  "A05:Security Misconfiguration": true,
  "A06:Vulnerable Components": true,
  "A07:Authentication Failures": true,
  "A08:Data Integrity Failures": true,
  "A09:Logging Failures": true,
  "A10:SSRF": true,
};

test("the rules and the OWASP category type agree, without leaning on the umbrella rule", () => {
  const all = Object.keys(CATEGORIES).sort();
  const specific = [...new Set(SECURITY_RULES.filter((r) => !r.umbrella).flatMap((r) => r.owasp))].sort();
  const named = [...new Set(SECURITY_RULES.flatMap((r) => r.owasp))].sort();
  assert.deepEqual(specific, all, "a category is covered by no specific rule, or a rule names an unknown one");
  assert.deepEqual(named, all);
  assert.equal(SECURITY_RULES.filter((r) => r.umbrella).length, 1);
  assert.deepEqual([...SECURITY_RULES.find((r) => r.umbrella)!.owasp].sort(), all);
});

test("every scanner line has exactly one generator line, and the block carries all of them in order", () => {
  const block = buildSecurityRulesBlock();
  const lines = block.split("\n");
  assert.equal(lines[0], SECURITY_RULES_HEADING);
  assert.equal(
    lines[1],
    "Write code that does not violate these rules; they are the rules this change will be checked against.",
  );
  const ruleLines = lines.slice(2, 2 + SECURITY_RULES.length);
  assert.deepEqual(ruleLines, SECURITY_RULES.map((r) => `- ${r.generator}`));
  assert.deepEqual(lines.slice(2 + SECURITY_RULES.length), [
    "- Do not weaken an existing check, validation, escaping or authorization step in the file you are editing unless the work item asks for exactly that.",
    "- Never put a secret, key, token or password in code.",
  ]);
  for (const r of SECURITY_RULES) {
    assert.ok(r.scanner.trim() && r.generator.trim());
    assert.ok(!r.generator.includes("\n"));
  }
  assert.equal(new Set(SECURITY_RULES.map((r) => r.generator)).size, SECURITY_RULES.length);
});

test("the block stays under about 220 tokens", () => {
  // The same estimate the context pack uses: ceil(chars / 4).
  assert.ok(Math.ceil(buildSecurityRulesBlock().length / 4) <= 220);
});

test("the block names no model vendor", () => {
  assert.doesNotMatch(buildSecurityRulesBlock(), /anthropic|openai|claude|gpt|gemini|copilot/i);
});

const STACK = { language: "typescript", frontend: "react", backend: "none", database: "none", testing: "none", packageManager: "pnpm" } as unknown as StackProfile;

test("both generation prompts carry the identical block after the stack section and before the task", () => {
  const block = buildSecurityRulesBlock();
  const task = { title: "t", contextPack: "<context>parent</context>", styleGuide: "<ui_style_guide>x</ui_style_guide>" };
  const single = buildPrompt(task, "// code", STACK);
  const planned = buildPlanPrompt(task, { files: [{ op: "edit", path: "a.ts", rationale: "r" }] }, "--- edit a.ts ---", STACK);
  for (const p of [single, planned]) {
    assert.equal(p.split(SECURITY_RULES_HEADING).length - 1, 1);
    const at = p.indexOf(block);
    assert.ok(at > 0, "block missing or altered");
    // After the stack section's closing guardrail…
    assert.ok(p.indexOf("Match existing naming conventions") < at);
    // …and before the task, including the context pack and style guide.
    assert.ok(at < p.indexOf("<context>parent</context>"));
    assert.ok(at < p.indexOf("<ui_style_guide>"));
    assert.ok(at < p.indexOf("## Task"));
  }
});

test("the generation prompt is built once and sent to both agents", () => {
  const src = readFileSync(join(here, "aiService.ts"), "utf8");
  assert.equal(src.split("buildPlanPrompt(taskFields").length - 1, 1);
  assert.equal(src.split("buildPrompt(taskFields").length - 1, 1);
});

/** Every non-test .ts file under src/. */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

test("only the two generation prompts carry the block: never planning, ranking, review or tests", () => {
  const files = sourceFiles(SRC);
  const rel = (p: string) => relative(SRC, p).split("\\").join("/");
  // The block's builder is called from stack/prompts.ts and nowhere else.
  const callers = files.filter((f) => readFileSync(f, "utf8").includes("buildSecurityRulesBlock")).map(rel).sort();
  assert.deepEqual(callers, ["services/securityRules.ts", "stack/prompts.ts"]);
  // stack/prompts.ts is imported by the generation call alone.
  const importers = files.filter((f) => /from "(\.\.\/)+stack\/prompts\.js"/.test(readFileSync(f, "utf8"))).map(rel);
  assert.deepEqual(importers, ["services/aiService.ts"]);
  // The heading text appears only where it is defined.
  const heading = files.filter((f) => readFileSync(f, "utf8").includes("Security rules")).map(rel);
  assert.deepEqual(heading, ["services/securityRules.ts"]);
  // The exported repair instructions do not carry it either.
  const repair = buildRepairInstruction(
    { path: "a.ts", content: "x", search: "x", replace: "y", reason: "no_match", otherHunkCount: 0 },
    "t",
  );
  const pathRepair = buildPathRepairInstruction({ path: "a.ts", hunks: [], shown: [], skipped: [] }, "t");
  for (const p of [repair, pathRepair]) assert.ok(!p.includes(SECURITY_RULES_HEADING));
});
