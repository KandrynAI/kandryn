import { test } from "node:test";
import assert from "node:assert/strict";
import { activeRunReason, busyReason, emptyBoardMessage, mayCancelRunRow, projectCaps, repoCaps, runCaps, startedRun } from "./capabilities.ts";

test("a missing capabilities object allows nothing", () => {
  for (const caps of [projectCaps(null), projectCaps(undefined), projectCaps({})]) {
    assert.deepEqual(caps, { sync: false, createWorkItem: false, editWorkItems: false, actOnWorkItems: false, editProject: false, connectRepository: false });
  }
  assert.deepEqual(runCaps({}), { act: false, decidePlan: false, rerun: false, cancel: false });
  assert.deepEqual(repoCaps(undefined), { edit: false, rebuildGraph: false });
});

test("only a literal true allows an action", () => {
  const caps = projectCaps({ capabilities: { sync: true, createWorkItem: null, actOnWorkItems: undefined, editProject: true } });
  assert.deepEqual(caps, { sync: true, createWorkItem: false, editWorkItems: false, actOnWorkItems: false, editProject: true, connectRepository: false });
  assert.deepEqual(runCaps({ capabilities: { act: true } }), { act: true, decidePlan: false, rerun: false, cancel: false });
  assert.deepEqual(repoCaps({ capabilities: { edit: false, rebuildGraph: true } }), { edit: false, rebuildGraph: true });
});

test("a member may run work items when the server says so (TA-5)", () => {
  const caps = projectCaps({ capabilities: { sync: true, createWorkItem: true, editWorkItems: true, actOnWorkItems: true } });
  assert.equal(caps.editWorkItems, true);
  assert.equal(caps.actOnWorkItems, true);
});

test("a viewer who cannot sync is not told to", () => {
  assert.match(emptyBoardMessage(projectCaps({ capabilities: { sync: true } })), /Click Sync/);
  assert.doesNotMatch(emptyBoardMessage(projectCaps(null)), /Sync/);
});

test("a run row was started by the viewer only when the ids match", () => {
  assert.equal(startedRun({ userId: "u1" }, "u1"), true);
  assert.equal(startedRun({ userId: "u1", runByUserId: "u2" }, "u2"), true);
  assert.equal(startedRun({ userId: "u1", runByUserId: "u2" }, "u1"), false);
  assert.equal(startedRun({ userId: "u1" }, null), false);
  assert.equal(startedRun({ userId: "" }, ""), false);
});

test("cancel on a runs row: the starter or an admin, never another member (TA-5)", () => {
  const member = projectCaps({ capabilities: { actOnWorkItems: true } });
  const admin = projectCaps({ capabilities: { actOnWorkItems: true, editProject: true } });
  const row = { userId: "a", runByUserId: "a" };
  assert.equal(mayCancelRunRow(row, "a", member), true);
  assert.equal(mayCancelRunRow(row, "b", member), false);
  assert.equal(mayCancelRunRow(row, "b", admin), true);
});

test("a held action names who holds it, and never holds the holder", () => {
  assert.equal(busyReason({ commit: { by: "Dana Lee", byMe: false, since: "x" } }, "commit"), "Dana Lee is doing this now.");
  assert.equal(busyReason({ commit: { by: "Dana Lee", byMe: true, since: "x" } }, "commit"), null);
  assert.equal(busyReason({ commit: { by: "Dana Lee", byMe: false, since: "x" } }, "review"), null);
  assert.equal(busyReason(undefined, "commit"), null);
});

test("an item with a run in flight says who started it", () => {
  assert.equal(activeRunReason({ runId: 1, status: "running", startedBy: "Dana Lee", startedByMe: false }), "Running now, started by Dana Lee.");
  assert.equal(activeRunReason({ runId: 1, status: "queued", startedBy: "Me", startedByMe: true }), "Running now, started by you.");
  assert.equal(activeRunReason(null), null);
});
