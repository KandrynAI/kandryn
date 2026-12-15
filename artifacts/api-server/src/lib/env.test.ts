import { test } from "node:test";
import assert from "node:assert/strict";
import { securityEnvGaps } from "./env.js";

test("both present: nothing to report", () => {
  assert.deepEqual(securityEnvGaps({ GRAPHIFY_SERVICE_SECRET: "x" }, true), []);
});

test("each missing one is named, by name only", () => {
  assert.deepEqual(securityEnvGaps({ GRAPHIFY_SERVICE_SECRET: "x" }, false), ["CONFIG_ENCRYPTION_KEY"]);
  assert.deepEqual(securityEnvGaps({}, true), ["GRAPHIFY_SERVICE_SECRET"]);
  assert.deepEqual(securityEnvGaps({ GRAPHIFY_SERVICE_SECRET: "   " }, false), [
    "CONFIG_ENCRYPTION_KEY",
    "GRAPHIFY_SERVICE_SECRET",
  ]);
});
