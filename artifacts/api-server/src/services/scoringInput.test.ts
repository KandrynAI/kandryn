/**
 * M-3e: the scorer must see the change. Run 57 changed one line at line 118
 * of a long routine and the scorer, sent the first 4,000 characters of the
 * file, said there was no visible change.
 */
process.env.DATABASE_URL ??= "postgres://unused@127.0.0.1:1/unused";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import type { StackProfile } from "../stack/detector.js";
import type { CodeSuggestion, SuggestionFile } from "../../../../shared/types/codeSuggestion.js";

const { renderForScoring, sameChange, SCORING_CHARS_PER_CANDIDATE, LEGACY_FILE_CHARS } = await import("./scoringInput.js");
const { renderChangeSet } = await import("./suggestionFilesUtil.js");
const { computeFileDiff } = await import("./diffService.js");
const { SynthesisEngine, buildScoreAnalysisPrompt, buildSynthesisPrompt, SAME_CHANGE_NOTE } = await import("./aiService.js");
const { describeFailure } = await import("./failureCopy.js");

const M: StackProfile = { language: "m", backend: "vista", frontend: "none", database: "unknown", testFramework: "none", packageManager: "none" } as StackProfile;
const TS: StackProfile = { language: "typescript", frontend: "react", backend: "nodejs", database: "postgresql", testFramework: "node:test", packageManager: "pnpm" };

