import { test } from "node:test";
import assert from "node:assert/strict";
import { displayNameOf, pullRequestBody } from "./prAttribution.js";

test("the display name is first and last name, else the username", () => {
  assert.equal(displayNameOf({ firstName: "Ada", lastName: "Lovelace" }), "Ada Lovelace");
  assert.equal(displayNameOf({ firstName: "Ada" }), "Ada");
  assert.equal(displayNameOf({ username: "ada_l" }), "adal");
  assert.equal(displayNameOf(null), null);
  assert.equal(displayNameOf({}), null);
});

test("anything that reads as an email address is never used", () => {
  assert.equal(displayNameOf({ username: "ada@example.com" }), null);
  assert.equal(displayNameOf({ firstName: "ada@example.com", username: "ada" }), "ada");
});

test("markup and line breaks are stripped and the name is capped", () => {
  assert.equal(displayNameOf({ firstName: "[Ada](http://x)\n<b>" }), "Adahttp://x b");
  assert.equal(displayNameOf({ firstName: "A".repeat(200) })!.length, 80);
});

test("the body names the requester only when a name is known", () => {
  assert.equal(pullRequestBody("Lead.", "abc123", "Ada"), "Lead.\n\nRequested by Ada.\n\nCommit: abc123");
  assert.equal(pullRequestBody("Lead.", "abc123", null), "Lead.\n\nCommit: abc123");
});
