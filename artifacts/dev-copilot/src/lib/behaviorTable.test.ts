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
  CONCERNS_TITLE,
  CONCERNS_TITLE_COMMITTED,
  CONCERNS_LIKELY_SENTENCE,
  COLUMN_HEADERS,
  OTHER_BEHAVIOR_GROUP,
  anyBehaviorPreparing,
  behaviorBlockState,
  concernViews,
  concernsLead,
  concernsTitle,
  coverage,
  hasLikelyConcern,
  criterionText,
  groupRows,
  notReadLines,
  preparedAtLabel,
  rowView,
  valueView,
  type BehaviorStateInput,
  NEW_IN_CHANGE_LABEL,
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
  assert.deepEqual(s.coverage.map((c) => c.label), ["AC 1 shown", "AC 2 partly shown", "AC 3 no scenario"]);
  assert.deepEqual(s.concerns, []);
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
  assert.ok(s.kind === "ready" && s.noCriteria && s.coverage.length === 0 && s.rows.every((r) => r.criterionLabel === null));
  if (s.kind === "ready") assert.deepEqual(s.groups.map((g) => g.heading), [OTHER_BEHAVIOR_GROUP]);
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
    // The one allowed: the concerns title the spec fixes. It asks for a check; it does not say one happened.
    if (v === CONCERNS_TITLE) continue;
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

// --- tuning from run 50 ------------------------------------------------------

const rv = (criterion: number | null, before: string | null, after: string | null) =>
  rowView(
    {
      scenario: `row ${criterion}`,
      before: before === null ? { value: null, basis: "unknown", note: "not read" } : { value: before, basis: "expected" },
      after: after === null ? { value: null, basis: "unknown", note: "depends on files not provided" } : { value: after, basis: "expected" },
      criterion,
      files: ["a.ts"],
    },
    CRITERIA,
  )!;

test("coverage: shown, partly shown, no scenario", () => {
  const items = coverage(CRITERIA, [rv(1, "9 days", "4 days"), rv(2, null, "2 days")]);
  assert.deepEqual(items.map((i) => [i.label, i.caution]), [
    ["AC 1 shown", false],
    ["AC 2 partly shown", true],
    ["AC 3 no scenario", true],
  ]);
});

test("coverage: a criterion whose only row has an unknown after value is partly shown, never shown", () => {
  assert.equal(coverage(CRITERIA, [rv(1, "Not linked", null)])[0].state, "partly");
  // One established row among unknown ones is enough.
  assert.equal(coverage(CRITERIA, [rv(1, null, null), rv(1, "a", "b")])[0].state, "shown");
  // No criteria, no line.
  assert.deepEqual(coverage([], [rv(null, "a", "b")]), []);
});

test("coverage: never says satisfied, met or passed", () => {
  const words = coverage(CRITERIA, [rv(1, "a", "b"), rv(2, null, "c")]).map((c) => c.label).join(" ");
  assert.doesNotMatch(words, /satisf|\bmet\b|pass/i);
});

test("grouping: in criterion order, criterion text once as the heading, other behavior last", () => {
  const groups = groupRows([rv(null, "a", "b"), rv(2, "c", "d"), rv(1, "e", "f"), rv(2, "g", "h")], CRITERIA);
  assert.deepEqual(groups.map((g) => [g.criterion, g.heading, g.rows.length]), [
    [1, `AC 1: ${CRITERIA[0].text}`, 1],
    [2, `AC 2: ${CRITERIA[1].text}`, 2],
    [null, OTHER_BEHAVIOR_GROUP, 1],
  ]);
  // A criterion with no rows has no group; its state is on the coverage line instead.
  assert.ok(!groups.some((g) => g.criterion === 3));
  assert.deepEqual(groupRows([], CRITERIA), []);
  assert.ok(!COLUMN_HEADERS.includes("Criterion" as never));
});

test("concerns: likely first, words not colour, malformed entries skipped", () => {
  const out = concernViews([
    { text: "A link points to a page not in this change.", files: ["src/Header.tsx"], severity: "check" },
    { text: "The change may not build.", files: ["src/Header.tsx"], severity: "likely" },
    { text: "  ", files: ["x"], severity: "likely" },
    null,
    { text: "No severity given.", files: "not a list" },
  ]);
  assert.deepEqual(out.map((c) => [c.severityLabel, c.text, c.files]), [
    ["Likely", "The change may not build.", ["src/Header.tsx"]],
    ["Check", "A link points to a page not in this change.", ["src/Header.tsx"]],
    ["Check", "No severity given.", []],
  ]);
  assert.deepEqual(concernViews(undefined), []);
});

test("ready with concerns: they are on the state, likely first", () => {
  const s = behaviorBlockState(
    input({
      table: {
        ...READY,
        concerns: [
          { text: "Worth a look.", files: ["src/claims/days.ts"], severity: "check" },
          { text: "May not build.", files: ["src/claims/days.ts"], severity: "likely" },
        ],
      },
    }),
  );
  assert.ok(s.kind === "ready");
  if (s.kind === "ready") assert.deepEqual(s.concerns.map((c) => c.text), ["May not build.", "Worth a look."]);
});

