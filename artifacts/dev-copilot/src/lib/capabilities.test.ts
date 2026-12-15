import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyBoardMessage, ownsRun, projectCaps, repoCaps, runCaps } from "./capabilities.ts";

test("a missing capabilities object allows nothing", () => {
  for (const caps of [projectCaps(null), projectCaps(undefined), projectCaps({})]) {
    assert.deepEqual(caps, { sync: false, createWorkItem: false, editWorkItems: false, actOnWorkItems: false, editProject: false, connectRepository: false });
  }
  assert.deepEqual(runCaps({}), { act: false, decidePlan: false, rerun: false });
  assert.deepEqual(repoCaps(undefined), { edit: false, rebuildGraph: false });
});

test("only a literal true allows an action", () => {
  const caps = projectCaps({ capabilities: { sync: true, createWorkItem: null, actOnWorkItems: undefined, editProject: true } });
  assert.deepEqual(caps, { sync: true, createWorkItem: false, editWorkItems: false, actOnWorkItems: false, editProject: true, connectRepository: false });
  assert.deepEqual(runCaps({ capabilities: { act: true } }), { act: true, decidePlan: false, rerun: false });
  assert.deepEqual(repoCaps({ capabilities: { edit: false, rebuildGraph: true } }), { edit: false, rebuildGraph: true });
});

test("a member may edit work items without being able to run them (TA-4)", () => {
  const caps = projectCaps({ capabilities: { sync: true, createWorkItem: true, editWorkItems: true, actOnWorkItems: false } });
  assert.equal(caps.editWorkItems, true);
  assert.equal(caps.actOnWorkItems, false);
});

test("a viewer who cannot sync is not told to", () => {
  assert.match(emptyBoardMessage(projectCaps({ capabilities: { sync: true } })), /Click Sync/);
  assert.doesNotMatch(emptyBoardMessage(projectCaps(null)), /Sync/);
});

test("a run row is the viewer's only when the ids match", () => {
  assert.equal(ownsRun({ userId: "u1" }, "u1"), true);
  assert.equal(ownsRun({ userId: "u1" }, "u2"), false);
  assert.equal(ownsRun({ userId: "u1" }, null), false);
  assert.equal(ownsRun({ userId: "" }, ""), false);
});
