/**
 * Display logic for the Change preview card (PV-1).
 *
 * Pure and in its own file for the reason `runTimeline.ts`, `uiStyleView.ts`
 * and `knowledgeQueue.ts` are: the dev-copilot test runner strips types but
 * does not compile JSX, so a `.tsx` cannot be tested. The component owns
 * markup and keyboard behaviour; every decision lives here.
 */

import {
  CHANGE_PREVIEW_KIND_ORDER,
  type ChangePreview,
  type ChangePreviewKind,
  type ChangePreviewKindName,
  type ChangePreviewOp,
  type ChangePreviewStatus,
} from '../../../../shared/types/changePreview.ts';
import { groupScreens, screensAreaLabel } from '../../../../shared/types/screenState.ts';

/** The reviewer-facing name of each area. No internal vocabulary. */
export const KIND_LABELS: Record<ChangePreviewKindName, string> = {
  behavior: 'Business behavior',
  api: 'API',
  database: 'Database',
  ui: 'Screens',
  query: 'Reports and queries',
  integration: 'Integrations and messages',
  config: 'Configuration and infrastructure',
};

/** The file operation as a word. Status and meaning never travel by colour alone. */
export const OP_LABELS: Record<ChangePreviewOp, string> = {
  create: 'added',
  edit: 'changed',
  delete: 'removed',
};

/**
 * The operation words on a suggestion that did not apply (M-3f): nothing was
 * changed, so no file is listed as "changed".
 */
export const NOT_APPLIED_OP_LABELS: Record<ChangePreviewOp, string> = {
  create: 'tried to add',
  edit: 'tried to change',
  delete: 'tried to remove',
};

export interface PreviewRow {
  kind: ChangePreviewKindName;
  label: string;
  files: Array<{ path: string; op: ChangePreviewOp; opLabel: string; rule: string; weak: boolean }>;
  /** "3 files" / "1 file". */
  countLabel: string;
  /** The kind's detail as served, untouched. The Screens and Business behavior areas read it. */
  detail: unknown;
}

export type PreviewCardState =
  | { kind: 'hidden' }
  | { kind: 'preparing' }
  | { kind: 'failed'; message: string }
  | {
      kind: 'list';
      /** True for `partial`: some areas could not be prepared. */
      incomplete: boolean;
      /** The suggestion did not apply: the list is what it tried to change. */
      notApplied: boolean;
      rows: PreviewRow[];
      /** Files no rule claimed, shown as a last "Other files" row. */
      otherFiles: string[];
    };

const KNOWN_STATUSES: readonly ChangePreviewStatus[] = [
  'not_applicable',
  'preparing',
  'ready',
  'partial',
  'failed',
];

/** "1 file" / "4 files". */
export function fileCountLabel(n: number): string {
  return n === 1 ? '1 file' : `${n} files`;
}

function toRow(k: ChangePreviewKind, notApplied = false): PreviewRow {
  const labels = notApplied ? NOT_APPLIED_OP_LABELS : OP_LABELS;
  const files = (k.files ?? []).map((f) => ({
    path: f.path,
    op: f.op,
    opLabel: labels[f.op] ?? f.op,
    rule: f.rule,
    weak: f.weak === true,
  }));
  return {
    kind: k.kind,
    // The Screens line names each screen's state from the file operations:
    // "Screen (new)", "Screens (1 new, 2 changed)". Stylesheets alone keep "Screens".
    // A suggestion that did not apply names no screen as new or changed (M-3f).
    label: (k.kind === 'ui' && !notApplied ? screensAreaLabel(groupScreens(k.files ?? [])) : null) ?? KIND_LABELS[k.kind] ?? k.kind,
    files,
    countLabel: fileCountLabel(files.length),
    detail: k.detail ?? null,
  };
}

/**
 * Put the kinds in canonical order whatever order they arrived in, and drop an
 * unknown kind rather than render a raw identifier at a reviewer.
 */
export function orderKinds(kinds: ChangePreviewKind[] | null | undefined): ChangePreviewKind[] {
  if (!Array.isArray(kinds)) return [];
  const known = kinds.filter((k) => k && (CHANGE_PREVIEW_KIND_ORDER as readonly string[]).includes(k.kind));
  return [...known].sort(
    (a, b) => CHANGE_PREVIEW_KIND_ORDER.indexOf(a.kind) - CHANGE_PREVIEW_KIND_ORDER.indexOf(b.kind),
  );
}

/**
 * What the card should show for one suggestion.
 *
 * `hidden` covers every case where there is nothing honest to say: no
 * suggestion selected, a run from before the feature (`null` status), a change
 * with nothing to preview (`not_applicable`), and a status present with no
 * stored preview behind it.
 */
/**
 * Whether a suggestion's change set applied, the rule the diff viewer and the
 * server use. Without its files (an older caller) it reads as applied, so
 * nothing new is claimed about it.
 */
export function suggestionApplied(suggestion: { files?: Array<{ applyStatus?: string | null }> | null } | null | undefined): boolean {
  const files = suggestion?.files;
  if (!Array.isArray(files)) return true;
  return files.length > 0 && files.every((f) => f?.applyStatus === 'applied');
}

export function previewCardState(
  suggestion:
    | {
        preview?: ChangePreview | null;
        previewStatus?: ChangePreviewStatus | null;
        files?: Array<{ applyStatus?: string | null }> | null;
      }
    | null
    | undefined,
): PreviewCardState {
  if (!suggestion) return { kind: 'hidden' };
  const status = suggestion.previewStatus ?? null;
  if (status === null || status === 'not_applicable') return { kind: 'hidden' };
  // A status this version does not know is hidden, not guessed at: better no
  // card than a card built on a value written by a different release.
  if (!KNOWN_STATUSES.includes(status)) return { kind: 'hidden' };
  if (status === 'preparing') return { kind: 'preparing' };

  const preview = suggestion.preview ?? null;
  if (!preview) return { kind: 'hidden' };

  if (status === 'failed') {
    return { kind: 'failed', message: preview.failure?.message ?? FALLBACK_FAILURE };
  }

  const notApplied = !suggestionApplied(suggestion);
  const rows = orderKinds(preview.kinds).map((k) => toRow(k, notApplied)).filter((r) => r.files.length > 0);
  const otherFiles = Array.isArray(preview.unclassified) ? preview.unclassified : [];
  // `ready` or `partial` with nothing in it has nothing to show.
  if (rows.length === 0 && otherFiles.length === 0) return { kind: 'hidden' };
  return { kind: 'list', incomplete: status === 'partial', notApplied, rows, otherFiles };
}

/** Used only when a `failed` record somehow carries no sentence of its own. */
export const FALLBACK_FAILURE = 'The change preview could not be prepared for this suggestion.';

/** The amber line shown for `partial`. Reserved for later PRs; rendered now. */
export const PARTIAL_NOTE = 'Some areas of this change could not be prepared.';

/** The amber line at the top of the card for a suggestion that did not apply. */
export const NOT_APPLIED_NOTE = 'This suggestion did not apply. The list shows what it tried to change.';

/** The one quiet line shown while a preview is being prepared. */
export const PREPARING_NOTE = 'Working out what this change touches.';

export const CARD_TITLE = 'Change preview';
export const CARD_SUBTITLE = 'What this change touches';
export const OTHER_FILES_LABEL = 'Other files';
