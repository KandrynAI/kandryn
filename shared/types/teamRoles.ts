/**
 * Roles and permissions in plain words (TA-8, item i): what a member of a
 * workspace can do, what an admin can do, and what nobody can do.
 *
 * Pure data, shared by the help guide (which renders it as a table) and the
 * server test that holds it to the capability rules
 * (artifacts/api-server/src/services/teamRoles.test.ts). Each row's `rule` is
 * checked against the function the routes use, so a change to a rule fails
 * that test until this table, and therefore the guide, says the same.
 *
 * Everything here is about SHARED projects, the ones in a workspace. A
 * personal project (one from before workspaces) is its creator's alone.
 */

/** "own": only for what the person started themselves. */
export type RoleAnswer = "yes" | "no" | "own";

export interface RoleRule {
  /** The capability rule this row is checked against. */
  rule: string;
  action: string;
  member: RoleAnswer;
  admin: RoleAnswer;
}

export const ROLE_RULES: readonly RoleRule[] = [
  { rule: "read", action: "Open the workspace's projects: boards, runs, repositories and reports", member: "yes", admin: "yes" },
  { rule: "sync", action: "Sync work items from the tracker", member: "yes", admin: "yes" },
  { rule: "createWorkItem", action: "Create work items", member: "yes", admin: "yes" },
  { rule: "editWorkItems", action: "Edit, close and break down work items, and push them to the tracker", member: "yes", admin: "yes" },
  { rule: "actOnWorkItems", action: "Run or schedule the agents on a work item", member: "yes", admin: "yes" },
  { rule: "runAct", action: "Commit a suggestion, and start the review, security scan, tests and runbook on a run", member: "yes", admin: "yes" },
  { rule: "decidePlan", action: "Approve or reject a plan parked for review, when the project does not require a second approver", member: "yes", admin: "yes" },
  { rule: "decidePlanSecond", action: "Approve or reject a parked plan when the project requires a second approver", member: "no", admin: "yes" },
  { rule: "cancel", action: "Cancel a run", member: "own", admin: "yes" },
  { rule: "editProject", action: "Change a project's settings, documents and UI style, or delete the project", member: "no", admin: "yes" },
  { rule: "connectRepository", action: "Connect, change or re-index a project's repository", member: "no", admin: "yes" },
  { rule: "workspaceAdmin", action: "Invite people, change roles, connect the workspace's credentials and override a blocked security gate", member: "no", admin: "yes" },
];

export interface NobodyRule {
  rule: string;
  action: string;
}

/** What nobody can do, admins included. */
export const NOBODY_RULES: readonly NobodyRule[] = [
  { rule: "otherWorkspace", action: "Open, change or count anything in a workspace they do not belong to" },
  { rule: "othersPersonal", action: "Open someone else's personal project" },
  { rule: "selfApprove", action: "Approve a plan on a run they started when the project requires a second approver" },
  { rule: "lastAdmin", action: "Remove or demote the last admin of a workspace" },
];

/** A cell as the guide prints it. */
export function roleAnswerWords(answer: RoleAnswer): string {
  return answer === "yes" ? "Yes" : answer === "no" ? "No" : "Only runs they started";
}
