/**
 * M-3e: the server half of the run page tidy-ups. The page half is
 * `dev-copilot/src/lib/m3e.test.ts`.
 */
process.env.DATABASE_URL ??= "postgres://unused@127.0.0.1:1/unused";
import { test } from "node:test";
import assert from "node:assert/strict";

const { parseNeeded, NEEDED_TEXT_MAX, cutAtWord } = await import("./needed.js");
const { mChangeView } = await import("./personChecks.js");
const { mStandardsView } = await import("./standardsChecks.js");
const { mConfidenceReason, confidenceReason } = await import("../confidenceScore.js");
const { mStackLabel } = await import("../../../../../shared/types/stack.js");
const M_CLAIM_WORDS = /\b(compliant|compliance|correct|correctly|safe|safely|verified|validated|guaranteed)\b/i;

test("b. a needed item is kept whole up to the limit, and any cut falls between words", () => {
  const long = `${"held orders by division and by clinic ".repeat(20)}`.trim();
  const [item] = parseNeeded([{ kind: "data_export", text: long }]);
  assert.equal(item.text, long, "the 240-character cut is gone");
  const huge = "word ".repeat(1_000).trim();
  const [cut] = parseNeeded([{ kind: "option", text: huge }]);
  assert.ok(cut.text.length <= NEEDED_TEXT_MAX);
  assert.ok(cut.text.endsWith("word"));
  assert.equal(cutAtWord("alpha beta gamma", 12), "alpha beta");
});

test("c. a needed item is never repeated in the checks only a person can do", () => {
  const view = mChangeView({
    files: [{ op: "edit", filePath: "Packages/Sample/Routines/ZZXDEMO.m", applyStatus: "applied", applyDetail: null }],
    needed: [{ kind: "option", text: "a menu option for the report" }],
    release: null,
  });
  assert.equal(view.needed.length, 1);
  assert.ok(!view.checks.some((c) => c.includes("a menu option for the report")));
});

test("d. a candidate that changed no routine has its own state, which the page hides", () => {
  assert.equal(mStandardsView([]).state, "no_routine");
});

test("e. the M plan-review sentence: no raw scores, no long dash", () => {
  const signals = { weakestSignal: "gap", topScore: 12, secondScore: 11 } as never;
  assert.equal(mConfidenceReason(signals), "Several routines matched this story about equally well, so the plan needs your review.");
  for (const w of ["gap", "density", "mode", "historical", null]) {
    const s = mConfidenceReason(w ? ({ weakestSignal: w } as never) : null);
    assert.doesNotMatch(s, /\d|—|–/);
    assert.doesNotMatch(s, M_CLAIM_WORDS);
  }
  // Other stacks got the same plain shape in M-3f.
  assert.doesNotMatch(confidenceReason(signals), /\d|—|–/);
});

test("f. the stack line for an M repository is VistA · M, never unknown", () => {
  assert.equal(mStackLabel({ language: "m", backend: "vista", database: "unknown", frontend: "none" }), "VistA · M");
  assert.equal(mStackLabel({ language: "m", backend: "unknown" }), "M");
});
