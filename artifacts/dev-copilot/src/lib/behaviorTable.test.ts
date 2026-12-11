import { test } from "node:test";
import assert from "node:assert/strict";
import * as copy from "./behaviorTable.ts";
import {
  EXPECTED_LABEL,
  FALLBACK_FAILURE,
  NOT_APPLICABLE,
  NOT_ESTABLISHED,
  PARTLY_ESTABLISHED,
  READING_NOTE,
  anyBehaviorPreparing,
  behaviorBlockState,
  criterionText,
  notReadLines,
  preparedAtLabel,
  rowView,
  uncoveredLine,
  valueView,
  type BehaviorStateInput,
} from "./behaviorTable.ts";

const FILES = [{ path: "src/claims/days.ts", op: "edit" as const, rule: "behavior.source" }];
const CRITERIA = [
  { n: 1, text: "Settlement is due within 4 business days." },
  { n: 2, text: "Delays are recorded on the claim." },
  { n: 3, text: "The adjuster is notified." },
];
const READY = {
  status: "ready",
  requestedAt: "2026-12-11T10:00:00.000Z",
  completedAt: "2026-12-11T10:00:30.000Z",
  criteria: CRITERIA,
  rows: [
    {
      scenario: "A claim filed on Monday 2 March with no delays",
      before: { value: "9 days", basis: "expected" },
      after: { value: "4 days", basis: "expected" },
      criterion: 1,
      files: ["src/claims/days.ts"],
    },
    {
      scenario: "A claim delayed by a missing document",
      before: { value: null, basis: "unknown", note: "The earlier version did not record delays." },
      after: { value: "2 days", basis: "expected" },
      criterion: 2,
      files: ["src/claims/days.ts"],
    },
  ],
  uncovered: [3],
  assumptions: ["Business days exclude weekends."],
  filesRead: ["src/claims/days.ts"],
  notRead: [{ path: "src/claims/notify.ts", reason: "limit" }],
};

function input(over: Partial<BehaviorStateInput> = {}): BehaviorStateInput {
  return { behaviorFiles: FILES, table: null, isOwner: true, noKeyMessage: null, requestPending: false, ...over };
}

test("no behavior files: no block", () => {
  assert.deepEqual(behaviorBlockState(input({ behaviorFiles: [] })), { kind: "hidden" });
  assert.deepEqual(behaviorBlockState(input({ behaviorFiles: null })), { kind: "hidden" });
});

test("did not apply: the fixed sentence and no button, even over a stored table", () => {
  const s = behaviorBlockState(input({ applied: false, table: READY }));
  assert.deepEqual(s, { kind: "not_applicable", ...NOT_APPLICABLE });
});

test("not requested: the owner may prepare; no-AC is said in one line but still allowed", () => {
  const s = behaviorBlockState(input());
  assert.equal(s.kind, "not_requested");
  if (s.kind !== "not_requested") return;
  assert.equal(s.canPrepare, true);
  assert.equal(s.noCriteria, false);
  const noAc = behaviorBlockState(input({ hasAcceptanceCriteria: false }));
  assert.ok(noAc.kind === "not_requested" && noAc.noCriteria && noAc.canPrepare);
  // Unknown is not "none": no line.
  const unknown = behaviorBlockState(input({ hasAcceptanceCriteria: null }));
  assert.ok(unknown.kind === "not_requested" && !unknown.noCriteria);
});

test("preparing: from the stored claim or from this page's own request", () => {
  assert.deepEqual(behaviorBlockState(input({ table: { status: "preparing" } })), { kind: "preparing" });
  assert.deepEqual(behaviorBlockState(input({ requestPending: true })), { kind: "preparing" });
});

test("ready: rows, criteria, uncovered, assumptions, not read, when", () => {
  const s = behaviorBlockState(input({ table: READY }));
  assert.equal(s.kind, "ready");
  if (s.kind !== "ready") return;
  assert.equal(s.rows.length, 2);
  assert.equal(s.rows[0].before.text, "9 days");
  assert.equal(s.rows[0].after.text, "4 days");
  assert.equal(s.rows[0].basisLabel, EXPECTED_LABEL);
  assert.equal(s.rows[0].criterionLabel, "AC 1");
  assert.equal(s.rows[0].criterionText, CRITERIA[0].text);
  assert.equal(s.uncoveredLine, "No scenario for AC 3");
  assert.deepEqual(s.assumptions, ["Business days exclude weekends."]);
  assert.deepEqual(s.notRead, ["src/claims/notify.ts: six files are read per table"]);
  assert.equal(s.noCriteria, false);
  assert.equal(s.completedAt, READY.completedAt);
});

