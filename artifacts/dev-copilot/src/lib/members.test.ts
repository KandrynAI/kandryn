import { test } from "node:test";
import assert from "node:assert/strict";
import { memberActions, memberInitials, memberLabel, memberNote, removeMemberText } from "./members.ts";

const base = { displayName: "Ana Ruiz", isYou: false, role: "admin" as const, lastAdmin: false };

test("people are shown by name, and the viewer is marked", () => {
  assert.equal(memberLabel(base), "Ana Ruiz");
  assert.equal(memberLabel({ ...base, isYou: true }), "Ana Ruiz (you)");
  assert.equal(memberInitials("Ana Ruiz"), "AR");
  assert.equal(memberInitials("Another member"), "AM");
  assert.equal(memberInitials("Ana"), "AN");
  assert.equal(memberInitials(" "), "?");
});

test("a missing capability means not allowed", () => {
  assert.deepEqual(memberActions(base), { changeRole: false, remove: false });
  assert.deepEqual(memberActions({ ...base, capabilities: { changeRole: true } }), { changeRole: true, remove: false });
});

test("the last admin carries a note for admins only", () => {
  assert.match(memberNote({ ...base, lastAdmin: true }, true) ?? "", /last admin/);
  assert.equal(memberNote({ ...base, lastAdmin: true }, false), null);
  assert.equal(memberNote(base, true), null);
});

test("removing yourself reads as leaving", () => {
  assert.equal(removeMemberText({ ...base, isYou: true }).title, "Leave this workspace?");
  assert.equal(removeMemberText(base).title, "Remove Ana Ruiz?");
});
