import { test } from "node:test";
import assert from "node:assert/strict";
import { memberChangeRefusal, nextOwner } from "./memberAdminCore.js";

const two = [
  { userId: "a", role: "admin" as const },
  { userId: "b", role: "admin" as const },
  { userId: "m", role: "member" as const },
];
const one = [
  { userId: "a", role: "admin" as const },
  { userId: "m", role: "member" as const },
];

test("the last admin can be neither removed nor demoted", () => {
  assert.equal(memberChangeRefusal(one, "a", null), "last_admin");
  assert.equal(memberChangeRefusal(one, "a", "member"), "last_admin");
  assert.equal(memberChangeRefusal(one, "a", "admin"), null);
});

test("an admin with another admin beside them can be removed or demoted", () => {
  assert.equal(memberChangeRefusal(two, "a", null), null);
  assert.equal(memberChangeRefusal(two, "b", "member"), null);
});

test("a member can always be removed, promoted or left as is", () => {
  assert.equal(memberChangeRefusal(one, "m", null), null);
  assert.equal(memberChangeRefusal(one, "m", "admin"), null);
  assert.equal(memberChangeRefusal(one, "m", "member"), null);
});

test("someone who is not a member is not found", () => {
  assert.equal(memberChangeRefusal(two, "x", null), "member_not_found");
  assert.equal(memberChangeRefusal(two, "x", "admin"), "member_not_found");
});

test("the owner passes to the acting admin, or the longest-serving admin left", () => {
  assert.equal(nextOwner("a", "a", "b", ["b"]), "b");
  assert.equal(nextOwner("a", "a", "a", ["c", "b"]), "c");
  assert.equal(nextOwner("a", "m", "a", ["a"]), null);
});
