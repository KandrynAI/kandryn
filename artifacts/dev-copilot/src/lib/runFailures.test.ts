import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LOW_SCORE,
  ONLY_CANDIDATE_LABEL,
  ONLY_CANDIDATE_NOTE,
  candidateBadge,
  failureSummaryLine,
  scoreReasonsOpenByDefault,
  NOT_SCORED_LABEL,
  NOT_SCORED_NOTE,
  RANK_FAILURE_AGENT,
  isUnscored,
  scoreLabel,
  splitFailures,
  postCommitFailure,
  failureFromBody,
  failureLine,
  failureOrMessage,
  notAppliedView,
  pathMovedNote,
  NOT_APPLIED_HEADING,
  ATTEMPTED_EDIT_CAP,
} from "./runFailures.ts";

const rec = (id: number, score: number | null) => ({ id, score, recommendation: score == null ? null : "Recommended" });
const alt = (id: number, score: number | null) => ({ id, score, recommendation: score == null ? null : "Alternative" });

test("a single low candidate is not labeled recommended", () => {
  const only = rec(1, 1);
  assert.equal(candidateBadge(only, [only]), "only_candidate");
  assert.equal(candidateBadge(rec(1, 4), [rec(1, 4)]), "only_candidate");
});

test("a single candidate at or above 5 keeps the REC badge", () => {
  assert.equal(candidateBadge(rec(1, 5), [rec(1, 5)]), "rec");
  assert.equal(candidateBadge(rec(1, 9), [rec(1, 9)]), "rec");
});

test("with two candidates the recommended one keeps REC even when it scored low", () => {
  const a = rec(1, 3);
  const b = alt(2, 2);
  assert.equal(candidateBadge(a, [a, b]), "rec");
  assert.equal(candidateBadge(b, [a, b]), null);
});

test("an unapplied suggestion is not a candidate, so the other one is alone", () => {
  const scored = rec(1, 2);
  const unapplied = { id: 2, score: null, recommendation: null };
  assert.equal(candidateBadge(scored, [scored, unapplied]), "only_candidate");
  assert.equal(candidateBadge(unapplied, [scored, unapplied]), null);
});

test("the only-candidate copy is the agreed wording", () => {
  assert.equal(LOW_SCORE, 5);
  assert.equal(ONLY_CANDIDATE_LABEL, "Only candidate");
  assert.equal(ONLY_CANDIDATE_NOTE, "Only one agent produced a change and it scored low. Review carefully or re-run.");
});

test("score reasons open by default only under 5", () => {
  assert.equal(scoreReasonsOpenByDefault(1), true);
  assert.equal(scoreReasonsOpenByDefault(4), true);
  assert.equal(scoreReasonsOpenByDefault(5), false);
  assert.equal(scoreReasonsOpenByDefault(8), false);
  assert.equal(scoreReasonsOpenByDefault(null), false);
  assert.equal(scoreReasonsOpenByDefault(undefined), false);
});

test("the amber line names the agent and points at its tab", () => {
  assert.equal(failureSummaryLine(["claude"], []), "Raptia produced no change. The reason is on its tab.");
  assert.equal(failureSummaryLine([], ["openai"]), "Fovea's change did not apply cleanly. The reason is on its tab.");
  assert.equal(
    failureSummaryLine(["claude", "openai"], []),
    "Raptia and Fovea produced no change. The reasons are on their tabs.",
  );
  assert.equal(
    failureSummaryLine(["claude"], ["openai"]),
    "Raptia produced no change. Fovea's change did not apply cleanly. The reasons are on their tabs.",
  );
  assert.equal(failureSummaryLine([], []), null);
});

// --- Ranking failed: "Not scored" -------------------------------------------

const unscored = (id: number) => ({ id, score: null, recommendation: null, applyFailure: null });

test("an unscored change shows Not scored where the score would be, and no badge", () => {
  const s = unscored(1);
  assert.equal(isUnscored(s), true);
  assert.equal(scoreLabel(s), NOT_SCORED_LABEL);
  assert.equal(NOT_SCORED_LABEL, "Not scored");
  assert.equal(candidateBadge(s, [s]), null);
});

test("with two unscored changes neither is recommended", () => {
  const all = [unscored(1), unscored(2)];
  assert.deepEqual(all.map((s) => candidateBadge(s, all)), [null, null]);
  assert.deepEqual(all.map(scoreLabel), [NOT_SCORED_LABEL, NOT_SCORED_LABEL]);
});