const realCreate = Anthropic.Messages.prototype.create;
afterEach(() => {
  (Anthropic.Messages.prototype as { create: unknown }).create = realCreate;
});
const prompts: string[] = [];
function claudeReplies(text: string) {
  prompts.length = 0;
  (Anthropic.Messages.prototype as { create: unknown }).create = async (body: { messages: { content: string }[] }) => {
    prompts.push(body.messages[0].content);
    return { id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  };
}

/**
 * A made-up routine: line 1, line 2, then labels every 20 lines, each label
 * followed by commented and code lines. Written for this file.
 */
function routine(lines: number, change?: { at: number; to: string }): string {
  const out: string[] = ["ZZXSCR ;SAMPLE/AB - SCORER TEST ;01/02/2026", " ;;1.0;SAMPLE;;Jan 02, 2026"];
  for (let i = 3; i <= lines; i++) {
    if ((i - 3) % 20 === 0) out.push(`L${i} ; label at ${i}`);
    else out.push(` S X(${i})=${i} ; line ${i} of the sample routine`);
  }
  if (change) out[change.at - 1] = change.to;
  return out.join("\n") + "\n";
}

function editFile(before: string, after: string, path = "Packages/Sample/Routines/ZZXSCR.m"): SuggestionFile {
  const d = computeFileDiff(before, after);
  return {
    seq: 0, op: "edit", filePath: path, content: after, hunks: null, sourceBlobSha: null, diff: d.hunks, resolved: true,
    applyStatus: "applied", applyError: null, applyReason: null, applyDetail: null, deviationReason: null,
    linesAdded: d.linesAdded, linesRemoved: d.linesRemoved,
  };
}

function sug(agent: "claude" | "openai", files: SuggestionFile[], language = "mumps"): CodeSuggestion {
  return { agent, files, valid: true, stats: { filesChanged: files.length, added: 1, removed: 1 }, explanation: "Changes one line.", language, coherence: null } as unknown as CodeSuggestion;
}

const NEW_LINE = " S X(118)=\"HELD\" ; the one changed line";
const before = routine(400);
const after = routine(400, { at: 118, to: NEW_LINE });
const oldLine = before.split("\n")[117];

test("a one-line change deep in a long routine: the scorer input has the before line, the after line and the label block", () => {
  // The cause: the old renderer sent the first 4,000 characters, which end long before line 118.
  assert.ok(before.length > LEGACY_FILE_CHARS);
  assert.ok(!renderChangeSet([editFile(before, after)]).includes(NEW_LINE), "the old input never had the change");

  const r = renderForScoring([editFile(before, after)], { m: true });
  assert.equal(r.shown, true);
  assert.ok(r.text.includes(`before line 118: ${oldLine}`));
  assert.ok(r.text.includes(`after line 118: ${NEW_LINE}`));
  assert.ok(r.text.includes("Lines changed in this candidate: 2 (1 added, 1 removed)."));
  // The label block: from L103 (the label line) to line 122, the line before L123.
  assert.ok(r.text.includes("L103 ; label at 103"));
  for (let i = 104; i <= 122; i++) {
    if (i === 118) continue;
    assert.ok(r.text.includes(` S X(${i})=${i} ; line ${i} of`), `block line ${i}`);
  }
  assert.ok(r.text.includes("Label block L103") || r.text.includes("label block L103"));

  // And it reaches the prompt, as untrusted data.
  const p = buildScoreAnalysisPrompt(sug("claude", [editFile(before, after)]), sug("openai", [editFile(before, after)]), M, { title: "t", acceptanceCriteria: [] });
  assert.ok(p.includes(`after line 118: ${NEW_LINE}`));
  assert.ok(p.includes("<untrusted>\n") && p.includes("\n</untrusted>"));
  assert.ok(p.includes("number of changed lines is stated"));
});

test("a routine over the size limit: the unchanged lines are cut, the changed lines and their label block survive", () => {
  const big = routine(8_000);
  const bigAfter = routine(8_000, { at: 7_950, to: NEW_LINE });
  assert.ok(big.length > SCORING_CHARS_PER_CANDIDATE);
  const r = renderForScoring([editFile(big, bigAfter)], { m: true });
  assert.equal(r.shown, true);
  assert.ok(r.text.length <= SCORING_CHARS_PER_CANDIDATE);
  assert.ok(r.text.includes(`after line 7950: ${NEW_LINE}`));
  assert.ok(r.text.includes("before line 7950:"));
  assert.ok(r.text.includes("L7943 ; label at 7943"));
  assert.ok(!r.text.includes("label at 23\n"), "the far part of the routine is cut");

  // A small routine is shown whole as well.
  const small = renderForScoring([editFile(routine(60), routine(60, { at: 30, to: NEW_LINE }))], { m: true });
  assert.ok(small.text.includes("The whole routine after the change"));
});

test("a change that cannot be shown in full is not scored: no model call, no score, a reason from failureCopy", async () => {
  // One label block of 9,000 lines: the block cannot be cut, and it does not fit.
  const lines = ["ZZXBIG ;SAMPLE/AB - ONE BLOCK ;01/02/2026", " ;;1.0;SAMPLE;;Jan 02, 2026", "EN ;"];
  for (let i = 4; i <= 9_000; i++) lines.push(` S X(${i})=${i} ; one long block`);
  const b = lines.join("\n");
  const a = b.replace(" S X(5000)=5000 ;", " S X(5000)=0 ;");
  assert.equal(renderForScoring([editFile(b, a)], { m: true }).shown, false);
  // An edit with no stored diff cannot have its changed lines found.
  assert.equal(renderForScoring([{ ...editFile(before, after), diff: null }], { m: true }).shown, false);
  assert.equal(renderForScoring([{ ...editFile("x".repeat(5_000), "y".repeat(5_000), "src/a.ts"), diff: null }], { m: false }).shown, false);

  let calls = 0;
  (Anthropic.Messages.prototype as { create: unknown }).create = async () => {
    calls++;
    throw new Error("must not be called");
  };
  const out = await new SynthesisEngine({ anthropicApiKey: "sk-test" }).synthesize(
    [sug("claude", [editFile(b, a)]), sug("openai", [editFile(b, a.replace("=0 ;", "=1 ;"))])],
    M,
  );
  assert.equal(calls, 0);
  assert.equal(out.failure?.code, "rank_change_not_shown");
  assert.ok(out.suggestions.every((s) => s.score === undefined && s.scoreBreakdown === null));
  const copy = describeFailure("rank_change_not_shown");
  assert.ok(/not scored/.test(copy.sentence));
  assert.ok(!/compliant|correct|safe/i.test(`${copy.sentence} ${copy.action}`));
});

test("one candidate shown and one not: the shown one is scored, the other left unscored with the reason", async () => {
  const lines = ["ZZXBIG ;SAMPLE/AB - ONE BLOCK ;01/02/2026", " ;;1.0;SAMPLE;;Jan 02, 2026", "EN ;"];
  for (let i = 4; i <= 9_000; i++) lines.push(` S X(${i})=${i} ; one long block`);
  const b = lines.join("\n");
  claudeReplies(JSON.stringify([{ score: 7, recommendation: "Recommended" }]));
  const out = await new SynthesisEngine({ anthropicApiKey: "sk-test" }).synthesize(
    [sug("claude", [editFile(before, after)]), sug("openai", [editFile(b, b.replace("X(5000)=5000", "X(5000)=0"))])],
    M,
  );
  assert.equal(prompts.length, 1);
  assert.ok(!prompts[0].includes("one long block"), "the unshown change is not sent at all");
  assert.equal(out.suggestions.find((s) => s.agent === "claude")?.score, 7);
  assert.equal(out.suggestions.find((s) => s.agent === "openai")?.score, undefined);
  assert.equal(out.failure?.code, "rank_change_not_shown");
});

const breakdown = (score: number) => ({ score, weight: 0, verdict: "strong", reason: "r" });
const single = {
  suggestionA: {
    correctness: breakdown(90), conventions: breakdown(80), acCoverage: breakdown(90), readability: breakdown(80), minimalDiff: breakdown(100),
    overallNarrative: "Sets the status on line 118.",
  },
};

test("two identical candidates: one scoring call, the same score on both, and no confidence figure", async () => {
  const f = editFile(before, after);
  assert.equal(sameChange([f], [{ ...f }]), true);
  assert.equal(sameChange([f], [editFile(before, routine(400, { at: 119, to: NEW_LINE }))]), false);

  claudeReplies(JSON.stringify(single));
  const out = await new SynthesisEngine({ anthropicApiKey: "sk-test" }).synthesize([sug("claude", [f]), sug("openai", [{ ...f }])], M);
  assert.equal(prompts.length, 1, "one scoring call");
  assert.ok(prompts[0].includes("produced exactly the same change, so it is shown once"));
  assert.equal(prompts[0].split(`after line 118: ${NEW_LINE}`).length - 1, 1, "the change is shown once");
  assert.equal(out.failure, null);
  const [x, y] = out.suggestions;
  assert.ok(x.score != null);
  assert.equal(x.score, y.score);
  for (const s of out.suggestions) {
    assert.equal((s.scoreBreakdown as { sameChange?: boolean }).sameChange, true);
    assert.equal(s.scoreBreakdown?.confidenceReason, SAME_CHANGE_NOTE);
  }
  assert.equal(SAME_CHANGE_NOTE, "Both candidates made the same change.");
  assert.equal(out.suggestions.filter((s) => s.recommendation === "Recommended").length, 1);

  // Outside M the same rule holds.
  const ts = editFile("export const a = 1;\n", "export const a = 2;\n", "src/a.ts");
  claudeReplies(JSON.stringify(single));
  const o2 = await new SynthesisEngine({ anthropicApiKey: "sk-test" }).synthesize([sug("claude", [ts], "typescript"), sug("openai", [{ ...ts }], "typescript")], TS);
  assert.equal(prompts.length, 1);
  assert.equal(o2.suggestions[0].score, o2.suggestions[1].score);
});

test("another language, every file within the old cut: the scorer input is exactly what it was", () => {
  const f = editFile("export const a = 1;\n", "export const a = 2;\n", "src/a.ts");
  assert.equal(renderForScoring([f], { m: false }).text, renderChangeSet([f]));
  const p = buildSynthesisPrompt([sug("claude", [f], "typescript"), sug("openai", [f], "typescript")], TS);
  assert.ok(p.includes("```typescript\n" + renderChangeSet([f]) + "\n```"));
  assert.ok(!p.includes("<untrusted>"));
});

test("another language, a change past the old cut: it used to be lost, now its lines are shown", () => {
  const body = Array.from({ length: 400 }, (_, i) => `export const v${i} = ${i}; // line ${i + 1}`).join("\n") + "\n";
  const changed = body.replace("export const v350 = 350;", "export const v350 = -1;");
  const f = editFile(body, changed, "src/values.ts");
  assert.ok(!renderChangeSet([f]).includes("v350 = -1"), "the old cut lost it");
  const r = renderForScoring([f], { m: false });
  assert.equal(r.shown, true);
  assert.ok(r.text.includes("after line 351: export const v350 = -1;"));
  assert.ok(r.text.includes("before line 351: export const v350 = 350;"));
  assert.ok(r.text.includes("Lines changed in this file: 2 (1 added, 1 removed)."));
  assert.ok(r.text.includes("v345 = 345"), "context either side");
});
