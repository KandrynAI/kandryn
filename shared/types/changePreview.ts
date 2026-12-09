/**
 * The change preview (PV-1): what kinds of change a suggestion contains.
 *
 * PV-1 stores the CLASSIFICATION only — which areas a change touches, which
 * files are in each, and which rule said so. The detailed previews (behavior
 * table, migration risk check, contract diff and so on) land in later PRs and
 * fill the `detail` slot that is null here.
 *
 * Two rules the shape exists to enforce:
 *  - No file CONTENT is ever stored. Paths, operations and rule ids only, the
 *    same discipline `runs.context_manifest` and `run_events.data` follow.
 *  - `failure.message` is a fixed sentence chosen by code. Never a raw error,
 *    never anything a customer or a model wrote.
 */

/** The areas a change can touch, in the order they are always rendered. */
export type ChangePreviewKindName =
  | "behavior"
  | "api"
  | "database"
  | "ui"
  | "query"
  | "integration"
  | "config";

/** Canonical render order. Readers must not re-sort. */
export const CHANGE_PREVIEW_KIND_ORDER: readonly ChangePreviewKindName[] = [
  "behavior",
  "api",
  "database",
  "ui",
  "query",
  "integration",
  "config",
] as const;

/** The file operation, as `suggestion_files.op` records it. */
export type ChangePreviewOp = "create" | "edit" | "delete";

/** One file inside one kind, with the rule that put it there. */
export interface ChangePreviewFile {
  path: string;
  op: ChangePreviewOp;
  /** Id of the rule that fired, e.g. "db.flyway". Stable across releases. */
  rule: string;
  /**
   * The rule is a weak signal (a folder name, an annotation regex). Later PRs
   * label these rather than presenting them as established.
   */
  weak?: boolean;
}

export interface ChangePreviewKind {
  kind: ChangePreviewKindName;
  files: ChangePreviewFile[];
  /** Filled by PV-2 to PV-6. Always null in PV-1. */
  detail: null;
}

/** A file deliberately left out, with why. */
export interface ChangePreviewIgnored {
  path: string;
  reason: string;
}

/** A fixed code and sentence. Both chosen by code, never derived from an error. */
export interface ChangePreviewFailure {
  code: "classifier_error" | "files_unavailable";
  message: string;
}

export interface ChangePreview {
  version: 1;
  /** ISO 8601. When the classification was computed. */
  generatedAt: string;
  kinds: ChangePreviewKind[];
  ignored: ChangePreviewIgnored[];
  /** Files no rule claimed. Shown as "Other files". */
  unclassified: string[];
  failure?: ChangePreviewFailure;
}

/**
 * `suggestions.preview_status`.
 *
 * `null` means the run predates the feature and the card does not render.
 * `preparing` and `partial` are written by later PRs; the UI handles them now
 * so those PRs are display-only.
 */
export type ChangePreviewStatus =
  | "not_applicable"
  | "preparing"
  | "ready"
  | "partial"
  | "failed";

/** The one sentence a reviewer sees when classification could not finish. */
export const CHANGE_PREVIEW_FAILURE_MESSAGES: Record<ChangePreviewFailure["code"], string> = {
  classifier_error: "The change preview could not be prepared for this suggestion.",
  files_unavailable: "The change preview could not be prepared because this suggestion's files could not be read.",
};
