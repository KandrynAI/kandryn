import { test } from "node:test";
import assert from "node:assert/strict";
import { administersProject, decideProjectAccess, projectCapabilities, repositoryCapabilities, runCapabilities, worksOnProject, inDefaultReportView } from "./accessCore.js";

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
    actOnWorkItems: true,
    editProject: false,
    connectRepository: false,
  });
  // The creator who is a member runs items like any member (TA-5), and no
  // longer sets the project's settings.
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
    actOnWorkItems: true,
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

test("run capabilities mirror the run routes (TA-5)", () => {
  const run = { userId: "starter", runByUserId: "starter" };
  const project = { teamId: A, requireSecondApprover: false };
  const p = shared("creator");
  const asMember = (id: string) => decideProjectAccess(p, id, "member")!;
  const asAdmin = (id: string) => decideProjectAccess(p, id, "admin")!;
  const all = { act: true, decidePlan: true, rerun: true, cancel: true };
  // The starter does everything on their run.
  assert.deepEqual(runCapabilities(run, project, { userId: "starter", teamId: A, teamRole: "member" }, asMember("starter")), all);
  // Another member does the delivery work, decides the plan with no second
  // approver, and may not cancel.
  assert.deepEqual(runCapabilities(run, project, { userId: "mem", teamId: A, teamRole: "member" }, asMember("mem")), { ...all, cancel: false });
  // An admin of the project may cancel.
  assert.deepEqual(runCapabilities(run, project, { userId: "adm", teamId: A, teamRole: "admin" }, asAdmin("adm")), all);
  // With a second approver required, unchanged: an admin of the project's
  // team may decide, the starter may not, and a plain member may not.
  const sod = { teamId: A, requireSecondApprover: true };
  assert.equal(runCapabilities(run, sod, { userId: "adm", teamId: A, teamRole: "admin" }, asAdmin("adm")).decidePlan, true);
  assert.equal(runCapabilities(run, sod, { userId: "starter", teamId: A, teamRole: "admin" }, asAdmin("starter")).decidePlan, false);
  assert.equal(runCapabilities(run, sod, { userId: "mem", teamId: A, teamRole: "member" }, asMember("mem")).decidePlan, false);
  // An admin whose ACTIVE workspace is another one: refused, as before TA-5.
  assert.equal(runCapabilities(run, sod, { userId: "adm", teamId: B, teamRole: "admin" }, asAdmin("adm")).decidePlan, false);
  // A project that is not shared: its creator, for everything.
  const own = decideProjectAccess(personal("starter", A), "starter", null)!;
  assert.deepEqual(runCapabilities(run, null, { userId: "starter", teamId: null, teamRole: null }, own), all);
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

test("a report's default view: the active workspace's shared projects and the caller's own unshared ones (TA-6)", () => {
  const sharedA = { userId: "creator", teamId: 1, visibility: "team" };
  const sharedB = { userId: "creator", teamId: 2, visibility: "team" };
  const mineUnshared = { userId: "me", teamId: 1, visibility: "private" };
  const theirsUnshared = { userId: "other", teamId: 1, visibility: "private" };
  assert.equal(inDefaultReportView(sharedA, "me", 1), true);
  // A second workspace is never added into the same figure.
  assert.equal(inDefaultReportView(sharedB, "me", 1), false);
  assert.equal(inDefaultReportView(sharedB, "me", 2), true);
  assert.equal(inDefaultReportView(mineUnshared, "me", 1), true);
  assert.equal(inDefaultReportView(mineUnshared, "me", null), true);
  // Someone else's unshared project is theirs alone, even inside my workspace.
  assert.equal(inDefaultReportView(theirsUnshared, "me", 1), false);
});
