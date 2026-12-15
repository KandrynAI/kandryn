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
  /** Run, schedule and retry: the item owner's until TA-5. */
  actOnWorkItems: boolean;
  editProject: boolean;
  connectRepository: boolean;
}

export interface RunCapabilities {
  /** Every action on the run itself: the run's owner. */
  act: boolean;
  /** Approve or reject a parked plan (segregation of duties can widen it). */
  decidePlan: boolean;
  /** Start a new run on the run's work item: the item's owner. */
  rerun: boolean;
}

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
  return readFlags<RunCapabilities>(["act", "decidePlan", "rerun"], detail?.capabilities);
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
 * A row in a runs list carries no capabilities object; every action on a run
 * (cancel, execute, commit and the rest) checks `runs.user_id = caller` on the
 * server, the rule `runCapabilities().act` reports on the run page. An unknown
 * viewer owns nothing.
 */
export function ownsRun(run: { userId: string }, viewerId: string | null | undefined): boolean {
  return viewerId != null && viewerId !== "" && run.userId === viewerId;
}
