import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPrompt, buildPlanPrompt } from "../stack/prompts.js";
import type { StackProfile } from "../stack/detector.js";

/**
 * The two edit rules 0058 added to the shared output rules, and the one
 * system text both generation agents read.
 */

const here = fileURLToPath(new URL(".", import.meta.url));
const STACK = { language: "typescript", frontend: "react", backend: "none", database: "none", testing: "none", packageManager: "pnpm" } as unknown as StackProfile;

const ORIGINAL_RULE = "Every `search` is matched against the original file as given, never against the result of an earlier hunk in the same reply.";
const CREATE_RULE = "Use `create` only for a path that is not in the repository. To change an existing file, use `edit`.";

test("both generation prompts carry the two edit rules", () => {
  const single = buildPrompt({ title: "t" }, "// code", STACK);
  const planned = buildPlanPrompt({ title: "t" }, { files: [{ op: "edit", path: "a.ts", rationale: "r" }] }, "--- edit a.ts ---", STACK);
  for (const p of [single, planned]) {
    assert.ok(p.includes(ORIGINAL_RULE));
    assert.ok(p.includes(CREATE_RULE));
  }
});

test("both agents' system text is the one OUTPUT_CONTRACT constant (M's own for an M repository)", () => {
  const src = readFileSync(join(here, "aiService.ts"), "utf8");
  // Both callers take the system text as one parameter defaulting to the
  // constant; the only other value is M's contract, for an M repository (M-3a).
  // M-3c: a third parameter says whether to read the reply the M way.
  assert.match(src, /private async callClaude\(prompt: string, system: string = OUTPUT_CONTRACT, m = false\)/);
  assert.match(src, /private async callOpenAI\(prompt: string, system: string = OUTPUT_CONTRACT, m = false\)/);
  assert.match(src, /const system = isM \? M_OUTPUT_CONTRACT : OUTPUT_CONTRACT;/);
  // The contract's wording appears once: in the constant, not in a copy.
  assert.equal(src.split('matching: { "explanation": string, "files": FileOp[] }').length - 1, 1);
});

test("both generation prompts carry the repository path block when given, and none when not", () => {
  const block = "## Files in this repository\nEdit only a path from this list.\n<untrusted>\na.ts\n</untrusted>";
  const plan = { files: [{ op: "edit" as const, path: "a.ts", rationale: "r" }] };
  const single = buildPrompt({ title: "t", fileList: block }, "// code", STACK);
  const planned = buildPlanPrompt({ title: "t", fileList: block }, plan, "--- edit a.ts ---", STACK);
  for (const p of [single, planned]) {
    assert.ok(p.includes(block));
    assert.ok(p.indexOf(block) < p.indexOf("## Output Format"), "before the output rules");
  }
  assert.ok(!buildPrompt({ title: "t" }, "// code", STACK).includes("Files in this repository"));
  assert.ok(!buildPlanPrompt({ title: "t", fileList: null }, plan, "x", STACK).includes("Files in this repository"));
});
