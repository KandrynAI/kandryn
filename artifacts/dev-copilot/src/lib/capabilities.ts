/**
 * What the server says the viewer may do (TA-1). The project, run and
 * repository reads carry a `capabilities` object built from the same rules the
 * write routes enforce, so a page shows no control the server would refuse.
 *
 * Anything missing reads as NOT allowed: an older response, a list row without
 * the field, or a failed load must never turn a button on.
 */

export interface ProjectCapabilities {
  sync: boolean;
  createWorkItem: boolean;
  /** Edit, close, break down and push items (TA-4): every member of a shared project's workspace. */
  editWorkItems: boolean;
  /** Run, schedule and retry (TA-5): every member of a shared project's workspace. */
  actOnWorkItems: boolean;
  editProject: boolean;
  connectRepository: boolean;
}

export interface RunCapabilities {
  /** The delivery work on the run (TA-5): every member of a shared project's workspace. */
  act: boolean;
  /** Approve or reject a parked plan, under the workspace's second-approver rule. */
  decidePlan: boolean;
  /** Start a new run on the run's work item. */
  rerun: boolean;
  /** Cancel the run: the person who started it, or a workspace admin (TA-5). */
  cancel: boolean;
}

/** The actions a person holds on a run while they do them (TA-5), from the server. */
export type RunAction = "commit" | "regenerate" | "review" | "security" | "tests" | "runbook";
export type RunBusy = Partial<Record<RunAction, { by: string; byMe: boolean; since: string } | null>>;

export interface RepositoryCapabilities {
  edit: boolean;
  rebuildGraph: boolean;
}

type Partialish<T> = { [K in keyof T]?: boolean | null } | null | undefined;

function readFlags<T extends { [K in keyof T]: boolean }>(keys: (keyof T)[], given: Partialish<T>): T {
  const out = {} as Record<keyof T, boolean>;
  for (const k of keys) out[k] = given?.[k] === true;
  return out as T;
}

export function projectCaps(p: { capabilities?: Partialish<ProjectCapabilities> } | null | undefined): ProjectCapabilities {
  return readFlags<ProjectCapabilities>(
    ["sync", "createWorkItem", "editWorkItems", "actOnWorkItems", "editProject", "connectRepository"],
    p?.capabilities,
  );
}

export function runCaps(detail: { capabilities?: Partialish<RunCapabilities> } | null | undefined): RunCapabilities {
  return readFlags<RunCapabilities>(["act", "decidePlan", "rerun", "cancel"], detail?.capabilities);
}

export function repoCaps(r: { capabilities?: Partialish<RepositoryCapabilities> } | null | undefined): RepositoryCapabilities {
  return readFlags<RepositoryCapabilities>(["edit", "rebuildGraph"], r?.capabilities);
}

/** The board's empty-state line: a viewer who cannot sync is not told to. */
export function emptyBoardMessage(caps: ProjectCapabilities): string {
  return caps.sync
    ? "No items. Click Sync to load your board."
    : "No items yet. The project owner loads the board from the tracker.";
}

/**
 * Who started a run row: run_by_user_id, or the owner on rows written before it.
 * An unknown viewer started nothing.
 */
export function startedRun(run: { userId: string; runByUserId?: string | null }, viewerId: string | null | undefined): boolean {
  const starter = run.runByUserId ?? run.userId;
  return viewerId != null && viewerId !== "" && starter === viewerId;
}

/**
 * A runs-list row carries no capabilities object. Cancelling is the starter's
 * or a workspace admin's (TA-5), the rule the cancel route enforces; the
 * project's `editProject` is exactly "administers this project".
 */
export function mayCancelRunRow(
  run: { userId: string; runByUserId?: string | null },
  viewerId: string | null | undefined,
  caps: ProjectCapabilities,
): boolean {
  return startedRun(run, viewerId) || caps.editProject;
}

/**
 * Why an action on the run page is held for this viewer: another person is
 * doing it now. Null when it is free or the viewer is the one doing it.
 */
export function busyReason(busy: RunBusy | null | undefined, action: RunAction): string | null {
  const held = busy?.[action];
  if (!held || held.byMe) return null;
  return `${held.by} is doing this now.`;
}

/** The run in flight on a board item, as the work-items list reports it (TA-5). */
export interface ActiveRun {
  runId: number;
  status: string;
  startedBy: string;
  startedByMe: boolean;
}

/**
 * Why Run, Schedule and Retry are held on an item: a run is already queued or
 * running on it. The server refuses a second run with the same sentence.
 */
export function activeRunReason(activeRun: ActiveRun | null | undefined): string | null {
  if (!activeRun) return null;
  return `Running now, started by ${activeRun.startedByMe ? "you" : activeRun.startedBy}.`;
}
