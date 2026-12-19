/**
 * Run page: what to show when an agent failed, a change did not apply, or the
 * only candidate scored low.
 *
 * Pure, so it can be tested: a `.tsx` cannot be by this runner. The failure
 * SENTENCES are not here — the server chooses them (`services/failureCopy.ts`)
 * and sends them with the run, so there is one table, and raw error text never
 * reaches the browser at all.
 */
import { agentDisplay } from "./agents.ts";

/** Under this score (out of 10) a single candidate does not get the REC badge, and its reasons open. */
export const LOW_SCORE = 5;

export const FAILED_TAB_WORD = "Failed";
export const NOT_APPLIED_TAB_WORD = "Did not apply";
export const ONLY_CANDIDATE_LABEL = "Only candidate";
export const ONLY_CANDIDATE_NOTE = "Only one agent produced a change and it scored low. Review carefully or re-run.";
export const NOT_SCORED_LABEL = "Not scored";
export const NOT_SCORED_NOTE =
  "Ranking did not finish, so these changes were not scored and none is recommended. You can still review and commit one.";

/**
 * The name a ranking failure is stored under in `runs.agent_failures`
 * (`RANK_FAILURE_AGENT` in aiService.ts). Not a generation agent, so it never
 * gets a Failed tab.
 */
export const RANK_FAILURE_AGENT = "synthesia";

/**
 * B3: the post-commit agents a person starts by hand. Their last failure is
 * stored in `runs.agent_failures` too, so the sentence and action beside
 * Retry survive a reload; they are never generation agents, so never a
 * Failed tab.
 */
export const POST_COMMIT_AGENTS: readonly string[] = ["veria", "narratia"];

interface Scored {
  id: number;
  score?: number | null;
  recommendation?: string | null;
  applyFailure?: unknown;
}

/** Split the run's stored failures into the generation agents' and ranking's. */
export function splitFailures<F extends { agent: string }>(all: F[] | null | undefined): { agentFailures: F[]; rankFailure: F | null } {
  const list = all ?? [];
  return {
    agentFailures: list.filter((f) => f.agent !== RANK_FAILURE_AGENT && !POST_COMMIT_AGENTS.includes(f.agent)),
    rankFailure: list.find((f) => f.agent === RANK_FAILURE_AGENT) ?? null,
  };
}

/**
 * B3: the failure to show beside Retry for a post-commit agent. The answer to
 * the request just made wins; after a reload it is the one the run stored.
 * Only the server's sentence and action are read.
 */
export function postCommitFailure(
  stored: ReadonlyArray<{ agent: string; sentence?: unknown; action?: unknown }> | null | undefined,
  agent: string,
  justNow: ServerFailure | null = null,
): ServerFailure | null {
  if (justNow) return justNow;
  const f = (stored ?? []).find((x) => x.agent === agent);
  if (!f || typeof f.sentence !== "string" || !f.sentence) return null;
  return { sentence: f.sentence, action: typeof f.action === "string" ? f.action : "" };
}

/** A change that applied but has no score: ranking failed (or never ran on it). */
export function isUnscored(s: Scored): boolean {
  return s.score == null && s.applyFailure == null;
}

/** What sits where the score would be: "7/10", "Not scored", or nothing (a change that did not apply). */
export function scoreLabel(s: Scored): string | null {
  if (s.score != null) return `${s.score}/10`;
  return isUnscored(s) ? NOT_SCORED_LABEL : null;
}

/**
 * What the tab beside the score says. Display only: the stored recommendation,
 * the ranking and what auto-commit picks are all unchanged.
 *
 * A candidate is a suggestion the ranker scored (an unapplied one is never
 * scored). When there is exactly one and it scored under 5, "Recommended" is
 * the ranker saying "the only one I had", not a judgment, so it reads as such.
 */
