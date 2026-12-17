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

import { workspaceEditionLabel } from "./workspaceView.ts";

test("a VistA workspace is labelled; Standard, missing and unknown editions show nothing", () => {
  assert.equal(workspaceEditionLabel("vista"), "VistA edition");
  assert.equal(workspaceEditionLabel("standard"), null);
  assert.equal(workspaceEditionLabel(undefined), null);
  assert.equal(workspaceEditionLabel("VISTA"), null);
  assert.equal(workspaceEditionLabel("m"), null);
});

test("switching workspaces carries nothing across: each workspace is labelled from its own edition", () => {
  const list = [
    { id: 1, name: "A", role: "admin", active: true, edition: "vista" },
    { id: 2, name: "B", role: "member", active: false, edition: "standard" },
  ];
  assert.deepEqual(list.map((w) => workspaceEditionLabel(w.edition)), ["VistA edition", null]);
});
