import { test } from "node:test";
import assert from "node:assert/strict";
import { PERSONAL_LABEL, projectListLabel, showWorkspaceSwitcher } from "./workspaceView.ts";

test("a personal project is labelled Personal, a shared one is not", () => {
  assert.equal(projectListLabel({ name: "Claims", personal: true }), `Claims (${PERSONAL_LABEL})`);
  assert.equal(projectListLabel({ name: "Claims", personal: false }), "Claims");
  assert.equal(projectListLabel({ name: "Claims" }), "Claims");
});

test("the switcher shows only for more than one workspace", () => {
  assert.equal(showWorkspaceSwitcher(undefined), false);
  assert.equal(showWorkspaceSwitcher([]), false);
  assert.equal(showWorkspaceSwitcher([{ id: 1 }]), false);
  assert.equal(showWorkspaceSwitcher([{ id: 1 }, { id: 2 }]), true);
});

import { missingConnectionNames, moveOffer } from "./workspaceView.ts";

test("missing connections are named, unknown kinds are not echoed", () => {
  assert.deepEqual(missingConnectionNames(["model", "repository", "<script>"]), ["Agent model keys", "Repository access"]);
  assert.deepEqual(missingConnectionNames(undefined), []);
});

test("the move is offered only on a personal project, to an admin of the active workspace", () => {
  const team = { id: 7, name: "Acme" };
  assert.deepEqual(moveOffer({ personal: false }, team, true), { kind: "none" });
  assert.deepEqual(moveOffer(null, team, true), { kind: "none" });
  assert.deepEqual(moveOffer({ personal: true }, null, false), { kind: "no_workspace" });
  assert.deepEqual(moveOffer({ personal: true }, team, false), { kind: "not_admin", workspace: "Acme" });
  assert.deepEqual(moveOffer({ personal: true }, team, true), { kind: "offer", workspace: "Acme", teamId: 7 });
});
