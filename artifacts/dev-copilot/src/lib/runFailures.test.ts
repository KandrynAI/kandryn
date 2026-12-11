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