test("a stored Recommended with no score still gets no REC badge", () => {
  const s = { id: 1, score: null, recommendation: "Recommended", applyFailure: null };
  assert.equal(candidateBadge(s, [s]), null);
});

test("a scored change shows its score; a change that did not apply shows nothing", () => {
  assert.equal(scoreLabel({ id: 1, score: 7 }), "7/10");
  assert.equal(scoreLabel({ id: 2, score: 0 }), "0/10");
  const notApplied = { id: 3, score: null, applyFailure: { code: "did_not_apply" } };
  assert.equal(isUnscored(notApplied), false);
  assert.equal(scoreLabel(notApplied), null);
});

test("ranking's failure is split out, so it never becomes a Failed tab", () => {
  const raptia = { agent: "claude", code: "timed_out" };
  const rank = { agent: RANK_FAILURE_AGENT, code: "out_of_credit" };
  assert.deepEqual(splitFailures([raptia, rank]), { agentFailures: [raptia], rankFailure: rank });
  assert.deepEqual(splitFailures(null), { agentFailures: [], rankFailure: null });
  assert.match(NOT_SCORED_NOTE, /none is recommended/);
});

test("a failed call's sentence and action are read from the body, and nothing else", () => {
  const body = {
    error: "The agent model for this step is no longer available.",
    failure: { code: "model_unavailable", sentence: "The agent model for this step is no longer available.", action: "Contact Kandryn support." },
  };
  const f = failureFromBody(body);
  assert.deepEqual(f, { sentence: "The agent model for this step is no longer available.", action: "Contact Kandryn support." });
  assert.equal(failureLine(f!), "The agent model for this step is no longer available. Contact Kandryn support.");
  for (const none of [null, undefined, "x", { error: "raw text" }, { failure: null }, { failure: { sentence: 1, action: "a" } }, { failure: { sentence: "", action: "a" } }]) {
    assert.equal(failureFromBody(none), null, JSON.stringify(none));
  }
});

test("an error with no failure copy keeps the message it came with", () => {
  assert.equal(failureOrMessage({ error: "Commit a suggestion first." }, "Commit a suggestion first."), "Commit a suggestion first.");
  assert.equal(
    failureOrMessage({ error: "x", failure: { code: "provider_error", sentence: "The agent service returned an error.", action: "Re-run this item." } }, "x"),
    "The agent service returned an error. Re-run this item.",
  );
});

// --- NEXT 3: B3 ---------------------------------------------------------------

test("B3: a stored post-commit failure renders after a reload, and a fresh answer wins", () => {
  // The shape GET /runs/:id serves from runs.agent_failures (publicAgentFailures).
  const stored = [
    { agent: "veria", code: "provider_error", sentence: "The agent's provider returned an error.", action: "Try again in a few minutes." },
    { agent: "narratia", code: "declined", sentence: "The agent declined this request.", action: "Review the wording of the work item, then re-run." },
  ];
  assert.deepEqual(postCommitFailure(stored, "veria"), { sentence: stored[0].sentence, action: stored[0].action });
  assert.deepEqual(postCommitFailure(stored, "narratia"), { sentence: stored[1].sentence, action: stored[1].action });
  const fresh = { sentence: "Fresh.", action: "Act." };
  assert.deepEqual(postCommitFailure(stored, "veria", fresh), fresh);
  assert.equal(postCommitFailure(null, "veria"), null);
  assert.equal(postCommitFailure([{ agent: "veria", message: "raw SQL" }], "veria"), null, "no sentence, nothing shown");
});

test("B3: post-commit failures never appear as a generation Failed tab", () => {
  const { agentFailures, rankFailure } = splitFailures([
    { agent: "claude" }, { agent: "veria" }, { agent: "narratia" }, { agent: RANK_FAILURE_AGENT },
  ]);
  assert.deepEqual(agentFailures.map((f) => f.agent), ["claude"]);
  assert.equal(rankFailure?.agent, RANK_FAILURE_AGENT);
});

// --- a file that did not apply (0058) ---------------------------------------

const REASONS: Array<[string, string]> = [
  ["no_match", "The agent's edit quoted text that is not in the file."],
  ["multiple_matches", "The agent's edit quoted text that appears more than once in the file."],
  ["overlap", "Two parts of the agent's edit touched the same lines."],
  ["missing_file", "The agent tried to change a file that does not exist."],
  ["create_exists", "The agent tried to create a file that already exists."],
  ["repair_failed", "The agent's edit did not match the file, and one automatic correction did not fix it."],
];

