/**
 * M-3c: fixes from the first real M run (run 54). Every model reply here is a
 * fake shaped like a real one; no model is called. Each of the three failures
 * is first shown on the reading as it was (the other-stack path, unchanged),
 * then on the M reading that now accepts it.
 *
 *   - planning: a correct "no routine change" answer (`files: []` with its
 *     reason) failed the plan schema on both attempts
 *   - first generator: the same answer failed the change schema
 *   - ranking: one candidate, answered with one object, or with prose after
 *     the JSON, failed as a format error
 *
 * Plus: the failure facts carry no reply or prompt text; the apply-time
 * refusals and their near misses; the decline runbook; the index sentences.
 */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import type { StackProfile } from "../../stack/detector.js";
import type { CodeSuggestion, SuggestionFile } from "../../../../../shared/types/codeSuggestion.js";

process.env.DATABASE_URL ??= "postgres://unused@127.0.0.1:1/unused";
const { AIOrchestrator, SynthesisEngine, parseGenerationReply } = await import("../aiService.js");
const { callPlanner, parsePlannerReply, M_PLANNER_MAX_TOKENS } = await import("../planningService.js");
const { prepareEvent } = await import("../runEventCore.js");
const { describeFailure, failureDetailLine, publicAgentFailures, storedFailures } = await import("../failureCopy.js");
const { failureDetailOf, sanitizeFailureDetail, parseKindOf } = await import("../failureDetail.js");
const { addsCodeAboveFirstEntry, duplicateLabelsAdded } = await import("./headerRules.js");
const { applyMRules } = await import("./postProcess.js");
const { declineRunbook } = await import("./decline.js");
const { mIndexRefusalFor } = await import("./indexReady.js");
const { M_DECLINE_SENTENCE, M_OUTPUT_RULES, M_PLANNER_RULES } = await import("./promptText.js");
const { computeFileDiff } = await import("../diffService.js");

const M: StackProfile = { language: "m", backend: "vista", frontend: "none", database: "unknown", testFramework: "none", packageManager: "none" } as StackProfile;
const TS: StackProfile = { language: "typescript", frontend: "react", backend: "nodejs", database: "postgresql", testFramework: "node:test", packageManager: "pnpm" };

// A reply as the M agents give it when the request is not a routine change.
// Written for this file; the routine and package names are made up.
const SECRET = "ZZQSECRETREPLY";
const DECLINE_REPLY = JSON.stringify({
  explanation: `The status list is a data export; no routine change is right. ${SECRET}`,
  files: [],
  needed: [{ kind: "data_export", text: "Add the new status to the export definition by hand." }],
  decline: true,
});

const realCreate = Anthropic.Messages.prototype.create;
const realOpenAI = OpenAI.Chat.Completions.prototype.create;
afterEach(() => {
  (Anthropic.Messages.prototype as { create: unknown }).create = realCreate;
  (OpenAI.Chat.Completions.prototype as { create: unknown }).create = realOpenAI;
});

const prompts: string[] = [];
function claudeReplies(text: string | ((n: number) => string), stop = "end_turn", usage = { input_tokens: 900, output_tokens: 120 }) {
  prompts.length = 0;
  let n = 0;
  (Anthropic.Messages.prototype as { create: unknown }).create = async (body: { messages: { content: string }[] }) => {
    prompts.push(body.messages[0].content);
    const t = typeof text === "function" ? text(n++) : text;
    return { id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: t }], stop_reason: stop, stop_sequence: null, usage };
  };
}
function openaiReplies(text: string) {
  (OpenAI.Chat.Completions.prototype as { create: unknown }).create = async () => ({
    id: "c",
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: text } }],
    usage: { prompt_tokens: 900, completion_tokens: 120 },
  });
}

const task = { id: "1", title: "Add a status to the exported order status list", description: "", acceptanceCriteria: ["The export lists HELD."] } as never;

// ---------------------------------------------------------------- planning

const plannerCtx = (stack: StackProfile) => ({
  workItem: { title: "Add a status to the exported order status list", acceptanceCriteria: ["The export lists HELD."] },
  stack,
  tree: ["Packages/Sample/Routines/ZZXORD.m"],
  candidates: [],
});

