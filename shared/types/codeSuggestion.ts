import type { ScoreBreakdown } from './scoreBreakdown.js';
import type { CoherenceResult } from './coherence.js';

/** How a file participates in a suggestion's change set. */
export type SuggestionFileOp = 'create' | 'edit' | 'delete';

/** Lifecycle of applying a single file to the working tree / branch. */
export type SuggestionFileApplyStatus = 'pending' | 'applied' | 'failed';

/**
 * Why a file failed to apply (0058). Stored as a code so nothing has to read
 * the wording of `applyError` as a key.
 */
export type ApplyReason =
  | 'no_match'
  | 'multiple_matches'
  | 'overlap'
  | 'missing_file'
  | 'create_exists'
  | 'repair_failed'
  | 'other';

/** How the one repair attempt for a file ended (0058). */
/**
 * How a repair ended. `none_fits` and `not_a_candidate` are the path repair's
 * own: the agent said no listed file fits, or named a path it was not offered.
 */
export type RepairOutcome =
  | 'fixed'
  | 'no_reply'
  | 'still_no_match'
  | 'declined'
  | 'cut_off'
  | 'error'
  | 'none_fits'
  | 'not_a_candidate'
  | 'spacing_changed';

/** What happened while a file was applied (0058). Identifiers and flags only, never content. */
export interface ApplyDetail {
  /** The hunk that failed, 0-based, in the order the agent sent them. */
  hunkIndex?: number;
  /** How many hunks the edit had. */
  hunkCount?: number;
  repairAttempted?: boolean;
  repairOutcome?: RepairOutcome;
  /**
   * M (M-3f): the search differed from this line of the file (1-based) only
   * in runs of spaces, and the correction was shown the line as it is.
   */
  spacingLine?: number;
  /** The agent saw only part of this file before writing the edit. */
  contextTruncated?: boolean;
  /** A delete named a path that is not in the repository (kept, as before). */
  deleteMissing?: boolean;
  /** Which repair ran: the search repair, or the path repair. Never both. */
  repairKind?: 'hunk' | 'path';
  /** Path repair: the path the agent sent, which does not exist. */
  originalPath?: string;
  /** Path repair: the real path the edit was applied to. Set only when it applied. */
  chosenPath?: string;
  /** Path repair: the real paths offered, in the order they were offered. */
  pathCandidates?: string[];
  /**
   * The file is never read (M-0): its path or its text matched a never-read
   * rule, so the change was refused for this file. The kind only, never content.
   */
  neverRead?: 'global_export' | 'transport' | 'database' | 'health_message' | 'environment';
  /**
   * M generation (M-3a). On a refused file: why the routine may not be
   * changed or created as written (a failureCopy code). On an applied file:
   * `do_not_modify_owned` (it says not to modify it, and its package is one
   * the project owns), and what Kandryn did to line 2.
   */
  mRoutine?:
    | 'm_routine_compiled'
    | 'm_routine_do_not_modify'
    | 'm_build_piece_changed'
    | 'm_line2_moved'
    | 'm_new_routine_exists'
    | 'm_new_routine_not_owned'
    | 'm_new_routine_name'
    | 'm_new_routine_settings'
    | 'm_code_above_first_entry'
    | 'm_label_duplicate'
    | 'm_routine_not_in_plan'
    | 'do_not_modify_owned';
  /** M generation (M-3a): line 2 left as it was, the patch number added, or the patch list full. */
  mLine2?: 'kept' | 'patch_added' | 'patch_list_full' | 'written';
  /** M generation (M-3a): the routine's package, from the index. A name only. */
  mPackage?: string | null;
  /** M generation (M-3a): calls this change adds into a routine of another package, `LABEL^ROUTINE` with that package. */
  mOtherPackageCalls?: { call: string; package: string | null }[];
  /**
   * M standards checks (M-4) on an applied routine: rule id, line number,
   * severity and whether the change brought it in, plus the counts. Never the
   * line's text and never the description (that is read from the rule list
   * when shown). `reference` only when the checks could not run.
   */
  mCheck?: StoredMCheck;
}

export type StoredMSeverity = 'fatal' | 'standard' | 'warning' | 'refuse';