for (const [reason, sentence] of REASONS) {
  test(`a ${reason} file shows the server's sentence, the file, then the action`, () => {
    const v = notAppliedView({
      filePath: "eligibility-ui/src/App.tsx",
      applyError: "The text below was expected in eligibility-ui/src/App.tsx but was not found.\n\n<Header />",
      applyReasonCopy: { reason, sentence, action: "Re-run this item." },
    });
    assert.equal(v.heading, sentence);
    assert.deepEqual(v.lines, ["File: eligibility-ui/src/App.tsx", "Re-run this item."]);
    assert.equal(v.attempted, "<Header />");
    assert.equal(v.cutNote, null);
  });
}

test("a file with no stored reason reads as it did before", () => {
  const v = notAppliedView({
    filePath: "App.tsx",
    applyError: "The text below was expected in App.tsx but was not found.\n\nconst a = 1;",
    applyReasonCopy: null,
  });
  assert.equal(v.heading, NOT_APPLIED_HEADING);
  assert.deepEqual(v.lines, ["The text below was expected in App.tsx but was not found."]);
  assert.equal(v.attempted, "const a = 1;");
});

test("a file with no stored error at all still has a heading and no attempted edit", () => {
  const v = notAppliedView({ filePath: "App.tsx" });
  assert.equal(v.heading, NOT_APPLIED_HEADING);
  assert.equal(v.attempted, "");
});

test("a copy with no sentence falls back to the generic wording", () => {
  const v = notAppliedView({ filePath: "a.ts", applyError: "x", applyReasonCopy: { sentence: "", action: "y" } });
  assert.equal(v.heading, NOT_APPLIED_HEADING);
});

test("the attempted edit is capped at 2,000 characters with a note", () => {
  const long = "x".repeat(ATTEMPTED_EDIT_CAP + 345);
  const v = notAppliedView({ filePath: "a.ts", applyError: `label\n\n${long}`, applyReasonCopy: null });
  assert.equal(v.attempted.length, ATTEMPTED_EDIT_CAP);
  assert.equal(v.cutNote, "Showing the first 2,000 of 2,345 characters.");
  const exact = notAppliedView({ filePath: "a.ts", applyError: `label\n\n${"y".repeat(ATTEMPTED_EDIT_CAP)}` });
  assert.equal(exact.cutNote, null);
});

// Edit reliability 2: the path repair, as the reviewer sees it.

const MOVED = "The agent aimed at src/components/Header.js. That file does not exist. The edit was applied to eligibility-ui/src/components/Header.js, where it matched.";

test("an applied file moved by the path repair shows the server's amber line", () => {
  assert.equal(pathMovedNote({ pathRepairCopy: { moved: MOVED, similar: null } }), MOVED);
});

test("no moved line for an ordinary file, an older row, or a malformed value", () => {
  assert.equal(pathMovedNote({ pathRepairCopy: { moved: null, similar: null } }), null);
  assert.equal(pathMovedNote({}), null);
  assert.equal(pathMovedNote({ pathRepairCopy: null }), null);
  assert.equal(pathMovedNote({ pathRepairCopy: { moved: 5 } }), null);
  assert.equal(pathMovedNote({ pathRepairCopy: { moved: "" } }), null);
});

test("missing_file with candidates: the sentence, then the file, then Similar files, then the action", () => {
  const view = notAppliedView({
    filePath: "src/components/Header.js",
    applyError: "File not found in the repository: src/components/Header.js. An edit must target an existing file.",
    applyReasonCopy: { sentence: "The agent tried to change a file that does not exist.", action: "Re-run this item." },
    pathRepairCopy: { moved: null, similar: "Similar files: eligibility-ui/src/components/Header.js, web/Header.js" },
  });
  assert.equal(view.heading, "The agent tried to change a file that does not exist.");
  assert.deepEqual(view.lines, [
    "File: src/components/Header.js",
    "Similar files: eligibility-ui/src/components/Header.js, web/Header.js",
    "Re-run this item.",
  ]);
});

test("missing_file with no candidates: no Similar files line", () => {
  const view = notAppliedView({
    filePath: "src/x.js",
    applyReasonCopy: { sentence: "The agent tried to change a file that does not exist.", action: "Re-run this item." },
    pathRepairCopy: { moved: null, similar: null },
  });
  assert.deepEqual(view.lines, ["File: src/x.js", "Re-run this item."]);
});