export function candidateBadge(s: Scored, all: Scored[]): "rec" | "only_candidate" | null {
  // No score, no badge: an unscored change is never presented as recommended.
  if (s.recommendation !== "Recommended" || s.score == null) return null;
  const candidates = all.filter((x) => x.score != null);
  if (candidates.length === 1 && candidates[0].id === s.id && s.score != null && s.score < LOW_SCORE) {
    return "only_candidate";
  }
  return "rec";
}

/** B5: a low score opens its reasons, so the reader sees why before deciding. */
export function scoreReasonsOpenByDefault(score: number | null | undefined): boolean {
  return score != null && score < LOW_SCORE;
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The one line above the timeline. Names the agents and points at their tabs;
 * the reason itself lives on the tab, where the reviewer is already looking.
 * Null when there is nothing to say.
 */
export function failureSummaryLine(failedAgents: string[], notAppliedAgents: string[]): string | null {
  const parts: string[] = [];
  const failed = failedAgents.map((a) => agentDisplay(a).name);
  const notApplied = notAppliedAgents.map((a) => agentDisplay(a).name);
  if (failed.length > 0) parts.push(`${joinNames(failed)} produced no change.`);
  if (notApplied.length > 0) {
    parts.push(
      notApplied.length === 1
        ? `${notApplied[0]}'s change did not apply cleanly.`
        : `${joinNames(notApplied)} produced changes that did not apply cleanly.`,
    );
  }
  if (parts.length === 0) return null;
  const many = failed.length + notApplied.length > 1;
  parts.push(many ? "The reasons are on their tabs." : "The reason is on its tab.");
  return parts.join(" ");
}

export interface ServerFailure {
  sentence: string;
  action: string;
}

/**
 * The `{ sentence, action }` a failed agent call answered with (the server's
 * `failureCopy`, sent as `failure` beside `error`), or null when the body
 * carries none. Only those two strings are read: nothing else in an error body
 * is shown.
 */
export function failureFromBody(body: unknown): ServerFailure | null {
  if (body == null || typeof body !== "object") return null;
  const f = (body as { failure?: unknown }).failure;
  if (f == null || typeof f !== "object") return null;
  const { sentence, action } = f as { sentence?: unknown; action?: unknown };
  if (typeof sentence !== "string" || typeof action !== "string" || !sentence) return null;
  return { sentence, action };
}

/** One line: the sentence, then what to do. */
export function failureLine(f: ServerFailure): string {
  return f.action ? `${f.sentence} ${f.action}` : f.sentence;
}

/** For a toast or an inline error: the server's sentence and action when sent, else the message it came with. */
export function failureOrMessage(body: unknown, message: string): string {
  const f = failureFromBody(body);
  return f ? failureLine(f) : message;
}

/* ------------------------------------------------------ a file that did not apply (0058) */

/** Today's heading for a file that did not apply, kept for rows with no stored reason. */
export const NOT_APPLIED_HEADING = "This change could not be applied.";

/** How many file names the summary line names before "and N more". */
export const SUMMARY_NAMES_SHOWN = 5;

export interface ChangeSummary {
  text: string;
  /** Line counts, or null when the suggestion did not apply and changed nothing. */
  added: number | null;
  removed: number | null;
}

function fileName(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

/**
 * The summary bar over a suggestion's files (M-3f). A suggestion with any
 * file that did not apply is never committed in part, so it changed nothing:
 * it says what it tried to change, by file name, with no line counts, rather
 * than "3 files changed +0 -0".
 */
export function changeSummary(
  files: Array<{ filePath: string; applyStatus?: string | null; linesAdded?: number | null; linesRemoved?: number | null }>,
): ChangeSummary {
  const n = files.length;
  const count = `${n} file${n === 1 ? "" : "s"}`;
  if (files.some((f) => f.applyStatus === "failed")) {
    const names = files.slice(0, SUMMARY_NAMES_SHOWN).map((f) => fileName(f.filePath));
    const more = n > SUMMARY_NAMES_SHOWN ? ` and ${n - SUMMARY_NAMES_SHOWN} more` : "";
    return { text: `Did not apply. It tried to change ${count}: ${names.join(", ")}${more}.`, added: null, removed: null };
  }
  return {
    text: `${count} changed`,
    added: files.reduce((t, f) => t + (f.linesAdded ?? 0), 0),
    removed: files.reduce((t, f) => t + (f.linesRemoved ?? 0), 0),
  };
}
export const SHOW_ATTEMPTED_EDIT = "Show the attempted edit";
/** The attempted edit is the agent's own text; past this many characters it is cut. */
export const ATTEMPTED_EDIT_CAP = 2000;

export function attemptedEditCutNote(total: number): string {
  return `Showing the first ${ATTEMPTED_EDIT_CAP.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} characters.`;
}

export interface NotAppliedFile {
  filePath: string;
  applyError?: string | null;
  /** The server's sentence and action for `apply_reason` (0058); null for older rows and `other`. */
  applyReasonCopy?: { sentence?: unknown; action?: unknown } | null;
  /** The server's path repair lines (Edit reliability 2); absent on older rows. */
  pathRepairCopy?: { moved?: unknown; similar?: unknown } | null;
}

export interface NotAppliedView {
  /** The bold line: the reason's sentence, or today's heading. */
  heading: string;
  /** With a reason: the file, then the action. Without: today's label from the stored error. */
  lines: string[];
  /** The agent's attempted edit, capped; empty when there is none. */
  attempted: string;
  /** Set when the attempted edit was cut, with the note to show under it. */
  cutNote: string | null;
}

/**
 * What the run page shows for a file that did not apply. With a stored reason
 * the sentence and action come from the server (`failureCopy`), never from the
 * wording of `applyError`; without one, the page reads as it did before 0058.
 * The attempted edit is the text after the first blank line of `applyError`,
 * the agent's own search block, capped at ATTEMPTED_EDIT_CAP characters.
 */
export function notAppliedView(file: NotAppliedFile): NotAppliedView {
  const [label, ...rest] = (file.applyError ?? NOT_APPLIED_HEADING).split("\n\n");
  const full = rest.join("\n\n");
  const cut = full.length > ATTEMPTED_EDIT_CAP;
  const attempted = cut ? full.slice(0, ATTEMPTED_EDIT_CAP) : full;
  const cutNote = cut ? attemptedEditCutNote(full.length) : null;

  const copy = file.applyReasonCopy;
  const sentence = copy && typeof copy.sentence === "string" && copy.sentence ? copy.sentence : null;
  if (sentence) {
    const action = typeof copy?.action === "string" ? copy.action : "";
    const similar = typeof file.pathRepairCopy?.similar === "string" && file.pathRepairCopy.similar ? file.pathRepairCopy.similar : null;
    return {
      heading: sentence,
      lines: [`File: ${file.filePath}`, ...(similar ? [similar] : []), ...(action ? [action] : [])],
      attempted,
      cutNote,
    };
  }
  return { heading: NOT_APPLIED_HEADING, lines: [label], attempted, cutNote };
}

/**
 * The one amber line on a file whose edit was applied to a different, real
 * path than the agent named (Edit reliability 2), or null. The words are the
 * server's (`failureCopy.describePathRepair`); a reviewer must never find out
 * about a path change by accident, so this shows on the file's own tab.
 */
export function pathMovedNote(file: { pathRepairCopy?: { moved?: unknown } | null }): string | null {
  const moved = file.pathRepairCopy?.moved;
  return typeof moved === "string" && moved ? moved : null;
}

/* ------------------------------------------------------ the same change (M-3e) */

export const SAME_CHANGE_TEXT = "Both candidates made the same change";

/**
 * What stands where the confidence figure would: the figure, or, when the
 * candidates made the same change and it was scored once, that sentence.
 */
export function confidenceFigure(b: { confidence: number; sameChange?: boolean }): { kind: "figure"; text: string } | { kind: "same"; text: string } {
  if (b.sameChange) return { kind: "same", text: SAME_CHANGE_TEXT };
  return { kind: "figure", text: `${Math.round(b.confidence)}%` };
}