export interface StoredMFinding {
  ruleId: string;
  line: number;
  severity: StoredMSeverity;
  /** `new` in this change, or `existing`: already in the file before it. */
  origin: 'new' | 'existing';
}

export interface StoredMCheck {
  status: 'checked' | 'not_checked';
  findings: StoredMFinding[];
  counts: { newFatal: number; newStandard: number; newWarning: number; newRefuse: number; existing: number };
  /** A 12-hex reference, also on the log line, when the checks could not run. */
  reference?: string;
}

/** A search/replace hunk for an `edit` operation (Phase 1). */
export interface EditHunk {
  search: string;
  replace: string;
}

/**
 * One file within a suggestion's change set. A suggestion currently always
 * carries exactly one of these (generation emits one file); the array shape lets
 * later phases emit coordinated multi-file diffs without another migration.
 */
export interface SuggestionFile {
  seq: number;
  op: SuggestionFileOp;
  filePath: string;
  /**
   * Resolved content to write: full new content for `create`, and — for `edit` —
   * the result of applying the hunks to the source file at generation time.
   * Empty for `delete`.
   */
  content: string;
  /** The edit's search/replace hunks (Phase 1). Null for create/delete. */
  hunks?: EditHunk[] | null;
  /**
   * Structured diff between the source and resolved content (Phase 1 PR2),
   * computed server-side so the client never needs the original file. Null for a
   * file that failed to apply.
   */
  diff?: DiffHunk[] | null;
  /**
   * Git blob SHA of the source file read when the edit/delete was resolved
   * (Phase 1). Used to detect a branch that changed mid-run. Null for create.
   */
  sourceBlobSha?: string | null;
  /** True when the change set applied cleanly (create/delete always true). */
  resolved: boolean;
  applyStatus: SuggestionFileApplyStatus;
  applyError?: string | null;
  /** Why the file failed, as a code (0058). Null when it applied, and on older rows. */
  applyReason?: ApplyReason | null;
  /** What happened on the way (0058). Null on older rows. */
  applyDetail?: ApplyDetail | null;
  /**
   * Why this file falls outside the change plan (Phase 2). Null for a planned
   * file. Captured, not scored in this phase.
   */
  deviationReason?: string | null;
  linesAdded: number;
  linesRemoved: number;
}

export interface SuggestionStats {
  filesChanged: number;
  added: number;
  removed: number;
}

/** One rendered line of a structured diff (Phase 1 PR2, computed server-side). */
export interface DiffLine {
  type: 'add' | 'del' | 'context';
  oldNumber: number | null;
  newNumber: number | null;
  content: string;
  /**
   * Token-level [start, end) ranges on a changed line, computed with a word diff
   * between the paired del/add line. Present only when a line was modified.
   */
  intraline?: Array<[number, number]>;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface CodeSuggestion {
  agent: 'claude' | 'openai' | 'copilot' | 'antigravity';
  /** The suggestion's change set. Phase 0: always exactly one file. */
  files: SuggestionFile[];
  /** False when the model output could not be turned into a usable change set. */
  valid: boolean;
  stats: SuggestionStats;
  explanation: string;
  language: string;
  /** Exact generation model string (governance item 2). Null for mock agents. */
  model?: string | null;
  score?: number;
  recommendation?: string;
  scoreBreakdown?: ScoreBreakdown | null;
  scoreNarrative?: string | null;
  /** Static coherence check result (Phase 3) — feeds Synthesia's ranking. */
  coherence?: CoherenceResult | null;
  /**
   * M generation (M-3a): components the change needs that Kandryn did not
   * make (options, protocols, remote procedures, templates, data dictionary
   * changes), one line each. Null or absent for every other stack.
   */
  mNeeded?: MNeededItem[] | null;
  /**
   * M generation (M-3c): the agent answered that no routine change is right
   * for this request. The suggestion then has no files; `explanation` holds
   * the agent's reason (model text, shown as text) and `mNeeded` what is
   * needed instead. Absent for every other stack.
   */
  mDeclined?: boolean;
}

/** One component an M change needs that is not a routine (M-3a). Model text, shown as text. */
export interface MNeededItem {
  kind: 'option' | 'protocol' | 'remote_procedure' | 'template' | 'data_dictionary' | 'data_export' | 'database_file';
  text: string;
}
