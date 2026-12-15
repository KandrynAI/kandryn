import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONNECTIONS,
  credentialScope,
  isComplete,
  isConnectionName,
  missingConnection,
  trackerConnection,
  type CredentialKind,
} from "./projectCredentialsCore.js";

const shared = { id: 1, userId: "creator", teamId: 7, visibility: "team", plmProvider: "jira" };
const personal = { id: 2, userId: "creator", teamId: null, visibility: "personal", plmProvider: "jira" };

test("a shared project uses its own workspace, whoever created it", () => {
  assert.deepEqual(credentialScope(shared), { type: "workspace", teamId: 7 });
});

test("a project that is not shared uses its creator's own connections", () => {
  assert.deepEqual(credentialScope(personal), { type: "personal", userId: "creator" });
  // A team id without the team visibility is not shared (accessCore.isShared).
  assert.deepEqual(credentialScope({ ...shared, visibility: "personal" }), { type: "personal", userId: "creator" });
  assert.deepEqual(credentialScope({ ...shared, teamId: null }), { type: "personal", userId: "creator" });
});

test("a missing workspace connection tells a member to ask and an admin where to connect", () => {
  const kinds: CredentialKind[] = ["model", "repository", "tracker", "documentation"];
  for (const kind of kinds) {
    const member = missingConnection(kind, { type: "workspace", teamId: 7 }, false);
    const admin = missingConnection(kind, { type: "workspace", teamId: 7 }, true);
    assert.equal(member.code, `workspace_${kind}_missing`);
    assert.equal(admin.code, `workspace_${kind}_missing_admin`);
    assert.match(member.action, /admin/i, `${kind}: the member is pointed at an admin`);
    assert.match(admin.action, /Settings/, `${kind}: the admin is told where`);
    assert.notEqual(member.sentence + member.action, admin.sentence + admin.action);
  }
});

test("a missing personal connection has its own wording", () => {
  assert.equal(missingConnection("model", { type: "personal", userId: "u" }, true).code, "personal_connection_missing");
});

test("a connection is complete only when every field is present and not blank", () => {
  assert.equal(isComplete({ A: "x", B: "y" }, ["A", "B"]), true);
  assert.equal(isComplete({ A: "x" }, ["A", "B"]), false);
  assert.equal(isComplete({ A: "x", B: "   " }, ["A", "B"]), false);
  assert.equal(isComplete({}, []), true);
});

test("the tracker connection follows the project's binding", () => {
  assert.equal(trackerConnection("azure-devops"), "azure_devops");
  assert.equal(trackerConnection("jira"), "jira");
  assert.equal(trackerConnection(null), "jira");
});

test("connection names are a closed list", () => {
  assert.equal(CONNECTIONS.length, 8);
  assert.equal(isConnectionName("github"), true);
  assert.equal(isConnectionName("GITHUB_TOKEN"), false);
  assert.equal(isConnectionName(undefined), false);
});
