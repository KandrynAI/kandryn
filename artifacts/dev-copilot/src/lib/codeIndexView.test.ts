import { test } from "node:test";
import assert from "node:assert/strict";
import {
  flagCounts,
  indexLine,
  isSettling,
  referenceLine,
  showsCodeIndex,
  showsRebuild,
  stateLine,
  stateTone,
} from "./codeIndexView.ts";

const built = {
  applicable: true as const,
  state: "built" as const,
  active: null,
  index: {
    routines: 3321,
    packages: 5,
    sourceRef: "b7aecb9029f9bb8639a7bfa63b635469065ab44d",
    builtAt: "2026-12-17T10:00:00.000Z",
    doNotModify: 40,
    compiled: 12,
    unresolved: 300,
    failedFiles: 0,
  },
  failure: null,
  canRebuild: true,
};

test("nothing is shown for a repository without an index", () => {
  assert.equal(showsCodeIndex({ applicable: false, canRebuild: false }), false);
  assert.equal(showsCodeIndex(null), false);
  assert.equal(showsCodeIndex(built), true);
  assert.equal(stateLine({ applicable: false, canRebuild: false }), null);
});

test("built: the index line, the commit short id and the date", () => {
  assert.equal(indexLine(built), "Routine index: 3,321 routines in 5 packages, built from commit b7aecb9 on 17 Dec 2026");
  assert.equal(stateLine(built), null);
  assert.deepEqual(
    flagCounts(built).map((f) => f.count),
    [40, 12, 300],
  );
  assert.equal(stateTone(built), "muted");
});

test("one routine in one package reads in the singular", () => {
  const one = { ...built, index: { ...built.index, routines: 1, packages: 1 } };
  assert.match(indexLine(one)!, /1 routine in 1 package,/);
});

test("not built and building say so, with progress once files are listed", () => {
  assert.match(stateLine({ ...built, state: "not_built", index: null })!, /not been built yet/);
  assert.match(stateLine({ ...built, state: "building", active: { done: 0, total: null } })!, /Listing/);
  assert.equal(
    stateLine({ ...built, state: "building", active: { done: 500, total: 33951 } }),
    "Building the routine index: 500 of 33,951 files read.",
  );
  assert.equal(isSettling({ ...built, state: "building", active: { done: 1, total: 2 } }), true);
  assert.equal(isSettling(built), false);
});

test("partly built names the count that failed, in amber", () => {
  const partial = { ...built, state: "partial" as const, index: { ...built.index, failedFiles: 7 } };
  assert.match(stateLine(partial)!, /7 files could not be read/);
  assert.equal(stateTone(partial), "amber");
});

test("failed carries the server's words and a reference, in amber", () => {
  const failed = {
    ...built,
    state: "failed" as const,
    index: null,
    failure: { code: "code_index_failed", sentence: "It stopped.", action: "Rebuild it.", reference: "abcdef123456" },
  };
  assert.equal(stateLine(failed), "It stopped. Rebuild it.");
  assert.equal(referenceLine(failed), "Reference abcdef123456.");
  assert.equal(stateTone(failed), "amber");
});

test("Rebuild only for an admin, and not while a build runs", () => {
  assert.equal(showsRebuild(built), true);
  assert.equal(showsRebuild({ ...built, canRebuild: false }), false);
  assert.equal(showsRebuild({ ...built, state: "building", active: { done: 0, total: 5 } }), false);
});
