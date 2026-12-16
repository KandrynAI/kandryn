import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OVERLAP_LIMITS,
  changedPath,
  hasOverlaps,
  isCommitFileChanged,
  overlapFiles,
  overlapIntro,
  overlapItemLabel,
  overlapMeta,
  overlapTooltip,
  overlapMoreRuns,
  regenerateFiles,
} from "./runOverlap.ts";
import type { RunOverlap, RunPlan } from "../services/api.ts";

function overlap(over: Partial<RunOverlap> = {}): RunOverlap {
  return {
    runId: 7,
    workItem: { id: 70, externalId: "PAY-12", title: "Add refund limit" },
    startedBy: "Dana Ruiz",
    startedByMe: false,
    state: "running",
    sharedFiles: ["src/refunds.ts"],
    moreFiles: 0,
    ...over,
  };
}

test("no overlaps, no note", () => {
  assert.equal(hasOverlaps(undefined), false);
  assert.equal(hasOverlaps(null), false);
  assert.equal(hasOverlaps([]), false);
  assert.equal(hasOverlaps([overlap()]), true);
});

test("the note names the other item, who started it by display name, and its state", () => {
  const o = overlap();
  assert.equal(overlapItemLabel(o), "PAY-12 Add refund limit");
  assert.equal(overlapMeta(o), "Started by Dana Ruiz · Running now");
  assert.equal(overlapMeta(overlap({ startedByMe: true, state: "pull_request" })), "Started by you · Pull request open");
  assert.equal(overlapMeta(overlap({ state: "parked" })), "Started by Dana Ruiz · Waiting on a decision");
  assert.equal(overlapMeta(overlap({ state: "awaiting_commit" })), "Started by Dana Ruiz · Finished, not committed yet");
  assert.equal(overlapItemLabel(overlap({ workItem: { id: 70, externalId: null, title: "Local item" } })), "#70 Local item");
});

test("the note says it never blocks, and what it cannot see", () => {
  assert.match(overlapIntro(1), /Nothing is blocked/);
  assert.match(overlapIntro(3), /^3 other runs/);
  assert.match(OVERLAP_LIMITS, /outside Kandryn/);
});

test("shared files: listed, with the rest counted", () => {
  assert.deepEqual(overlapFiles(overlap()), { paths: ["src/refunds.ts"], more: null });
  assert.equal(overlapFiles(overlap({ moreFiles: 1 })).more, "and 1 more file");
  assert.equal(overlapFiles(overlap({ moreFiles: 4 })).more, "and 4 more files");
});

test("the board tooltip carries the same detail", () => {
  const t = overlapTooltip([overlap({ moreFiles: 2 })]);
  assert.match(t, /PAY-12 Add refund limit/);
  assert.match(t, /Started by Dana Ruiz/);
  assert.match(t, /3 shared files/);
});

test("a refused commit is recognised by its code, never by its wording", () => {
  const body = { error: "anything", failure: { code: "commit_file_changed", sentence: "s", action: "a" }, path: "src/a.ts" };
  assert.equal(isCommitFileChanged(body), true);
  assert.equal(changedPath(body), "src/a.ts");
  assert.equal(isCommitFileChanged({ error: "The branch changed while this run was in progress." }), false);
  assert.equal(isCommitFileChanged(null), false);
  assert.equal(changedPath({}), null);
});

test("Regenerate re-submits the current plan unchanged", () => {
  const plan = {
    id: 1,
    revision: 2,
    status: "ready",
    files: [
      { id: 1, seq: 0, op: "edit", filePath: "src/a.ts", rationale: "r", symbols: ["f"], addedByUser: false, addedSource: null, inCandidates: true },
      { id: 2, seq: 1, op: "create", filePath: "src/b.ts", rationale: "s", symbols: null, addedByUser: true, addedSource: "manual", inCandidates: false },
    ],
  } as unknown as RunPlan;
  assert.deepEqual(regenerateFiles(plan), [
    { op: "edit", path: "src/a.ts", rationale: "r", symbols: ["f"] },
    { op: "create", path: "src/b.ts", rationale: "s", addedByUser: true, addedSource: "manual" },
  ]);
  assert.equal(regenerateFiles(null), null);
  assert.equal(regenerateFiles({ ...plan, status: "failed" } as RunPlan), null);
  assert.equal(regenerateFiles({ ...plan, files: [] } as RunPlan), null);
});

test("the board's capped list counts the rest in words, and the tooltip says it too", () => {
  assert.equal(overlapMoreRuns(0), null);
  assert.equal(overlapMoreRuns(undefined), null);
  assert.equal(overlapMoreRuns(-3), null);
  assert.equal(overlapMoreRuns(1), "and 1 more run. Open a run to see them all.");
  assert.equal(overlapMoreRuns(15), "and 15 more runs. Open a run to see them all.");
  const t = overlapTooltip([overlap()], 15);
  assert.match(t, /and 15 more runs/);
  assert.doesNotMatch(overlapTooltip([overlap()]), /more run/);
});
