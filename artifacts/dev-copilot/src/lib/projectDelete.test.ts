import { test } from "node:test";
import assert from "node:assert/strict";
import { deleteNameMatches, DELETE_KEEPS, DELETE_REMOVES } from "./projectDelete.ts";

test("the typed name must equal the project's name", () => {
  assert.equal(deleteNameMatches("Payments", "Payments"), true);
  assert.equal(deleteNameMatches("  Payments ", "Payments"), true);
  assert.equal(deleteNameMatches("payments", "Payments"), false);
  assert.equal(deleteNameMatches("Pay", "Payments"), false);
  assert.equal(deleteNameMatches("", ""), false);
});

test("the dialog says what goes and what stays, with no em dash", () => {
  for (const line of [...DELETE_REMOVES, ...DELETE_KEEPS]) assert.equal(line.includes("—"), false);
  assert.ok(DELETE_KEEPS.some((l) => l.includes("audit log")));
  assert.ok(DELETE_REMOVES.some((l) => l.includes("documents")));
});
