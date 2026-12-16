import { test } from "node:test";
import assert from "node:assert/strict";
import { dispatchHoldReason, SCHEDULED_ACTIVE_LEAD_MINUTES } from "./scheduledDispatchCore.js";
import { classifyRunError, describeFailure, FAILURE_COPY } from "./failureCopy.js";

const ok = { starterWorksOnProject: true, otherRunActive: false, itemDispatchedThisTick: false };

test("d: a due run on a free item with its starter still in the workspace starts", () => {
  assert.equal(dispatchHoldReason(ok), null);
});

test("d: a due run is held when another run on its item is in progress", () => {
  assert.equal(dispatchHoldReason({ ...ok, otherRunActive: true }), "held_item_busy");
});

test("d: a second due run on one item in the same tick is held", () => {
  assert.equal(dispatchHoldReason({ ...ok, itemDispatchedThisTick: true }), "held_item_busy");
});

test("e: a due run whose starter left the project's workspace is held, before the busy check", () => {
  assert.equal(dispatchHoldReason({ ...ok, starterWorksOnProject: false }), "held_starter_left");
  assert.equal(dispatchHoldReason({ starterWorksOnProject: false, otherRunActive: true, itemDispatchedThisTick: true }), "held_starter_left");
});

test("d: the lead time is the agreed 15 minutes", () => {
  assert.equal(SCHEDULED_ACTIVE_LEAD_MINUTES, 15);
});

test("the stored hold and release sentences read back as their own codes", () => {
  for (const code of ["held_item_busy", "held_starter_left", "decision_never_started", "commit_create_exists", "commit_head_moved"] as const) {
    assert.equal(classifyRunError(FAILURE_COPY[code].sentence), code);
    assert.equal(describeFailure(code).sentence, FAILURE_COPY[code].sentence);
  }
});
