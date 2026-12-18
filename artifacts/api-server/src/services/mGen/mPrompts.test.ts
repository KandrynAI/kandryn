/**
 * M-3a: every prompt that describes the stack to a model speaks M for an M
 * repository. Each holds no wording from another stack, the generation
 * prompts hold the M rule block and the worked example, and the untrusted
 * wrapping is the same as for every other stack. No model is called.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
// The builders reach the database module, which refuses to load without a
// DATABASE_URL; none is used. Set before the imports, so they are dynamic.
process.env.DATABASE_URL ??= "postgres://unused@127.0.0.1:1/unused";
const { buildPrompt, buildPlanPrompt } = await import("../../stack/prompts.js");
const { buildPlannerPrompt } = await import("../planningService.js");
const { buildPathRepairInstruction, buildRepairInstruction, buildScoreAnalysisPrompt, buildSynthesisPrompt } = await import(
  "../aiService.js"
);
const { buildVeriaPrompt } = await import("../veriaService.js");
const { M_NARRATIA_PROMPT } = await import("../narratiaService.js");
const { M_OUTPUT_CONTRACT, M_RULE_BLOCK, describeMStack } = await import("./promptText.js");
import type { StackProfile } from "../../stack/detector.js";
import type { CodeSuggestion, SuggestionFile } from "../../../../../shared/types/codeSuggestion.js";

const M: StackProfile = { frontend: "none", backend: "vista", database: "unknown", language: "m", testFramework: "m-unit", packageManager: "none" } as StackProfile;

const task = {
  title: "Skip empty entries when counting a list",
  description: "The count includes entries whose value is empty.",
  acceptanceCriteria: "- Empty entries are not counted",
  contextPack: "## Background\n<untrusted>Epic: Clinic list fixes</untrusted>",
  styleGuide: null,
  fileList: null,
};
const plan = { files: [{ op: "edit" as const, path: "Routines/ZZXDEMO.m", rationale: "the loop", symbols: ["COUNT"] }], notes: "" };
const routine = "ZZXDEMO ;SAMPLE/AB - COUNT ;01/02/2026\n ;;1.0;SAMPLE;**4**;Jan 02, 2026;Build 3\nCOUNT(L) ;\n Q 0\n";

function sug(agent: "claude" | "openai"): CodeSuggestion {
  const f = {
    seq: 0, op: "edit", filePath: "Routines/ZZXDEMO.m", content: routine, hunks: null, sourceBlobSha: null, diff: null, resolved: true,
    applyStatus: "applied", applyError: null, applyReason: null, applyDetail: null, deviationReason: null, linesAdded: 1, linesRemoved: 0,
  } as unknown as SuggestionFile;
  return { agent, files: [f], valid: true, stats: { files: 1, linesAdded: 1, linesRemoved: 0 }, explanation: "x", language: "mumps", model: null } as unknown as CodeSuggestion;
}

/** Wording that belongs to another stack. Checked as whole words, case-insensitive. */
const OTHER_STACK =
  /\b(javascript|typescript|react|angular|vue|npm|pnpm|yarn|node\.?js|c#|\.net|java|python|kotlin|golang|classes|class|interfaces?|methods?|dto|controllers?|components?|imports?|exports?|object-oriented|framework conventions|tsx?|jsx|camelcase)\b/i;

function prompts(): Record<string, string> {
  const a = sug("claude");
  const b = sug("openai");
  return {
    generation: buildPrompt(task, routine, M),
    plan_generation: buildPlanPrompt(task, plan, `--- edit Routines/ZZXDEMO.m ---\n${routine}`, M, undefined, "<untrusted>\n--- called: EN^ZZXOTHER ---\nEN Q\n</untrusted>"),
    planner: buildPlannerPrompt(
      {
        workItem: { title: task.title, description: task.description, acceptanceCriteria: ["Empty entries are not counted"] },
        stack: M,
        tree: ["Routines/ZZXDEMO.m"],
        candidates: [{ path: "Routines/ZZXDEMO.m", symbols: ["COUNT"], source: "code_index", score: 3 } as never],
        contextPack: task.contextPack,
        routineCatalog: "## Routine catalog\n<untrusted>ZZXDEMO</untrusted>",
      },
      null,
    ),
    ranking_pair: buildScoreAnalysisPrompt(a, b, M, { title: task.title, acceptanceCriteria: ["Empty entries are not counted"] }),
    ranking_list: buildSynthesisPrompt([a, b], M),
    review: buildVeriaPrompt({
      itemTitle: task.title, itemType: "story", acceptanceCriteria: ["Empty entries are not counted"], suggestionAgent: "claude",
      files: [{ filePath: "Routines/ZZXDEMO.m", op: "edit", code: routine }], mRepository: true,
    }),
    runbook: M_NARRATIA_PROMPT({
      itemKey: "ZZ-1", itemTitle: task.title, itemType: "story", acceptanceCriteria: ["Empty entries are not counted"],
      files: [{ filePath: "Routines/ZZXDEMO.m", op: "edit", code: routine }], stackDesc: describeMStack(M), branchName: "task/1", target: "markdown",
      m: { manualSteps: [], personChecks: [] },
    }),
    contract: M_OUTPUT_CONTRACT,
  };
}

test("no M prompt carries wording from another stack", () => {
  for (const [name, text] of Object.entries(prompts())) {
    const hit = OTHER_STACK.exec(text);
    assert.equal(hit, null, `${name} says "${hit?.[0]}" near: ${hit ? text.slice(Math.max(0, hit.index - 60), hit.index + 40) : ""}`);
  }
});

test("both generation prompts hold the M rule block and the worked example", () => {
  const p = prompts();
  for (const name of ["generation", "plan_generation"]) {
    assert.ok(p[name].includes(M_RULE_BLOCK), `${name} has the rule block`);
    assert.match(p[name], /Worked example/, `${name} has the example`);
    assert.match(p[name], /ZZXDEMO \(made up for this example\)|Routines\/ZZXDEMO\.m` \(made up for this example\)/);
  }
});

test("the rule block is about 250 tokens", () => {
  const tokens = Math.ceil(M_RULE_BLOCK.length / 4);
  assert.ok(tokens >= 180 && tokens <= 300, `rule block is ${tokens} tokens`);
});

test("the planner asks for a routine first, then its callers", () => {
  const p = prompts().planner;
  assert.match(p, /Start with the routine that holds the behaviour/);
  assert.match(p, /Then add the routines that call the labels you change/);
  assert.ok(p.indexOf("Start with the routine") < p.indexOf("Then add the routines that call"));
});

test("untrusted text stays wrapped: the related routines and the background", () => {
  const p = prompts().plan_generation;
  assert.match(p, /<untrusted>\n--- called: EN\^ZZXOTHER ---/);
  assert.match(p, /<untrusted>Epic: Clinic list fixes<\/untrusted>/);
});

test("every M prompt that a model writes prose from tells it not to call the change compliant, correct or safe", () => {
  const p = prompts();
  for (const name of ["generation", "plan_generation", "ranking_pair", "ranking_list", "review", "runbook"]) {
    assert.match(p[name], /compliant, correct or safe/, name);
  }
});

const REPAIR_LINE =
  "Keep every line's start and dot depth exactly as in the file, and change nothing outside the lines the task needs.";

test("both repair prompts carry the M rule block and the line-start rule in an M repository, and only there", () => {
  const edit = { path: "Routines/ZZXDEMO.m", content: routine, search: " Q 1", replace: " Q 0", reason: "no_match" as const, otherHunkCount: 0 };
  const path = { path: "ZZXDEMO.m", hunks: [{ search: " Q 1", replace: " Q 0" }], shown: [{ path: "Routines/ZZXDEMO.m", content: routine }], skipped: [] };
  const mEdit = buildRepairInstruction(edit, task.title, null, true);
  const mPath = buildPathRepairInstruction(path, task.title, true);
  for (const [name, text] of [["edit", mEdit], ["path", mPath]] as const) {
    assert.ok(text.startsWith(`${M_RULE_BLOCK}\n\n${REPAIR_LINE}\n\n`), `${name} opens with the block and the line`);
    assert.ok(text.includes("<untrusted>\nZZXDEMO ;SAMPLE"), `${name} still wraps the file`);
    const hit = text.match(OTHER_STACK);
    assert.equal(hit, null, `${name}: ${hit?.[0]}`);
  }
  // Without the flag nothing is added: the pinned non-M hashes cover the rest.
  assert.ok(!buildRepairInstruction(edit, task.title, null).includes(M_RULE_BLOCK));
  assert.ok(!buildPathRepairInstruction(path, task.title).includes(REPAIR_LINE));
  assert.equal(mEdit, `${M_RULE_BLOCK}\n\n${REPAIR_LINE}\n\n${buildRepairInstruction(edit, task.title, null)}`);
  assert.equal(mPath, `${M_RULE_BLOCK}\n\n${REPAIR_LINE}\n\n${buildPathRepairInstruction(path, task.title)}`);
});