test("ready with unknowns: Not established, never blank, with the note kept", () => {
  const s = behaviorBlockState(input({ table: READY }));
  assert.ok(s.kind === "ready");
  if (s.kind !== "ready") return;
  const r = s.rows[1];
  assert.deepEqual(r.before, { text: NOT_ESTABLISHED, unknown: true, note: "The earlier version did not record delays." });
  assert.equal(r.after.unknown, false);
  assert.equal(r.basisLabel, PARTLY_ESTABLISHED);
});

test("unknown rendering: anything but an expected value with text reads as Not established", () => {
  assert.equal(valueView({ value: "", basis: "expected" }).text, NOT_ESTABLISHED);
  assert.equal(valueView({ value: "   ", basis: "expected" }).unknown, true);
  assert.equal(valueView({ value: "5", basis: "unknown" }).text, NOT_ESTABLISHED);
  assert.equal(valueView(null).text, NOT_ESTABLISHED);
  // "observed" exists in the type and is never written; if it ever arrived it would not read as expected.
  assert.equal(valueView({ value: "5", basis: "observed" }).unknown, true);
  const both = rowView(
    { scenario: "x", before: { value: null, basis: "unknown" }, after: { value: null, basis: "unknown" }, criterion: null, files: [] },
    [],
  );
  assert.equal(both?.basisLabel, NOT_ESTABLISHED);
});

test("no-change marking: identical expected values only", () => {
  const same = rowView(
    { scenario: "A claim with no delay", before: { value: "4 days", basis: "expected" }, after: { value: "4 days ", basis: "expected" }, criterion: 1, files: [] },
    CRITERIA,
  );
  assert.equal(same?.noChange, true);
  const diff = rowView(
    { scenario: "s", before: { value: "9 days", basis: "expected" }, after: { value: "4 days", basis: "expected" }, criterion: 1, files: [] },
    CRITERIA,
  );
  assert.equal(diff?.noChange, false);
  // Two unknowns are not "no change".
  const unknowns = rowView(
    { scenario: "s", before: { value: null, basis: "unknown" }, after: { value: null, basis: "unknown" }, criterion: null, files: [] },
    CRITERIA,
  );
  assert.equal(unknowns?.noChange, false);
});

test("criterion lookup: a number not in the stored list shows no AC label", () => {
  assert.equal(criterionText(CRITERIA, 2), CRITERIA[1].text);
  assert.equal(criterionText(CRITERIA, 9), null);
  assert.equal(criterionText(CRITERIA, null), null);
  const r = rowView(
    { scenario: "s", before: { value: "a", basis: "expected" }, after: { value: "b", basis: "expected" }, criterion: 9, files: [] },
    CRITERIA,
  );
  assert.equal(r?.criterionLabel, null);
  assert.equal(r?.criterion, null);
});

test("uncovered line: listed in order, nothing when all covered", () => {
  assert.equal(uncoveredLine([3, 5]), "No scenario for AC 3, AC 5");
  assert.equal(uncoveredLine([]), null);
  assert.equal(uncoveredLine(null), null);
  assert.equal(uncoveredLine(["3"]), null);
});

test("not read lines: one per file with its reason; unknown reasons are dropped", () => {
  assert.deepEqual(
    notReadLines([
      { path: "a.ts", reason: "too_large" },
      { path: "b.ts", reason: "deleted" },
      { path: "c.ts", reason: "unreadable" },
      { path: "d.test.ts", reason: "excluded" },
      { path: "e.ts", reason: "nonsense" },
    ]),
    [
      "a.ts: too large to send",
      "b.ts: removed in this change",
      "c.ts: could not be read",
      "d.test.ts: tests, documents and lockfiles are not read",
    ],
  );
  assert.deepEqual(notReadLines(undefined), []);
});

