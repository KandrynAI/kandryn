/**
 * The change preview (PV-1): what kinds of change a suggestion contains.
 *
 * PV-1 stores the CLASSIFICATION only — which areas a change touches, which
 * files are in each, and which rule said so. The detailed previews (behavior
 * table, migration risk check, contract diff and so on) land in later PRs and
 * fill the `detail` slot that is null here.
 *
 * Two rules the shape exists to enforce:
 *  - No file is ever stored whole. The classification is paths, operations
 *    and rule ids only, the same discipline `runs.context_manifest` and
 *    `run_events.data` follow. The ONE exception is the Screens area's
 *    `detail` (`UiPreviewDetail`, the screen mockup step): it stores the
 *    stylesheet declarations that changed (selector, property, value) and,
 *    only when a reviewer asks for one, a model-drawn illustration of the
 *    screen. That illustration is untrusted model output and is rendered only
 *    inside the sandboxed frame, never in our own page.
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
  /**
   * Filled by later steps. Null for every kind except `ui`, which carries the
   * style changes (always, once computed) and the screen mockup (on request).
   */
  detail: UiPreviewDetail | null;
}

/** One stylesheet declaration that was added, removed or changed. */
export interface StyleChange {
  /** The rule's selector, prefixed by any enclosing at-rule, e.g. "@media (max-width: 600px) .card". */
  selector: string;
  property: string;
  /** Null when the declaration was added. */
  before: string | null;
  /** Null when the declaration was removed. */
  after: string | null;
  /** `before` with every var(--name) replaced from the UI style profile. Absent when any token was not found. */
  beforeResolved?: string;
  afterResolved?: string;
  /**
   * WCAG ratio between this rule's `color` and its background colour, before
   * and after. Present only when ONE rule sets both and both are plain,
   * opaque colours. Never paired across rules.
   */
  contrast?: { before: number | null; after: number | null };
}

export interface StyleChangeFile {
  path: string;
  changes: StyleChange[];
  /** The 40-changes-per-file cap cut this list. */
  truncated?: boolean;
  /** The file could not be read as plain CSS (an .scss or .less feature, or a syntax error). */
  failed?: boolean;
}

export interface StyleChanges {
  /** `none`: no stylesheet in the change, or nothing declared changed. `failed`: no stylesheet could be read. */
  status: "ready" | "none" | "failed";
  files: StyleChangeFile[];
  /** The five-file cap left stylesheets out. */
  truncated?: boolean;
}

/** Why a screen file in the change was not drawn. */
export type MockupNotDrawnReason =
  | "limit"
  | "deleted"
  | "razor_page"
  | "too_large"
  | "unreadable"
  /** The changed file's content is empty, so there is nothing to draw from. */
  | "no_source"
  /** An edited file whose earlier version could not be rebuilt. Never drawn as new. */
  | "no_before";

export interface MockupScreen {
  /** The file the screen is labelled by. For an Angular component, its `.component.ts`. */
  path: string;
  /** Read from the source when an exported name is there. Never guessed. */
  componentName?: string;
  /** Null when the screen is new in this change. */
  before: { bodyHtml: string } | null;
  /** True only when every changed file in the screen is a create. Absent on drawings stored before it existed. */
  isNew?: boolean;
  after: { bodyHtml: string };
  /** What the drawing had to choose: a conditional branch, a data shape. */
  assumptions: string[];
  /** What could not be read. */
  unreadable: string[];
}

export type MockupStatus = "none" | "drawing" | "ready" | "failed" | "too_large";

export interface ScreenMockup {
  status: MockupStatus;
  /** ISO 8601. When the current drawing was claimed. */
  requestedAt?: string;
  completedAt?: string;
  screens: MockupScreen[];
  notDrawn: Array<{ path: string; reason: MockupNotDrawnReason }>;
  /** Repository files read for context. Paths only. */
  contextFiles: string[];
  /** A `services/failureCopy.ts` code. Never a raw error. */
  failure?: { code: string };
}

export interface UiPreviewDetail {
  styleChanges?: StyleChanges;
  mockup?: ScreenMockup;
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
