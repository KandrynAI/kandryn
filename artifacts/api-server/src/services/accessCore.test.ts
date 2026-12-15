import { test } from "node:test";
import assert from "node:assert/strict";
import { administersProject, decideProjectAccess, projectCapabilities, repositoryCapabilities, runCapabilities, worksOnProject } from "./accessCore.js";

/**
 * The shared read rule (TA-1). Every combination of visibility, workspace and
 * membership is listed once, so a change to who may read is a visible diff.
 */

const A = 1;
const B = 2;
const shared = (owner: string, teamId = A) => ({ userId: owner, teamId, visibility: "team" });
const personal = (owner: string, teamId: number | null = null) => ({ userId: owner, teamId, visibility: "personal" });

test("read rule: every combination", () => {
  const cases: Array<[string, ReturnType<typeof decideProjectAccess>]> = [
    // A shared project: a member of ITS workspace reads it, with their role there.
    ["member of the project's workspace", decideProjectAccess(shared("creator"), "mem", "member")],
    ["admin of the project's workspace", decideProjectAccess(shared("creator"), "adm", "admin")],
    ["creator, still a member", decideProjectAccess(shared("creator"), "creator", "admin")],
    // Not a member of the project's workspace: nothing, whoever they are.
    ["not a member (an admin elsewhere counts for nothing)", decideProjectAccess(shared("creator"), "stranger", null)],
    ["creator who left the workspace", decideProjectAccess(shared("creator"), "creator", null)],
    ["an unknown role", decideProjectAccess(shared("creator"), "x", "owner")],
    // Not shared: the creator alone.
    ["personal, creator", decideProjectAccess(personal("creator"), "creator", null)],
    ["personal, anyone else", decideProjectAccess(personal("creator"), "mem", null)],
    ["personal inside a workspace, a member of it", decideProjectAccess(personal("creator", A), "mem", "admin")],
    ["personal inside a workspace, creator", decideProjectAccess(personal("creator", A), "creator", "member")],
    // visibility 'team' with no workspace is not shared.
    ["team visibility, no workspace, creator", decideProjectAccess({ userId: "creator", teamId: null, visibility: "team" }, "creator", null)],
    ["team visibility, no workspace, anyone else", decideProjectAccess({ userId: "creator", teamId: null, visibility: "team" }, "mem", null)],
  ];
  assert.deepEqual(Object.fromEntries(cases), {
    "member of the project's workspace": { role: "member", isCreator: false, shared: true },
    "admin of the project's workspace": { role: "admin", isCreator: false, shared: true },
    "creator, still a member": { role: "admin", isCreator: true, shared: true },
    "not a member (an admin elsewhere counts for nothing)": null,
    "creator who left the workspace": null,
    "an unknown role": null,
    "personal, creator": { role: "creator", isCreator: true, shared: false },
    "personal, anyone else": null,
    "personal inside a workspace, a member of it": null,
    "personal inside a workspace, creator": { role: "creator", isCreator: true, shared: false },
    "team visibility, no workspace, creator": { role: "creator", isCreator: true, shared: false },
    "team visibility, no workspace, anyone else": null,
  });
});

test("the role comes from the project's workspace, never the active one", () => {
  // A person whose active workspace is B reads A's project as A's member.
  const access = decideProjectAccess(shared("creator", A), "both", "member");
  assert.deepEqual(access, { role: "member", isCreator: false, shared: true });
});