test("ready with no AC: noCriteria and rows without labels", () => {
  const s = behaviorBlockState(
    input({
      table: {
        ...READY,
        criteria: [],
        uncovered: [],
        rows: READY.rows.map((r) => ({ ...r, criterion: null })),
      },
    }),
  );
  assert.ok(s.kind === "ready" && s.noCriteria && s.uncoveredLine === null && s.rows.every((r) => r.criterionLabel === null));
});

test("failed: amber copy from the server, Try again for the owner", () => {
  const s = behaviorBlockState(
    input({ table: { status: "failed", failure: { sentence: "No scenario could be stated.", action: "Try again." } } }),
  );
  assert.ok(s.kind === "failed" && s.sentence === "No scenario could be stated." && s.canPrepare);
  // A failed record with no copy falls back to the fixed sentence.
  const bare = behaviorBlockState(input({ table: { status: "failed" } }));
  assert.ok(bare.kind === "failed" && bare.sentence === FALLBACK_FAILURE.sentence);
  // A ready record whose rows all fail to render reads as failed, never as an empty table.
  const empty = behaviorBlockState(input({ table: { ...READY, rows: [] } }));
  assert.equal(empty.kind, "failed");
  // This page's own request failed with nothing stored.
  const req = behaviorBlockState(input({ requestFailed: true }));
  assert.ok(req.kind === "failed" && req.sentence === FALLBACK_FAILURE.sentence);
});

test("too large: its own state", () => {
  const s = behaviorBlockState(input({ table: { status: "too_large", failure: { sentence: "Too large.", action: "Try again." } } }));
  assert.equal(s.kind, "too_large");
});

test("no key: the existing message and no button", () => {
  const s = behaviorBlockState(input({ noKeyMessage: "Add an agent key in Settings." }));
  assert.ok(s.kind === "not_requested" && !s.canPrepare && s.noKeyMessage === "Add an agent key in Settings.");
});

test("not owner: the stored result is visible, no button, one line", () => {
  const s = behaviorBlockState(input({ isOwner: false, table: READY, noKeyMessage: "ignored" }));
  assert.ok(s.kind === "ready" && s.ownerOnly && !s.canPrepare && s.noKeyMessage === null);
  const none = behaviorBlockState(input({ isOwner: false }));
  assert.ok(none.kind === "not_requested" && none.ownerOnly && !none.canPrepare);
});

test("committed run: still available, and the wording never implies it was seen before commit", () => {
  // The state takes no commit input at all: a committed run behaves like any other.
  const s = behaviorBlockState(input({ table: READY }));
  assert.equal(s.kind, "ready");
  const label = preparedAtLabel(READY.completedAt, "en-GB");
  assert.ok(label?.startsWith("Prepared "));
  assert.equal(preparedAtLabel(null), null);
  assert.equal(preparedAtLabel("not a date"), null);
  for (const [name, v] of Object.entries(copy)) {
    const text = typeof v === "string" ? v : JSON.stringify(v ?? "");
    if (typeof v === "function") continue;
    assert.doesNotMatch(text, /commit|review(ed)? before|approved/i, `${name} implies a commit order`);
  }
});

test("copy: the reading note is the spec sentence; no vendor names, no em dash", () => {
  assert.equal(READING_NOTE, "Expected values are Kandryn's reading of the change against the acceptance criteria. Nothing has been run.");
  for (const [name, v] of Object.entries(copy)) {
    if (typeof v === "function") continue;
    const text = JSON.stringify(v ?? "");
    assert.doesNotMatch(text, /anthropic|openai|claude|gpt|sonnet|opus|gemini/i, `${name} names a vendor`);
    assert.doesNotMatch(text, /—/, `${name} has an em dash`);
  }
});

test("anyBehaviorPreparing: only while a table is preparing", () => {
  const prep = { preview: { kinds: [{ kind: "behavior", files: FILES, detail: { table: { status: "preparing" } } }] } };
  const done = { preview: { kinds: [{ kind: "behavior", files: FILES, detail: { table: READY } }] } };
  const ui = { preview: { kinds: [{ kind: "ui", files: [], detail: { mockup: { status: "drawing" } } }] } };
  assert.equal(anyBehaviorPreparing([done, prep]), true);
  assert.equal(anyBehaviorPreparing([done, ui]), false);
  assert.equal(anyBehaviorPreparing([{ preview: null }, {}]), false);
  assert.equal(anyBehaviorPreparing(null), false);
});
