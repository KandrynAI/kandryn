/**
 * Who may read a project, and what they may do there (TA-1). Pure: no database,
 * so every combination is a unit test.
 *
 * The read rule is the Jira panel's (`jiraExt/issueView.ts`), now the one rule:
 *   - a SHARED project (visibility 'team' with a workspace) is readable by a
 *     member of THAT project's workspace, whatever workspace they last joined;
 *   - a project that is not shared is readable by its creator and nobody else.
 * The role comes from membership of the project's own workspace, never from
 * `req.teamId` (the caller's active workspace), so a person in two workspaces
 * reads both and an admin of one is never an admin of the other.
 *
 * A caller who fails the read rule is told "not found", exactly as for a
 * project that does not exist: existence in another workspace is not revealed.
 *
 * The capabilities say what the server will actually accept from this caller
 * TODAY. TA-1 opens reads only, so each one mirrors the write route's existing
 * check exactly, including where that check still reads the active workspace
 * (`canAdminister`). The page shows a control only when its capability is
 * true, so a member never sees a button the server would refuse. Later PRs
 * move a write rule and its capability together.
 */
import { canAdminister } from "./resourceAdmin.js";

export type ProjectRole = "admin" | "member" | "creator";

/** The parts of a project row the read rule looks at. */
export interface AccessProject {
  userId: string;
  teamId: number | null;
  visibility: string | null;
}

export interface ProjectAccessDecision {
  /** The caller's role on this project: their role in its workspace, or 'creator' on a project that is not shared. */
  role: ProjectRole;
  /** Whether the caller created the project (`projects.user_id`). */
  isCreator: boolean;
  /** Whether the project is shared with its workspace. */
  shared: boolean;
}

/** Shared means visible to its workspace: visibility 'team' AND a workspace to be visible to. */
export function isShared(project: Pick<AccessProject, "teamId" | "visibility">): boolean {
  return project.visibility === "team" && project.teamId != null;
}

/**
 * The read rule. `memberRole` is the caller's row in `team_members` for the
 * PROJECT's workspace (null when they are not a member of it).
 */
export function decideProjectAccess(
  project: AccessProject,
  userId: string,
  memberRole: string | null,
): ProjectAccessDecision | null {
  const isCreator = project.userId === userId;
  if (isShared(project)) {
    if (memberRole !== "admin" && memberRole !== "member") return null;
    return { role: memberRole, isCreator, shared: true };
  }
  return isCreator ? { role: "creator", isCreator: true, shared: false } : null;
}

/** The caller as the existing write routes see them: their ACTIVE workspace and role. */
export interface ActiveActor {
  userId: string;
  teamId: number | null;
  teamRole: string | null;
}

/**
 * What the caller may do on this project, from the checks the write routes
 * make today. Each line names its route so a later PR changes both together.
 */
export interface ProjectCapabilities {
  /** POST /projects/:id/sync — `projects.user_id = caller`. */
  sync: boolean;
  /** POST /projects/:id/work-items — `projects.user_id = caller`. */
  createWorkItem: boolean;
  /**
   * Run, schedule, break down, edit, push to the tracker, run-order check:
   * every work-item route filters `tasks.user_id = caller`, and only the
   * creator can sync or create items today, so that is the creator.
   */
  actOnWorkItems: boolean;
  /** PATCH and DELETE /projects/:id, GET /projects/:id/jira-fields — creator or `canAdminister`. */
  editProject: boolean;
  /** POST /repositories with this project — `projects.user_id = caller`. */
  connectRepository: boolean;
}

export function projectCapabilities(
  project: AccessProject,
  access: Pick<ProjectAccessDecision, "isCreator">,
  actor: ActiveActor,
): ProjectCapabilities {
  const creator = access.isCreator;
  const administers = creator || canAdminister(actor, { ownerUserId: project.userId, teamId: project.teamId });
  return {
    sync: creator,
    createWorkItem: creator,
    actOnWorkItems: creator,
    editProject: administers,
    connectRepository: creator,
  };
}

/**
 * What the caller may do on one run, mirroring the run routes. Every action
 * on a run today checks `runs.user_id = caller` (execute, cancel, commit,
 * review, security, runbook, remediation, tests, mockup, behavior table, plan
 * revise and regenerate). Deciding a parked plan is wider under segregation of
 * duties: `runService.reviewContext` lets an admin of the project's team
 * (by the active workspace, as today) decide, but never the person who
 * triggered the run. The security override keeps its own `policy`.
 */
export interface RunCapabilities {
  act: boolean;
  decidePlan: boolean;
  /**
   * Start a new run on the run's work item (Re-run, Re-run with fixes):
   * POST /work-items/:id/runs filters `tasks.user_id = caller`, which is not
   * always the run's owner.
   */
  rerun: boolean;
}

export function runCapabilities(
  run: { userId: string; runByUserId: string | null },
  project: { teamId: number | null; requireSecondApprover: boolean } | null,
  actor: ActiveActor,
  workItemUserId: string | null = null,
): RunCapabilities {
  const isOwner = run.userId === actor.userId;
  const requireSecond = project?.requireSecondApprover ?? false;
  const isTeamAdmin = canAdminister(actor, { ownerUserId: run.userId, teamId: project?.teamId ?? null });
  const triggeredBy = run.runByUserId ?? run.userId;
  const decidePlan = requireSecond ? (isOwner || isTeamAdmin) && triggeredBy !== actor.userId : isOwner;
  return { act: isOwner, decidePlan, rerun: workItemUserId != null && workItemUserId === actor.userId };
}

/**
 * What the caller may do on one repository, mirroring the repository routes.
 * PATCH, DELETE, verify, graph upload and stack detection filter
 * `repositories.user_id = caller`; the graph rebuild is `canAdminister` on the
 * owning project (by the active workspace, as today). Scans keep their own
 * `canScan` flags.
 */
export interface RepositoryCapabilities {
  edit: boolean;
  rebuildGraph: boolean;
}

export function repositoryCapabilities(
  repo: { userId: string },
  project: { userId: string; teamId: number | null } | null,
  actor: ActiveActor,
): RepositoryCapabilities {
  return {
    edit: repo.userId === actor.userId,
    rebuildGraph: canAdminister(actor, { ownerUserId: project?.userId ?? repo.userId, teamId: project?.teamId ?? null }),
  };
}