test("capabilities: delivery work is every member's, settings an admin's (TA-3, TA-4)", () => {
  const project = shared("creator");
  const member = decideProjectAccess(project, "mem", "member")!;
  assert.deepEqual(projectCapabilities(member), {
    sync: true,
    createWorkItem: true,
    editWorkItems: true,
    actOnWorkItems: false,
    editProject: false,
    connectRepository: false,
  });
  // The creator who is a member keeps running their items until TA-5, and
  // no longer sets the project's settings.
  const creator = decideProjectAccess(project, "creator", "member")!;
  assert.deepEqual(projectCapabilities(creator), {
    sync: true,
    createWorkItem: true,
    editWorkItems: true,
    actOnWorkItems: true,
    editProject: false,
    connectRepository: false,
  });
  // An admin of the project's workspace does both, whatever workspace is
  // active: the role passed in is the one in the PROJECT's workspace.
  const admin = decideProjectAccess(project, "adm", "admin")!;
  assert.deepEqual(projectCapabilities(admin), {
    sync: true,
    createWorkItem: true,
    editWorkItems: true,
    actOnWorkItems: false,
    editProject: true,
    connectRepository: true,
  });
  // A project that is not shared: its creator, for everything.
  const own = decideProjectAccess(personal("creator", A), "creator", null)!;
  assert.equal(projectCapabilities(own).editProject, true);
  assert.equal(projectCapabilities(own).editWorkItems, true);
  assert.equal(administersProject(own), true);
  assert.equal(administersProject(member), false);
});

test("delivery work: members and admins of the project's workspace, or the creator of an unshared one", () => {
  assert.equal(worksOnProject({ shared: true, role: "member", isCreator: false }), true);
  assert.equal(worksOnProject({ shared: true, role: "admin", isCreator: false }), true);
  assert.equal(worksOnProject({ shared: false, role: "creator", isCreator: true }), true);
  assert.equal(worksOnProject({ shared: false, role: "creator", isCreator: false }), false);
});

test("run capabilities mirror the run routes", () => {
  const run = { userId: "starter", runByUserId: "starter" };
  const project = { teamId: A, requireSecondApprover: false };
  assert.deepEqual(runCapabilities(run, project, { userId: "starter", teamId: A, teamRole: "member" }), { act: true, decidePlan: true, rerun: false });
  assert.deepEqual(runCapabilities(run, project, { userId: "mem", teamId: A, teamRole: "member" }), { act: false, decidePlan: false, rerun: false });
  // Without a second approver an admin may not decide someone else's plan.
  assert.deepEqual(runCapabilities(run, project, { userId: "adm", teamId: A, teamRole: "admin" }), { act: false, decidePlan: false, rerun: false });
  // With one, an admin of the project's workspace may, and the starter may not.
  const sod = { teamId: A, requireSecondApprover: true };
  assert.deepEqual(runCapabilities(run, sod, { userId: "adm", teamId: A, teamRole: "admin" }), { act: false, decidePlan: true, rerun: false });
  assert.deepEqual(runCapabilities(run, sod, { userId: "starter", teamId: A, teamRole: "admin" }), { act: true, decidePlan: false, rerun: false });
  assert.deepEqual(runCapabilities(run, sod, { userId: "adm", teamId: B, teamRole: "admin" }), { act: false, decidePlan: false, rerun: false });
  // Re-run follows the work item's owner, which can differ from the run's.
  const actor = { userId: "itemOwner", teamId: A, teamRole: "member" };
  assert.equal(runCapabilities(run, project, actor, "itemOwner").rerun, true);
  assert.equal(runCapabilities(run, project, actor, "someoneElse").rerun, false);
  assert.equal(runCapabilities(run, project, actor, null).rerun, false);
});

test("repository capabilities follow the owning project's admins (TA-3)", () => {
  const project = shared("creator");
  const member = decideProjectAccess(project, "mem", "member")!;
  const creator = decideProjectAccess(project, "creator", "member")!;
  const admin = decideProjectAccess(project, "adm", "admin")!;
  assert.deepEqual(repositoryCapabilities({ userId: "creator" }, member, "mem"), { edit: false, rebuildGraph: false });
  assert.deepEqual(repositoryCapabilities({ userId: "creator" }, creator, "creator"), { edit: false, rebuildGraph: false });
  assert.deepEqual(repositoryCapabilities({ userId: "creator" }, admin, "adm"), { edit: true, rebuildGraph: true });
  // A legacy repository with no project: its connector.
  assert.deepEqual(repositoryCapabilities({ userId: "creator" }, null, "creator"), { edit: true, rebuildGraph: true });
  assert.deepEqual(repositoryCapabilities({ userId: "creator" }, null, "adm"), { edit: false, rebuildGraph: false });
});