test("planning (1): the recorded no-change plan failed on the old reading, and is a decline on the M one", async () => {
  // The M planner was told to put its reason in notes when no routine should change.
  const reply = JSON.stringify({ files: [], notes: "This is a change to a data export, not to a routine." });
  assert.throws(() => parsePlannerReply(reply, false), "the other-stack reading is unchanged and still refuses it");

  claudeReplies(reply);
  const ts = await callPlanner(plannerCtx(TS), new Set(plannerCtx(TS).tree), "sk-test", "m");
  assert.equal(ts.status, "failed");
  assert.equal(ts.error, "The plan could not be parsed.");
  assert.equal(ts.detail?.parseKind, "wrong_shape");

  claudeReplies(reply);
  const m = await callPlanner(plannerCtx(M), new Set(plannerCtx(M).tree), "sk-test", "m");
  assert.equal(m.status, "declined");
  assert.equal(m.decline?.reason, "This is a change to a data export, not to a routine.");
  assert.equal(prompts.length, 1, "a decline is an answer: no second attempt");

  // The new shape, with the needed list.
  const d = parsePlannerReply(JSON.stringify({ files: [], decline: "Not a routine change.", needed: [{ kind: "option", text: "A menu option." }] }), true);
  assert.ok("decline" in d && d.decline.needed.length === 1 && d.decline.needed[0].kind === "option");
  // An empty plan with no reason at all is still a failure.
  assert.throws(() => parsePlannerReply(JSON.stringify({ files: [] }), true));
});

test("planning (2): a reply cut off at the output limit says so, with sizes and no text", async () => {
  claudeReplies(`{"files":[{"op":"edit","path":"Packages/Sample/Routines/ZZXORD.m","rationale":"${SECRET}`, "max_tokens", { input_tokens: 31000, output_tokens: 4096 });
  const r = await callPlanner(plannerCtx(M), new Set(plannerCtx(M).tree), "sk-test", "m");
  assert.equal(r.status, "failed");
  assert.equal(r.detail?.parseKind, "cut_off");
  assert.equal(r.detail?.stopReason, "max_tokens");
  assert.equal(r.detail?.outputTokens, 4096);
  assert.ok(!JSON.stringify(r.detail).includes(SECRET));
  assert.equal(M_PLANNER_MAX_TOKENS, 4096);
});

test("planning (3): an M plan with a line of prose after the JSON is read", async () => {
  claudeReplies(`${JSON.stringify({ files: [{ op: "edit", path: "Packages/Sample/Routines/ZZXORD.m", rationale: "adds the status" }] })}\n\nA person must still check the export.`);
  const r = await callPlanner(plannerCtx(M), new Set(plannerCtx(M).tree), "sk-test", "m");
  assert.equal(r.status, "ready");
  assert.equal(r.plan?.files.length, 1);
});

// ---------------------------------------------------------- first generator

test("first generator: the recorded no-change reply was 'could not be read'; on M it is a decline with its reason and list", async () => {
  assert.throws(() => parseGenerationReply(DECLINE_REPLY, false), "the other-stack reading is unchanged");

  // Other stacks: the same reply is still a format failure, now with safe facts.
  claudeReplies(DECLINE_REPLY);
  openaiReplies(DECLINE_REPLY);
  const events: unknown[] = [];
  const ts = await new AIOrchestrator({ anthropicApiKey: "sk-test", openaiApiKey: "sk-test" }).generateSuggestions(
    task, "", TS, undefined, undefined, null, null, (e) => events.push(prepareEvent(e)),
  );
  assert.equal(ts.suggestions.length, 0);
  assert.deepEqual(ts.failures.map((f) => f.code), ["format_error", "format_error"]);
  assert.equal(ts.failures[0].detail?.parseKind, "wrong_shape");
  const failed = events.filter((e) => (e as { type: string }).type === "stage.failed") as { data: Record<string, unknown>; summary: string }[];
  assert.equal(failed.length, 2);
  assert.equal(failed[0].data.parseKind, "wrong_shape");
  assert.equal(typeof failed[0].data.requestChars, "number");
  assert.match(failed[0].summary, /not in the expected shape/);
  assert.ok(!JSON.stringify(events).includes(SECRET), "no reply text in any event");
  // What is stored and what the page reads: codes, facts and a plain line, never text.
  const stored = storedFailures(ts.failures);
  assert.ok(!JSON.stringify(stored).includes(SECRET));
  const shown = publicAgentFailures(stored);
  assert.equal(shown?.[0].sentence, "The agent's reply could not be read.");
  assert.match(shown?.[0].reason ?? "", /^The reply was not in the expected shape \(request [\d,]+ characters, reply 120 tokens\)\.$/);

  // M: a decline, not a failure.
  claudeReplies(DECLINE_REPLY);
  openaiReplies(DECLINE_REPLY);
  const m = await new AIOrchestrator({ anthropicApiKey: "sk-test", openaiApiKey: "sk-test" }).generateSuggestions(task, "", M);
  assert.equal(m.failures.length, 0);
  assert.equal(m.suggestions.length, 2);
  for (const s of m.suggestions) {
    assert.equal(s.mDeclined, true);
    assert.equal(s.files.length, 0);
    assert.equal(s.valid, false, "never ranked, never committed");
    assert.match(s.explanation, /data export/);
    assert.deepEqual(s.mNeeded?.map((n) => n.kind), ["data_export"]);
  }
});

