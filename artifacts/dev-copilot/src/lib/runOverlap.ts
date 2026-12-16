/**
 * The "Worth checking" note: other runs on the same repository that change
 * the same files as this one. Information only. It never blocks a run, a plan
 * or a commit, and nothing here is a gate.
 *
 * The server decides which runs are listed (only runs the viewer may read)
 * from what Kandryn stores; this file only words them. Pure, so it can be
 * tested (a .tsx cannot be).
 */
import type { RunOverlap, RunPlan, RevisionFileInput } from "@/services/api";

export const OVERLAP_TITLE = "Worth checking";

/**
 * What the note cannot see, said once under it, so nobody reads an absent
 * note as "nothing else touches these files".
 */
export const OVERLAP_LIMITS =
  "Kandryn compares the files its own runs plan and change on this repository. Changes made outside Kandryn are not included.";

/** How often the run page re-reads while a note is showing and nothing else is moving. */
export const OVERLAP_POLL_MS = 15_000;

const STATE_LABEL: Record<RunOverlap["state"], string> = {
  running: "Running now",
  parked: "Waiting on a decision",
  awaiting_commit: "Finished, not committed yet",
  pull_request: "Pull request open",
};

export function overlapStateLabel(state: RunOverlap["state"]): string {
  return STATE_LABEL[state] ?? "Active";
}

export function hasOverlaps(list: RunOverlap[] | null | undefined): list is RunOverlap[] {
  return Array.isArray(list) && list.length > 0;
}

/** The line above the list. */
export function overlapIntro(count: number): string {
  return count === 1
    ? "Another run on this repository changes some of the same files. Nothing is blocked; check with them before you commit."
    : `${count} other runs on this repository change some of the same files. Nothing is blocked; check with them before you commit.`;
}

/** "PAY-12 Add refund limit" or "#34 Add refund limit" when the item has no tracker key. */
export function overlapItemLabel(o: RunOverlap): string {
  return `${o.workItem.externalId ?? `#${o.workItem.id}`} ${o.workItem.title}`;
}

/** "Started by Dana · Pull request open" */
export function overlapMeta(o: RunOverlap): string {
  return `Started by ${o.startedByMe ? "you" : o.startedBy} · ${overlapStateLabel(o.state)}`;
}

/** The shared paths, plus "and N more" when the server capped the list. */
export function overlapFiles(o: RunOverlap): { paths: string[]; more: string | null } {
  return {
    paths: o.sharedFiles,
    more: o.moreFiles > 0 ? `and ${o.moreFiles} more ${o.moreFiles === 1 ? "file" : "files"}` : null,
  };
}

/**
 * The runs the board did not carry. The board lists at most five per item and
 * counts the rest; the run page has the full list. Null when nothing was left out.
 */
export function overlapMoreRuns(more: number | null | undefined): string | null {
  const n = typeof more === "number" && more > 0 ? Math.floor(more) : 0;
  if (n === 0) return null;
  return `and ${n} more ${n === 1 ? "run" : "runs"}. Open a run to see them all.`;
}

/** The board marker's hover text: one line per other run, then the count of the rest. */
export function overlapTooltip(list: RunOverlap[], more = 0): string {
  const rest = overlapMoreRuns(more);
  return [
    "Shares files with other runs:",
    ...list.map((o) => {
      const n = o.sharedFiles.length + o.moreFiles;
      return `${overlapItemLabel(o)} (${overlapMeta(o)}; ${n} shared ${n === 1 ? "file" : "files"})`;
    }),
    ...(rest ? [rest] : []),
  ].join("\n");
}

/** The failure code a commit returns when a file it edits changed since the run read it. */
export const COMMIT_FILE_CHANGED = "commit_file_changed";
/** The failure code a commit returns when a file it creates now exists. */
export const COMMIT_CREATE_EXISTS = "commit_create_exists";
/** The failure code a commit returns when the default branch moved while it was prepared. */
export const COMMIT_HEAD_MOVED = "commit_head_moved";

function failureCode(body: unknown): unknown {
  if (body == null || typeof body !== "object") return null;
  const f = (body as { failure?: unknown }).failure;
  return f != null && typeof f === "object" ? (f as { code?: unknown }).code : null;
}

/**
 * A commit refused because the repository no longer fits the stored change:
 * an edited file changed, or a created file now exists. Both offer Regenerate.
 */
export function isCommitFileChanged(body: unknown): boolean {
  const code = failureCode(body);
  return code === COMMIT_FILE_CHANGED || code === COMMIT_CREATE_EXISTS;
}

/** A commit refused because the default branch moved under it. Committing again is the remedy. */
export function isCommitHeadMoved(body: unknown): boolean {
  return failureCode(body) === COMMIT_HEAD_MOVED;
}

/** The file the refused commit stopped on, when the server named one. */
export function changedPath(body: unknown): string | null {
  if (body == null || typeof body !== "object") return null;
  const p = (body as { path?: unknown }).path;
  return typeof p === "string" && p.length > 0 ? p : null;
}

/**
 * Regenerate after a refused commit: the current plan, unchanged, as a new
 * revision, so the agents build the same change against the latest code.
 * Null when there is no plan to regenerate from (the page offers Re-run).
 */
export function regenerateFiles(plan: RunPlan | null | undefined): RevisionFileInput[] | null {
  if (!plan || plan.status === "failed" || plan.files.length === 0) return null;
  return plan.files.map((f) => ({
    op: f.op,
    path: f.filePath,
    rationale: f.rationale,
    ...(f.symbols && f.symbols.length > 0 ? { symbols: f.symbols } : {}),
    ...(f.addedByUser ? { addedByUser: true } : {}),
    ...(f.addedSource ? { addedSource: f.addedSource } : {}),
  }));
}