test("old shape: a table stored before concerns (with uncovered, no concerns) still renders", () => {
  // Exactly the stored shape f930f9d wrote.
  const old = { ...READY };
  assert.equal("concerns" in old, false);
  const s = behaviorBlockState(input({ table: old }));
  assert.equal(s.kind, "ready");
  if (s.kind !== "ready") return;
  assert.equal(s.rows.length, 2);
  assert.deepEqual(s.concerns, []);
  assert.equal(s.groups.length, 2);
  assert.equal(s.coverage.length, 3);
});

// --- NEXT 3: preview polish ----------------------------------------------------

test("A3: the first line counts the concerns, and adds the fixed sentence only when one is likely", () => {
  assert.equal(concernsLead([]), null);
  assert.equal(concernsLead([{ likely: false }]), "1 thing to check.");
  assert.equal(concernsLead([{ likely: false }, { likely: false }, { likely: false }]), "3 things to check.");
  assert.equal(concernsLead([{ likely: false }, { likely: true }]), `2 things to check. ${CONCERNS_LIKELY_SENTENCE}`);
  assert.equal(CONCERNS_LIKELY_SENTENCE, "The most serious may stop this change from working.");
});

test("A3: the lead is built from our own copy, never from the agent's concern text", () => {
  const views = concernViews([{ text: "The build fails: Foo is not exported.", files: [], severity: "likely" }]);
  const lead = concernsLead(views)!;
  assert.doesNotMatch(lead, /Foo|exported/);
});

test("A4: the title says before commit only before commit", () => {
  assert.equal(concernsTitle(false), "Worth checking before commit");
  assert.equal(concernsTitle(true), "Worth checking");
  assert.equal(CONCERNS_TITLE_COMMITTED, "Worth checking");
  assert.equal(concernsTitle(false), CONCERNS_TITLE);
});

test("A9: a likely concern is found only on a ready table", () => {
  const kinds = (table: unknown) => ({ kinds: [{ kind: "behavior", files: FILES, detail: { table } }] });
  const likely = { ...READY, concerns: [{ text: "Will not build.", files: [], severity: "likely" }] };
  const check = { ...READY, concerns: [{ text: "Missing key.", files: [], severity: "check" }] };
  assert.equal(hasLikelyConcern(kinds(likely)), true);
  assert.equal(hasLikelyConcern(kinds(check)), false);
  assert.equal(hasLikelyConcern(kinds(READY)), false, "an older table has no concerns");
  assert.equal(hasLikelyConcern(kinds({ ...likely, status: "preparing" })), false);
  assert.equal(hasLikelyConcern(kinds(null)), false);
  assert.equal(hasLikelyConcern(null), false);
  assert.equal(hasLikelyConcern({ kinds: [{ kind: "ui", files: [], detail: {} }] }), false);
});

test("(h) a row about only new files reads New in this change before, even on a table stored before the rule", () => {
  const files = [
    { path: "src/ScreeningPage.tsx", op: "create", rule: "behavior.source" },
    { path: "src/rules.ts", op: "edit", rule: "behavior.source" },
  ] as never[];
  const s = behaviorBlockState({
    behaviorFiles: files,
    isOwner: true,
    noKeyMessage: null,
    requestPending: false,
    table: {
      status: "ready",
      criteria: [{ n: 1, text: "A visitor can start a screening." }],
      rows: [
        // Stored before the rule: the agent invented a Before.
        { scenario: "A visitor opens screening", before: { value: "Page not found", basis: "expected" }, after: { value: "Form shown", basis: "expected" }, criterion: 1, files: ["src/ScreeningPage.tsx"] },
        // Stored after it.
        { scenario: "A visitor submits", before: { value: null, basis: "unknown", note: "New in this change.", newInChange: true }, after: { value: "Saved", basis: "expected" }, criterion: 1, files: ["src/ScreeningPage.tsx"] },
        { scenario: "A rule applies", before: { value: "3", basis: "expected" }, after: { value: "4", basis: "expected" }, criterion: null, files: ["src/rules.ts", "src/ScreeningPage.tsx"] },
      ],
      uncovered: [],
      assumptions: [],
      filesRead: [],
      notRead: [],
    },
  });
  assert.equal(s.kind, "ready");
  if (s.kind !== "ready") return;
  assert.equal(s.rows[0].before.text, NEW_IN_CHANGE_LABEL);
  assert.equal(s.rows[0].before.unknown, false, "nothing was there: not an unknown value");
  assert.equal(s.rows[1].before.text, NEW_IN_CHANGE_LABEL);
  assert.equal(s.rows[2].before.text, "3", "a row that also relies on an existing file keeps its Before");
  assert.equal(s.coverage[0].state, "shown");
});
