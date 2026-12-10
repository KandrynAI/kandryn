import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LOW_SCORE,
  ONLY_CANDIDATE_LABEL,
  ONLY_CANDIDATE_NOTE,
  candidateBadge,
  failureSummaryLine,
  scoreReasonsOpenByDefault,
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