test("first generator: an M reply cut off at the output limit says so", async () => {
  claudeReplies(`{"explanation":"x","files":[{"op":"edit","filePath":"Packages/Sample/Routines/ZZXORD.m"`, "max_tokens");
  openaiReplies(DECLINE_REPLY);
  const m = await new AIOrchestrator({ anthropicApiKey: "sk-test", openaiApiKey: "sk-test" }).generateSuggestions(task, "", M);
  const f = m.failures.find((x) => x.agent === "claude");
  assert.equal(f?.code, "output_too_large");
  assert.equal(f?.detail?.parseKind, "cut_off");
  assert.match(failureDetailLine(f?.detail) ?? "", /cut off at the output limit/);
});

// ------------------------------------------------------------------ ranking

const M_BEFORE = "ZZXORD ;SAMPLE/AB - ORDERS ;01/02/2026\n ;;1.0;SAMPLE;;Jan 02, 2026\n Q\n";
const M_AFTER = "ZZXORD ;SAMPLE/AB - ORDERS ;01/02/2026\n ;;1.0;SAMPLE;;Jan 02, 2026\nEN ;\n Q\n";
function mSug(): CodeSuggestion {
  return {
    agent: "openai",
    // The stored diff is what the scorer is shown of an edit (M-3e).
    files: [{ seq: 0, op: "edit", filePath: "Packages/Sample/Routines/ZZXORD.m", content: M_AFTER, diff: computeFileDiff(M_BEFORE, M_AFTER).hunks, resolved: true, applyStatus: "applied", linesAdded: 1, linesRemoved: 0 }],
    valid: true,
    stats: { filesChanged: 1, added: 1, removed: 0 },
    explanation: "",
    language: "mumps",
    coherence: null,
  } as CodeSuggestion;
}

for (const [name, reply] of [
  ["one object for the one candidate", JSON.stringify({ score: 6, recommendation: "Recommended" })],
  ["prose after the JSON", `${JSON.stringify([{ score: 6, recommendation: "Recommended" }])}\n\nA person must still run the routine's tests.`],
  ["a wrapped list", JSON.stringify({ suggestions: [{ score: 6, recommendation: "Recommended" }] })],
] as const) {
  test(`ranking: one M candidate, ${name}: a format error before, scored now; other stacks unchanged`, async () => {
    claudeReplies(reply);
    const ts = await new SynthesisEngine({ anthropicApiKey: "sk-test" }).synthesize([{ ...mSug(), language: "typescript", files: [{ ...mSug().files[0], filePath: "src/a.ts" }] }], TS);
    assert.equal(ts.failure?.code, "format_error", "the other-stack reading still refuses it");

    claudeReplies(reply);
    const m = await new SynthesisEngine({ anthropicApiKey: "sk-test" }).synthesize([mSug()], M);
    assert.equal(m.failure, null);
    assert.equal(m.suggestions[0].score, 6);
  });
}

