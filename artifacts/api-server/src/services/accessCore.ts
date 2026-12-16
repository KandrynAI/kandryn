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
 * The workspace that governs a project (TA-8): its own when it is shared, and
 * none when it is not, even if the row carries a workspace id. A personal
 * project is judged as personal everywhere: by its creator alone, never by a
 * workspace role, in the scan, override and plan rules as in the read rule.
 */
export function governingTeamId(project: Pick<AccessProject, "teamId" | "visibility">): number | null {
  return isShared(project) ? project.teamId : null;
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

/**
 * Who may change this project's settings (TA-3): an admin of its workspace
 * when it is shared, its creator when it is not. Members set nothing.
 */
export function administersProject(access: Pick<ProjectAccessDecision, "shared" | "role" | "isCreator">): boolean {
  return access.shared ? access.role === "admin" : access.isCreator;
}

/**
 * Who does the project's daily delivery work (TA-4): sync, create, edit,
 * close, break down and push work items. Every member of a shared project's
 * workspace, admins included; the creator of a project that is not shared.
 * That is exactly who may read it, so a caller with an access decision passes;
 * the function exists so the rule has one name and one test.
 */
export function worksOnProject(access: Pick<ProjectAccessDecision, "shared" | "role" | "isCreator">): boolean {
  return access.shared ? access.role === "admin" || access.role === "member" : access.isCreator;
}

/**
 * What a report covers when no project is chosen (TA-6), out of the projects
 * the caller can already read: the shared projects of their active workspace,
 * and their own projects that are not shared. A person in two workspaces never
 * gets one figure that adds the two together; the other workspace's projects
 * are still in reach by choosing one, under the read rule.
 */
export function inDefaultReportView(
  project: Pick<AccessProject, "teamId" | "visibility" | "userId">,
  userId: string,
  activeTeamId: number | null,
): boolean {
  return isShared(project) ? project.teamId === activeTeamId : project.userId === userId;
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
  /** POST /projects/:id/sync — anyone who works on the project (TA-4). */
  sync: boolean;
  /** POST /projects/:id/work-items — anyone who works on the project (TA-4). */
  createWorkItem: boolean;
  /**
   * Edit, close, break down and push a work item to the tracker: anyone who
   * works on the project (TA-4), `worksOnProject`.
   */
  editWorkItems: boolean;
  /**
   * Run, schedule, retry and the run-order check before a run: anyone who
   * works on the project (TA-5), `worksOnProject`.
   */
  actOnWorkItems: boolean;
  /**
   * Project settings (TA-3): PATCH and DELETE /projects/:id, jira-fields,
   * knowledge, UI style, domain extraction. `administersProject`.
   */
  editProject: boolean;
  /** POST /repositories with this project, and the repository settings (TA-3). `administersProject`. */
  connectRepository: boolean;
}

export function projectCapabilities(
  access: Pick<ProjectAccessDecision, "isCreator" | "shared" | "role">,
): ProjectCapabilities {
  const creator = access.isCreator;
  const administers = administersProject(access);
  const works = worksOnProject(access);
  return {
    sync: works,
    createWorkItem: works,
    editWorkItems: works,
    actOnWorkItems: works,
    editProject: administers,
    connectRepository: administers,
  };
}

/**
 * What the caller may do on one run (TA-5), mirroring the run routes.
 *
 * - `act`: the delivery work on the run (execute, regenerate, edit a plan
 *   that is not parked, commit, review, security scan, tests, runbook,
 *   previews, remediation). Anyone who works on the project, `worksOnProject`.
 * - `decidePlan`: approve, reject, or edit-then-approve a parked plan. With
 *   the project's second approver rule off, anyone who works on the project.
 *   With it on, unchanged from before TA-5: the run owner or an admin of the
 *   project's team (`canAdminister`, by the active workspace as before), and
 *   never the person who triggered the run.
 * - `rerun`: start a new run on the run's work item: anyone who works on it.
 * - `cancel`: the person who started the run, or an admin of the project
 *   (`administersProject`).
 * The security override keeps its own `policy` (aegisOverrideService).
 */
export interface RunCapabilities {
  act: boolean;
  decidePlan: boolean;
  rerun: boolean;
  cancel: boolean;
}

/** Who started a run: `run_by_user_id`, or the owner on runs from before 0032. */
export function runStarter(run: { userId: string; runByUserId: string | null }): string {
  return run.runByUserId ?? run.userId;
}

/** The second approver rule and the base rule for deciding a parked plan. */
export function decidesPlan(
  run: { userId: string; runByUserId: string | null },
  project: { teamId: number | null; requireSecondApprover: boolean } | null,
  actor: ActiveActor,
  works: boolean,
): { authorized: boolean; requireSecond: boolean; triggeredBy: string } {
  const requireSecond = project?.requireSecondApprover ?? false;
  const isOwner = run.userId === actor.userId;
  const isTeamAdmin = canAdminister(actor, { ownerUserId: run.userId, teamId: project?.teamId ?? null });
  return {
    authorized: requireSecond ? isOwner || isTeamAdmin : works,
    requireSecond,
    triggeredBy: runStarter(run),
  };
}

/** Cancel (brief 3c): the starter, or whoever administers the project. */
export function cancelsRun(
  run: { userId: string; runByUserId: string | null },
  access: Pick<ProjectAccessDecision, "isCreator" | "shared" | "role">,
  userId: string,
): boolean {
  return runStarter(run) === userId || administersProject(access);
}

export function runCapabilities(
  run: { userId: string; runByUserId: string | null },
  project: { teamId: number | null; requireSecondApprover: boolean } | null,
  actor: ActiveActor,
  access: Pick<ProjectAccessDecision, "isCreator" | "shared" | "role">,
): RunCapabilities {
  const works = worksOnProject(access);
  const plan = decidesPlan(run, project, actor, works);
  const decidePlan = works && plan.authorized && (!plan.requireSecond || plan.triggeredBy !== actor.userId);
  return { act: works, decidePlan, rerun: works, cancel: works && cancelsRun(run, access, actor.userId) };
}

/**
 * What the caller may do on one repository (TA-3): its settings (PATCH,
 * DELETE, verify, graph upload, stack detection, graph rebuild) are the
 * project's settings, so `administersProject` on the owning project. A legacy
 * repository with no project is its connector's alone. Scans keep their own
 * `canScan` flags.
 */
export interface RepositoryCapabilities {
  edit: boolean;
  rebuildGraph: boolean;
}

export function repositoryCapabilities(
  repo: { userId: string },
  access: Pick<ProjectAccessDecision, "isCreator" | "shared" | "role"> | null,
  userId: string,
): RepositoryCapabilities {
  const administers = access ? administersProject(access) : repo.userId === userId;
  return { edit: administers, rebuildGraph: administers };
}
