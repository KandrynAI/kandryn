import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AWAITING_COMMIT_DAYS,
  findOverlaps,
  overlapState,
  repoKey,
  type OverlapEntry,
  type OverlapRunFacts,
} from "./overlapCore.js";

const NOW = new Date("2026-12-15T12:00:00Z");

function facts(over: Partial<OverlapRunFacts> = {}): OverlapRunFacts {
  return {
    status: "running",
    committed: false,
    hasPullRequest: false,
    itemDone: false,
    latestOnItem: true,
    latestCommittedOnItem: false,
    finishedAt: null,
    ...over,
  };
}

function entry(over: Partial<OverlapEntry> & { runId: number }): OverlapEntry {
  return {
    projectId: 1,
    workItemId: over.runId * 10,
    repositoryId: 7,
    repoKey: "github.com/acme/app",
    state: "running",
    files: [],
    ...over,
  };
}

test("overlapState: running and parked runs take part", () => {
  assert.equal(overlapState(facts({ status: "queued" }), NOW), "running");
  assert.equal(overlapState(facts({ status: "running" }), NOW), "running");
  assert.equal(overlapState(facts({ status: "awaiting_review" }), NOW), "parked");
  assert.equal(overlapState(facts({ status: "held" }), NOW), "parked");
});

test("overlapState: failed, canceled and scheduled runs do not", () => {
  for (const status of ["failed", "canceled", "scheduled"]) {
    assert.equal(overlapState(facts({ status }), NOW), null, status);
  }
});

test("overlapState: a finished uncommitted run counts while it is the latest and recent", () => {
  const recent = new Date(NOW.getTime() - 60_000);
  assert.equal(overlapState(facts({ status: "succeeded", finishedAt: recent }), NOW), "awaiting_commit");
  assert.equal(overlapState(facts({ status: "succeeded", finishedAt: recent, latestOnItem: false }), NOW), null);
  const old = new Date(NOW.getTime() - (AWAITING_COMMIT_DAYS + 1) * 24 * 60 * 60 * 1000);
  assert.equal(overlapState(facts({ status: "succeeded", finishedAt: old }), NOW), null);
});

test("overlapState: a committed run counts while its pull request is the item's latest and the item is open", () => {
  const c = facts({ status: "succeeded", committed: true, hasPullRequest: true, latestCommittedOnItem: true });
  assert.equal(overlapState(c, NOW), "pull_request");
  assert.equal(overlapState({ ...c, itemDone: true }, NOW), null, "done item: merged or stopped");
  assert.equal(overlapState({ ...c, hasPullRequest: false }, NOW), null);
  assert.equal(overlapState({ ...c, latestCommittedOnItem: false }, NOW), null, "replaced by a later commit");
});

test("repoKey: one repository however its URL is written", () => {
  const a = repoKey("https://github.com/Acme/App.git");
  assert.equal(a, "github.com/acme/app");
  assert.equal(repoKey("https://github.com/acme/app/"), a);
  assert.equal(repoKey("https://user@github.com/acme/app"), a);
  assert.equal(repoKey(""), null);
  assert.equal(repoKey(null), null);
});

test("findOverlaps: two runs sharing a file each see the other", () => {
  const a = entry({ runId: 1, files: ["src/a.ts", "src/b.ts"] });
  const b = entry({ runId: 2, files: ["src/b.ts", "src/c.ts"] });
  const readable = new Set([1]);
  const fromA = findOverlaps(a, [a, b], readable);
  const fromB = findOverlaps(b, [a, b], readable);
  assert.deepEqual(fromA.map((o) => [o.entry.runId, o.sharedFiles]), [[2, ["src/b.ts"]]]);
  assert.deepEqual(fromB.map((o) => [o.entry.runId, o.sharedFiles]), [[1, ["src/b.ts"]]]);
});

test("findOverlaps: runs that share no file show nothing", () => {
  const a = entry({ runId: 1, files: ["src/a.ts"] });
  const b = entry({ runId: 2, files: ["src/c.ts"] });
  assert.deepEqual(findOverlaps(a, [a, b], new Set([1])), []);
});

test("findOverlaps: paths are compared exactly", () => {
  const a = entry({ runId: 1, files: ["src/A.ts", "src/b.ts"] });
  const b = entry({ runId: 2, files: ["src/a.ts", "./src/b.ts", "src/b.ts "] });
  assert.deepEqual(findOverlaps(a, [b], new Set([1])), []);
});

test("findOverlaps: a run in a project the viewer cannot read is never returned", () => {
  const a = entry({ runId: 1, files: ["src/a.ts"] });
  const hidden = entry({ runId: 2, projectId: 99, files: ["src/a.ts"] });
  assert.deepEqual(findOverlaps(a, [hidden], new Set([1])), []);
  assert.equal(findOverlaps(a, [hidden], new Set([1, 99])).length, 1);
});

test("findOverlaps: other repositories, the same item and runs not taking part are left out", () => {
  const a = entry({ runId: 1, workItemId: 5, files: ["src/a.ts"] });
  const otherRepo = entry({ runId: 2, repositoryId: 8, repoKey: "github.com/acme/other", files: ["src/a.ts"] });
  const sameItem = entry({ runId: 3, workItemId: 5, files: ["src/a.ts"] });
  const ended = entry({ runId: 4, state: null, files: ["src/a.ts"] });
  assert.deepEqual(findOverlaps(a, [otherRepo, sameItem, ended], new Set([1])), []);
});

test("findOverlaps: the same repository connected to two projects matches by URL", () => {
  const a = entry({ runId: 1, files: ["src/a.ts"] });
  const b = entry({ runId: 2, projectId: 2, repositoryId: 8, files: ["src/a.ts"] });
  assert.equal(findOverlaps(a, [b], new Set([1, 2])).length, 1);
});

test("findOverlaps: a run with no files yet shares nothing", () => {
  const a = entry({ runId: 1, files: [] });
  const b = entry({ runId: 2, files: ["src/a.ts"] });
  assert.deepEqual(findOverlaps(a, [b], new Set([1])), []);
});

test("findOverlaps: ordered running, parked, awaiting commit, pull request", () => {
  const a = entry({ runId: 1, files: ["x"] });
  const c = [
    entry({ runId: 5, state: "pull_request", files: ["x"] }),
    entry({ runId: 4, state: "awaiting_commit", files: ["x"] }),
    entry({ runId: 3, state: "parked", files: ["x"] }),
    entry({ runId: 2, state: "running", files: ["x"] }),
  ];
  assert.deepEqual(findOverlaps(a, c, new Set([1])).map((o) => o.entry.runId), [2, 3, 4, 5]);
});