test("ranking: a reply the M reading cannot use still fails, with its facts and no text", async () => {
  const events: unknown[] = [];
  claudeReplies(`I would rate it well. ${SECRET}`);
  const m = await new SynthesisEngine({ anthropicApiKey: "sk-test" }).synthesize([mSug()], M, undefined, (e) => events.push(prepareEvent(e)));
  assert.equal(m.failure?.code, "format_error");
  assert.equal(m.suggestions[0].score, undefined);
  const failed = events.find((e) => (e as { type: string }).type === "stage.failed") as { data: Record<string, unknown> };
  assert.equal(failed.data.parseKind, "invalid_characters");
  assert.ok(!JSON.stringify(events).includes(SECRET));
});

// --------------------------------------------------------- failure facts

test("failure facts: codes and counts only; anything else is dropped", () => {
  assert.deepEqual(sanitizeFailureDetail({ statusClass: "4xx", errorType: "invalid_request_error", requestChars: 10, parseKind: "empty", text: "x", message: "y" }), {
    statusClass: "4xx",
    errorType: "invalid_request_error",
    requestChars: 10,
    parseKind: "empty",
  });
  assert.equal(sanitizeFailureDetail({ errorType: "has spaces in it" }), undefined);
  assert.equal(sanitizeFailureDetail({ requestChars: -1, replyChars: "12" }), undefined);
  // A provider error: its class and type, never its message.
  const err = Object.assign(new Error(`400 ${SECRET}`), { status: 400, error: { error: { type: "invalid_request_error", message: SECRET } } });
  const d = failureDetailOf(err);
  assert.deepEqual(d, { statusClass: "4xx", errorType: "invalid_request_error" });
  assert.equal(failureDetailLine(d), "The provider refused the request (invalid_request_error).");
  assert.equal(parseKindOf("", "end_turn", new SyntaxError("x")), "empty");
  assert.equal(parseKindOf("{", "max_tokens", new SyntaxError("x")), "cut_off");
});

// ------------------------------------------------- refusals at apply time

const L1 = "ZZXORD ;SAMPLE/AB - ORDERS ;01/02/2026";
const L2 = " ;;1.0;SAMPLE;;Jan 02, 2026";
const BEFORE = [L1, L2, " ;Orders, written for this test.", "EN ;", " S X=1", " Q", "LIST ;", " Q", ""].join("\n");

test("code above the first entry point is refused; a comment there, and a new label at the end, are not", () => {
  // Run 54's shape: lines added above EN, with a direct global SET.
  const above = BEFORE.replace("EN ;", ' S ^ZZXQ("STATUS","HELD")=1\n S ^ZZXQ(0)=1\nEN ;');
  assert.equal(addsCodeAboveFirstEntry(BEFORE, above), true);
  assert.equal(addsCodeAboveFirstEntry(BEFORE, BEFORE.replace(L2, `${L2}\n S X=0`)), true, "right under line 2 too");
  // Near misses.
  assert.equal(addsCodeAboveFirstEntry(BEFORE, BEFORE.replace(" ;Orders", " ;Adds HELD.\n ;Orders")), false, "a comment at the top");
  assert.equal(addsCodeAboveFirstEntry(BEFORE, `${BEFORE}NEW ;\n S X=2\n Q\n`), false, "a new label at the end");
  assert.equal(addsCodeAboveFirstEntry(BEFORE, BEFORE.replace(" S X=1", " S X=2")), false, "a change inside EN");
});

test("a label added that already exists is refused; a new name is not", () => {
  assert.deepEqual(duplicateLabelsAdded(BEFORE, `${BEFORE}LIST ;\n Q\n`), ["LIST"]);
  assert.deepEqual(duplicateLabelsAdded(BEFORE, `${BEFORE}LIST2 ;\n Q\n`), []);
});

function applied(op: SuggestionFile["op"], path: string, content: string): SuggestionFile {
  return { seq: 0, op, filePath: path, content, resolved: true, applyStatus: "applied", linesAdded: 1, linesRemoved: 0 } as SuggestionFile;
}
const ctx = (planned: string[] | null) => ({
  release: null,
  owned: null,
  lookup: async () => new Map(),
  packagePrefixes: async () => new Map(),
  routineOfPackage: async () => null,
  now: () => new Date("2026-12-19T00:00:00Z"),
  planned: planned ? new Set(planned) : null,
});
const PATH = "Packages/Sample/Routines/ZZXORD.m";
const OTHER = "Packages/Pharmacy/Routines/ZZXPHA.m";
const reader = async () => ({ content: BEFORE, sha: "s" });

