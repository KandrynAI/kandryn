import { test } from "node:test";
import assert from "node:assert/strict";
import { connectionView, missingCount, moveConfirmText } from "./workspaceConnections.ts";
import type { WorkspaceConnection } from "../services/api.ts";

const conn = (over: Partial<WorkspaceConnection> = {}): WorkspaceConnection => ({
  connection: "github",
  kind: "repository",
  label: "Repository access",
  present: false,
  providedByKandryn: false,
  neededBy: 0,
  canMoveOwn: false,
  ...over,
});

test("a connected connection reads Connected, and never offers a move", () => {
  const v = connectionView(conn({ present: true, neededBy: 2, canMoveOwn: true }));
  assert.equal(v.status, "Connected");
  assert.equal(v.tone, "ok");
  assert.equal(v.detail, "Used by 2 projects.");
  assert.equal(v.offerMove, false);
});

test("agents provided by Kandryn say so", () => {
  const v = connectionView(conn({ connection: "anthropic", kind: "model", present: true, providedByKandryn: true, neededBy: 1 }));
  assert.equal(v.status, "Provided by Kandryn");
  assert.equal(v.detail, "Used by 1 project.");
});

test("a connection a project needs is Missing, amber, and offers a move only when the admin holds one", () => {
  const v = connectionView(conn({ neededBy: 3 }));
  assert.equal(v.status, "Missing");
  assert.equal(v.tone, "missing");
  assert.match(v.detail, /Needed by 3 projects/);
  assert.equal(v.offerMove, false);
  assert.equal(connectionView(conn({ neededBy: 3, canMoveOwn: true })).offerMove, true);
});

test("nothing needs it: quiet, not a warning", () => {
  assert.equal(connectionView(conn()).tone, "quiet");
  const docs = connectionView(conn({ connection: "notion", kind: "documentation", label: "Notion", neededBy: null }));
  assert.equal(docs.status, "Not connected");
  assert.match(docs.detail, /Optional/);
});

test("the heading counts only what a project needs", () => {
  assert.equal(missingCount([conn({ neededBy: 1 }), conn({ neededBy: 0 }), conn({ neededBy: 2, present: true }), conn({ neededBy: null })]), 1);
});

test("the copy names the connection, says the personal copy stays, and has no em dash", () => {
  const t = moveConfirmText(conn());
  assert.match(t, /Repository access/);
  assert.match(t, /Your own copy stays/);
  for (const s of [t, ...[conn({ neededBy: 2 }), conn(), conn({ present: true, neededBy: null })].flatMap((c) => [connectionView(c).status, connectionView(c).detail])]) {
    assert.ok(!s.includes("—"), s);
  }
});
