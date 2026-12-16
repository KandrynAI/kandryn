/**
 * The roles table in the help guide (shared/types/teamRoles.ts) against the
 * capability rules the routes use (TA-8, item i). A rule that changes without
 * the table, or a row with no rule behind it, fails here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NOBODY_RULES,
  ROLE_RULES,
  type RoleAnswer,
} from "../../../../shared/types/teamRoles.js";
import {
  decideProjectAccess,
  decidesPlan,
  projectCapabilities,
  runCapabilities,
  repositoryCapabilities,
} from "./accessCore.js";
import { canAdminister } from "./resourceAdmin.js";
import { memberChangeRefusal } from "./memberAdminCore.js";

const TEAM = 7;
const SHARED = { userId: "creator", teamId: TEAM, visibility: "team" };
type Role = "member" | "admin";

function access(role: Role) {
  const a = decideProjectAccess(SHARED, `${role}-user`, role);
  assert.ok(a, "a member of the project's workspace reads it");
  return a;
}
function actor(role: Role) {
  return { userId: `${role}-user`, teamId: TEAM, teamRole: role };
}
const someoneElsesRun = { userId: "starter", runByUserId: "starter" };
const ownRun = (role: Role) => ({ userId: `${role}-user`, runByUserId: `${role}-user` });

/** Each rule, for each role: what the code answers today. */
const CHECKS: Record<string, (role: Role) => RoleAnswer> = {
  read: (role) => (decideProjectAccess(SHARED, `${role}-user`, role) ? "yes" : "no"),
  sync: (role) => (projectCapabilities(access(role)).sync ? "yes" : "no"),
  createWorkItem: (role) => (projectCapabilities(access(role)).createWorkItem ? "yes" : "no"),
  editWorkItems: (role) => (projectCapabilities(access(role)).editWorkItems ? "yes" : "no"),
  actOnWorkItems: (role) => (projectCapabilities(access(role)).actOnWorkItems ? "yes" : "no"),
  runAct: (role) =>
    runCapabilities(someoneElsesRun, { teamId: TEAM, requireSecondApprover: false }, actor(role), access(role)).act ? "yes" : "no",
  decidePlan: (role) =>
    runCapabilities(someoneElsesRun, { teamId: TEAM, requireSecondApprover: false }, actor(role), access(role)).decidePlan
      ? "yes"
      : "no",
  decidePlanSecond: (role) =>
    runCapabilities(someoneElsesRun, { teamId: TEAM, requireSecondApprover: true }, actor(role), access(role)).decidePlan
      ? "yes"
      : "no",
  cancel: (role) => {
    const project = { teamId: TEAM, requireSecondApprover: false };
    const others = runCapabilities(someoneElsesRun, project, actor(role), access(role)).cancel;
    const own = runCapabilities(ownRun(role), project, actor(role), access(role)).cancel;
    return others ? "yes" : own ? "own" : "no";
  },
  editProject: (role) => (projectCapabilities(access(role)).editProject ? "yes" : "no"),
  connectRepository: (role) =>
    projectCapabilities(access(role)).connectRepository && repositoryCapabilities({ userId: "creator" }, access(role), `${role}-user`).edit
      ? "yes"
      : "no",
  workspaceAdmin: (role) => (canAdminister(actor(role), { ownerUserId: "creator", teamId: TEAM }) ? "yes" : "no"),
};

/** Each "nobody" rule: true when the code refuses everyone, admins included. */
const NOBODY_CHECKS: Record<string, () => boolean> = {
  otherWorkspace: () =>
    decideProjectAccess({ userId: "creator", teamId: 99, visibility: "team" }, "admin-user", null) === null &&
    !canAdminister(actor("admin"), { ownerUserId: "creator", teamId: 99 }),
  othersPersonal: () => decideProjectAccess({ userId: "creator", teamId: TEAM, visibility: "private" }, "admin-user", "admin") === null,
  selfApprove: () => {
    const run = ownRun("admin");
    const project = { teamId: TEAM, requireSecondApprover: true };
    const plan = decidesPlan(run, project, actor("admin"), true);
    return plan.requireSecond && !runCapabilities(run, project, actor("admin"), access("admin")).decidePlan;
  },
  lastAdmin: () =>
    memberChangeRefusal([{ userId: "a", role: "admin" }, { userId: "m", role: "member" }], "a", null) === "last_admin" &&
    memberChangeRefusal([{ userId: "a", role: "admin" }], "a", "member") === "last_admin",
};

test("every row of the roles table matches the capability rule behind it", () => {
  for (const row of ROLE_RULES) {
    const check = CHECKS[row.rule];
    assert.ok(check, `no capability rule checks the row "${row.action}"`);
    assert.equal(check("member"), row.member, `member: "${row.action}"`);
    assert.equal(check("admin"), row.admin, `admin: "${row.action}"`);
  }
});

test("every checked rule has a row, so nothing the code allows is missing from the guide", () => {
  const rows = new Set(ROLE_RULES.map((r) => r.rule));
  for (const rule of Object.keys(CHECKS)) assert.ok(rows.has(rule), `rule ${rule} has no row in the roles table`);
});

test("what nobody can do is refused to everyone, admins included", () => {
  for (const row of NOBODY_RULES) {
    const check = NOBODY_CHECKS[row.rule];
    assert.ok(check, `no rule checks "${row.action}"`);
    assert.equal(check(), true, row.action);
  }
  assert.equal(NOBODY_RULES.length, Object.keys(NOBODY_CHECKS).length);
});