test("apply: each refusal refuses that file with a plain reason; near misses apply", async () => {
  const cases: Array<[string, SuggestionFile, string[] | null, string | null]> = [
    ["code above the first entry point", applied("edit", PATH, BEFORE.replace("EN ;", " S ^ZZXQ(1)=1\nEN ;")), [PATH], "m_code_above_first_entry"],
    ["a duplicate label", applied("edit", PATH, `${BEFORE}LIST ;\n Q\n`), [PATH], "m_label_duplicate"],
    ["an edit to a routine not in the plan", applied("edit", OTHER, `${BEFORE}NEW ;\n Q\n`), [PATH], "m_routine_not_in_plan"],
    ["a new label at the end", applied("edit", PATH, `${BEFORE}NEW ;\n Q\n`), [PATH], null],
    ["a comment at the top", applied("edit", PATH, BEFORE.replace(" ;Orders", " ;Adds HELD.\n ;Orders")), [PATH], null],
    ["no plan given", applied("edit", OTHER, `${BEFORE}NEW ;\n Q\n`), null, null],
  ];
  for (const [name, file, planned, code] of cases) {
    const r = await applyMRules([file], reader, ctx(planned));
    const f = r.files[0];
    if (code) {
      assert.equal(f.applyStatus, "failed", name);
      assert.equal(f.applyDetail?.mRoutine, code, name);
      assert.equal(f.applyError, describeFailure(code as never).sentence, name);
      assert.equal(r.valid, false, name);
    } else {
      assert.equal(f.applyStatus, "applied", `${name}: ${f.applyError}`);
    }
  }
});

// --------------------------------------------------------- decline result

test("a declined run's runbook carries each reason and the needed list, and claims nothing", () => {
  const md = declineRunbook([
    { who: "Planner", reason: "This is a data export change.", needed: [{ kind: "data_export", text: "Add HELD to the export." }] },
    { who: "Fovea", reason: "No routine change is right.", needed: [{ kind: "data_export", text: "add held to the export." }] },
  ]);
  assert.match(md, /^# No code change proposed/);
  assert.match(md, /- Planner: This is a data export change\./);
  assert.match(md, /## Needed, not made by Kandryn/);
  assert.equal((md.match(/Add HELD to the export/gi) ?? []).length, 1, "the same item once");
  assert.doesNotMatch(md, /\b(compliant|correct|safe)\b/i);
  assert.equal(describeFailure("m_declined").sentence, "No code change proposed.");
});

test("the M prompts say, in one sentence, that declining is expected", () => {
  assert.ok(M_OUTPUT_RULES.includes(M_DECLINE_SENTENCE) || M_PLANNER_RULES.includes(M_DECLINE_SENTENCE));
  assert.equal(M_DECLINE_SENTENCE.split(/\.\s/).length, 1);
});

// ------------------------------------------------------------ index gate

test("an M run needs a built routine index: building, failed and partial each refuse with their own sentence", () => {
  const view = (state: string) => ({ applicable: true, state }) as never;
  assert.equal(mIndexRefusalFor(view("built")), null);
  assert.equal(mIndexRefusalFor({ applicable: false }), null, "no index applies: nothing to refuse");
  assert.equal(mIndexRefusalFor(view("building")), "m_index_building");
  assert.equal(mIndexRefusalFor({ applicable: true, state: "building", index: { failedFiles: 0 } } as never), null, "a rebuild over a complete index");
  assert.equal(mIndexRefusalFor({ applicable: true, state: "building", index: { failedFiles: 3 } } as never), "m_index_building");
  assert.equal(mIndexRefusalFor(view("not_built")), "m_index_building");
  assert.equal(mIndexRefusalFor(view("failed")), "m_index_failed");
  assert.equal(mIndexRefusalFor(view("partial")), "m_index_partial");
  assert.equal(describeFailure("m_index_building").sentence, "The routine index for this repository is still being built. Try again in a few minutes.");
  for (const c of ["m_index_building", "m_index_failed", "m_index_partial", "m_plan_failed", "m_not_scored", "m_declined"] as const) {
    assert.doesNotMatch(`${describeFailure(c).sentence} ${describeFailure(c).action}`, /\b(compliant|correct|safe)\b/i, c);
  }
});
