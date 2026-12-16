/**
 * File overlap between runs: the pure half.
 *
 * Two runs on one repository that change the same file will meet at commit
 * time or in the pull request. This finds them earlier, from what Kandryn
 * already stores (plan files, suggestion files, the committed change), and
 * never from the repository host. It is information only: nothing here
 * decides a gate, and nothing a caller does with it can block a run.
 *
 * What it cannot see, by construction: changes made outside Kandryn (a
 * person's own branch, another tool), whether a pull request has merged (the
 * item's tracker status is the only signal: an item marked done drops out),
 * and a file the agent touches that the plan did not name, until the
 * suggestion exists.
 */

/** How the other run is taking part. */
export type OverlapState =
  /** Queued or running. */
  | "running"
  /** Waiting on a person: a parked plan or a held scheduled run. */
  | "parked"
  /** Finished with suggestions nobody has committed yet. */
  | "awaiting_commit"
  /** Committed, with a Kandryn pull request whose item is not done. */
  | "pull_request";

/**
 * A finished, uncommitted run counts for this many days. After that its
 * suggestions read as abandoned rather than as work about to land.
 */
export const AWAITING_COMMIT_DAYS = 7;

/** The facts about one run that decide whether it takes part at all. */
export interface OverlapRunFacts {
  status: string;
  committed: boolean;
  hasPullRequest: boolean;
  /** The item is done in the tracker (or in Kandryn): its work has landed or stopped. */
  itemDone: boolean;
  /** The newest run on its item that is not failed or canceled. */
  latestOnItem: boolean;
  /** The newest committed run on its item; the branch task/<id> holds its change. */
  latestCommittedOnItem: boolean;
  finishedAt: Date | null;
}

export function overlapState(f: OverlapRunFacts, now: Date): OverlapState | null {
  if (f.itemDone) return null;
  if (f.committed) return f.hasPullRequest && f.latestCommittedOnItem ? "pull_request" : null;
  if (f.status === "queued" || f.status === "running") return "running";
  if (f.status === "awaiting_review" || f.status === "held") return "parked";
  if (f.status === "succeeded" && f.latestOnItem && f.finishedAt) {
    const ageMs = now.getTime() - f.finishedAt.getTime();
    return ageMs <= AWAITING_COMMIT_DAYS * 24 * 60 * 60 * 1000 ? "awaiting_commit" : null;
  }
  return null;
}

/**
 * A repository URL reduced to host and path, so two projects that connected
 * the same repository match even when one URL ends in `.git` or a slash.
 * Null when there is nothing to compare.
 */
export function repoKey(url: string | null | undefined): string | null {
  if (!url) return null;
  const key = url
    .trim()
    .toLowerCase()
    .replace(/^[a-z+]+:\/\//, "")
    .replace(/^[^@/]+@/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
  return key.length > 0 ? key : null;
}

export interface RepoRef {
  repositoryId: number | null;
  repoKey: string | null;
}

export function sameRepository(a: RepoRef, b: RepoRef): boolean {
  if (a.repositoryId != null && a.repositoryId === b.repositoryId) return true;
  return a.repoKey != null && a.repoKey === b.repoKey;
}

/** One run as the overlap check sees it. */
export interface OverlapEntry extends RepoRef {
  runId: number;
  projectId: number;
  workItemId: number;
  state: OverlapState | null;
  /** Repository paths, exactly as stored. */
  files: readonly string[];
}

export interface Overlap<E extends OverlapEntry> {
  entry: E;
  /** The paths both runs name, compared exactly, sorted. */
  sharedFiles: string[];
}

export const STATE_ORDER: Record<OverlapState, number> = { running: 0, parked: 1, awaiting_commit: 2, pull_request: 3 };

/**
 * The other runs on the same repository that share at least one file with
 * `target`. A run on a project the viewer cannot read is never returned
 * (TA-1): the caller passes the projects the viewer may read, and anything
 * outside that set is dropped here as well as in the query. Runs on the same
 * work item are left out: they share its branch, so a commit there replaces
 * the other rather than meeting it.
 */
export function findOverlaps<E extends OverlapEntry>(
  target: Pick<OverlapEntry, "runId" | "workItemId" | "repositoryId" | "repoKey" | "files">,
  candidates: readonly E[],
  readableProjectIds: ReadonlySet<number>,
): Array<Overlap<E>> {
  const mine = new Set(target.files);
  if (mine.size === 0) return [];
  const out: Array<Overlap<E>> = [];
  for (const c of candidates) {
    if (c.runId === target.runId || c.workItemId === target.workItemId) continue;
    if (c.state == null) continue;
    if (!readableProjectIds.has(c.projectId)) continue;
    if (!sameRepository(target, c)) continue;
    const shared = [...new Set(c.files.filter((p) => mine.has(p)))].sort();
    if (shared.length > 0) out.push({ entry: c, sharedFiles: shared });
  }
  return out.sort(
    (a, b) => STATE_ORDER[a.entry.state!] - STATE_ORDER[b.entry.state!] || a.entry.runId - b.entry.runId,
  );
}
