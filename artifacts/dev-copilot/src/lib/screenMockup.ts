/**
 * Display logic for the Screens area's style changes and screen mockup
 * (change preview, screen mockup step).
 *
 * Pure, for the reason `changePreview.ts` is: a `.tsx` cannot be tested by
 * the dev-copilot runner. The component owns markup, focus and the frame;
 * every decision about what to show lives here.
 *
 * The mockup is an ILLUSTRATION, always labelled as one. It never blocks a
 * commit and has no effect on ranking, and nothing here says otherwise.
 */

import { isPlainColor, AA_NORMAL_TEXT } from '../../../../shared/types/cssColor.ts';
import { statusLabel, type StyleStatus } from './uiStyleView.ts';
import type {
  ChangePreviewFile,
  MockupNotDrawnReason,
  MockupScreen,
  StyleChange,
} from '../../../../shared/types/changePreview.ts';

// --- copy -------------------------------------------------------------------

export const STYLE_CHANGES_TITLE = 'Style changes';
export const FROM_CHANGE_LABEL = 'From the change';
export const TOKEN_REPLACED_NOTE = 'A design token was replaced with a fixed value.';
export const STYLE_FILE_FAILED = 'This stylesheet could not be read as plain CSS, so its changes are not listed.';
export const STYLE_FILE_TRUNCATED = 'Only the first 40 changes in this file are listed.';
export const STYLE_FILES_TRUNCATED = 'Only the first five stylesheets are listed.';
export const MEETS_AA = 'meets AA';
export const BELOW_AA = 'below AA';
export const ADDED_VALUE = 'not set';

export const MOCKUP_TITLE = 'Screen mockup';
export const ILLUSTRATION_NOTE = 'Illustration drawn from the code. Not a capture of the running app.';
export const EXPECTED_LABEL = 'Expected';
export const SAMPLE_DATA_LABEL = 'Sample data';
export const COST_NOTE = 'Drawing a mockup makes one agent call on the key this run used.';
export const NOT_REQUESTED_NOTE = 'No mockup has been drawn for the screens in this suggestion.';
export const DRAW_BUTTON = 'Draw screen mockup';
export const DRAW_AGAIN_BUTTON = 'Draw again';
export const TRY_AGAIN_BUTTON = 'Try again';
export const DRAWING_NOTE = 'Drawing the screen';
export const NOT_OWNER_NOTE = 'Only the run owner can draw a screen mockup.';
export const GUESSED_HEADING = 'Parts of this drawing were guessed';
export const ASSUMPTIONS_LABEL = 'Assumed';
export const UNREADABLE_LABEL = 'Could not be read';
export const OPEN_LARGER = 'Open larger';
export const BEFORE_LABEL = 'Before';
export const AFTER_LABEL = 'After';
export const NEW_SCREEN_NOTE = 'New in this change. There is no before.';
export const FRAME_TITLE_BEFORE = 'Screen illustration, before the change';
export const FRAME_TITLE_AFTER = 'Screen illustration, after the change';
/** Used only when a failed record arrives with no sentence of its own. Matches the server's `mockup_failed`. */
export const FALLBACK_FAILURE = { sentence: 'The screen mockup could not be drawn.', action: 'Draw again.' };

const NOT_DRAWN_REASONS: Record<MockupNotDrawnReason, string> = {
  limit: 'three screens are drawn per request',
  deleted: 'removed screens are not drawn',
  razor_page: 'Razor pages are not drawn yet',
  too_large: 'the source was too large to send',
  unreadable: 'the file could not be read',
};

// --- style changes ----------------------------------------------------------

export interface ContrastView {
  ratio: number;
  /** "4.48:1" */
  text: string;
  label: typeof MEETS_AA | typeof BELOW_AA;
}

export interface StyleRowView {
  selector: string;
  property: string;
  before: string | null;
  after: string | null;
  beforeResolved: string | null;
  afterResolved: string | null;
  /** The colour to paint a swatch with, or null for no swatch. */
  beforeSwatch: string | null;
  afterSwatch: string | null;
  contrastBefore: ContrastView | null;
  contrastAfter: ContrastView | null;
  /** A var(--token) was replaced by a literal. */
  tokenReplaced: boolean;
}

export interface StyleFileView {
  path: string;
  failed: boolean;
  truncated: boolean;
  rows: StyleRowView[];
}

export interface StyleChangesView {
  files: StyleFileView[];
  truncated: boolean;
  tokenReplaced: boolean;
}

export function contrastView(ratio: unknown): ContrastView | null {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < 1) return null;
  return { ratio, text: `${ratio.toFixed(2)}:1`, label: ratio >= AA_NORMAL_TEXT ? MEETS_AA : BELOW_AA };
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

/** A swatch only for a value the strict reader accepts. Anything else stays text. */
function swatch(raw: string | null, resolved: string | null): string | null {
  const v = resolved ?? raw;
  return v !== null && isPlainColor(v) ? v.trim() : null;
}

function rowView(c: StyleChange): StyleRowView | null {
  if (!c || typeof c.selector !== 'string' || typeof c.property !== 'string') return null;
  const before = str(c.before);
  const after = str(c.after);
  const beforeResolved = str(c.beforeResolved);
  const afterResolved = str(c.afterResolved);
  return {
    selector: c.selector,
    property: c.property,
    before,
    after,
    beforeResolved,
    afterResolved,
    beforeSwatch: swatch(before, beforeResolved),
    afterSwatch: swatch(after, afterResolved),
    contrastBefore: contrastView(c.contrast?.before),
    contrastAfter: contrastView(c.contrast?.after),
    tokenReplaced: before !== null && before.includes('var(') && after !== null && !after.includes('var('),
  };
}

/** The style changes to show, or null when there are none to show. */
export function styleChangesView(detail: unknown): StyleChangesView | null {
  const sc = (detail as { styleChanges?: unknown } | null)?.styleChanges as
    | { status?: unknown; files?: unknown; truncated?: unknown }
    | undefined;
  if (!sc || (sc.status !== 'ready' && sc.status !== 'failed') || !Array.isArray(sc.files)) return null;
  const files: StyleFileView[] = [];
  for (const f of sc.files as Array<Record<string, unknown>>) {
    if (!f || typeof f.path !== 'string') continue;
    const rows = Array.isArray(f.changes)
      ? (f.changes as StyleChange[]).map(rowView).filter((r): r is StyleRowView => r !== null)
      : [];
    files.push({ path: f.path, failed: f.failed === true, truncated: f.truncated === true, rows });
  }
  if (files.length === 0) return null;
  return {
    files,
    truncated: sc.truncated === true,
    tokenReplaced: files.some((f) => f.rows.some((r) => r.tokenReplaced)),
  };
}

// --- the mockup block -------------------------------------------------------

const STYLE_RULES = new Set(['ui.styles', 'ui.style_config']);
const ANGULAR_STYLE = /\.component\.(scss|css)$/i;

/**
 * Whether the change has a screen the server would draw: a component or
 * template added or changed (an Angular component's stylesheet counts, as
 * part of its component). The same rule `mockupCore.chooseScreens` applies.
 */
export function hasDrawableScreens(uiFiles: ChangePreviewFile[] | null | undefined): boolean {
  return (uiFiles ?? []).some(
    (f) =>
      f &&
      f.op !== 'delete' &&
      !/\.cshtml$/i.test(f.path) &&
      (!STYLE_RULES.has(f.rule) || ANGULAR_STYLE.test(f.path)),
  );
}

export interface ScreenView {
  path: string;
  componentName: string | null;
  /** "src/pages/Orders.tsx · Orders" */
  caption: string;
  beforeHtml: string | null;
  afterHtml: string;
  assumptions: string[];
  unreadable: string[];
}

export type MockupBlockState =
  | { kind: 'hidden' }
  | { kind: 'not_requested'; canDraw: boolean; ownerOnly: boolean; noKeyMessage: string | null }
  | { kind: 'drawing' }
  | {
      kind: 'ready';
      screens: ScreenView[];
      guessed: boolean;
      notDrawnLine: string | null;
      completedAt: string | null;
      canDraw: boolean;
      ownerOnly: boolean;
      noKeyMessage: string | null;
    }
  | {
      kind: 'failed' | 'too_large';
      sentence: string;
      action: string;
      canDraw: boolean;
      ownerOnly: boolean;
      noKeyMessage: string | null;
    };

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
}

function screenView(s: MockupScreen): ScreenView | null {
  if (!s || typeof s.path !== 'string' || typeof s.after?.bodyHtml !== 'string') return null;
  const componentName = typeof s.componentName === 'string' && s.componentName ? s.componentName : null;
  return {
    path: s.path,
    componentName,
    caption: componentName ? `${s.path} · ${componentName}` : s.path,
    beforeHtml: typeof s.before?.bodyHtml === 'string' ? s.before.bodyHtml : null,
    afterHtml: s.after.bodyHtml,
    assumptions: strings(s.assumptions),
    unreadable: strings(s.unreadable),
  };
}

/** "2 screens were not drawn: three screens are drawn per request; removed screens are not drawn." */
export function notDrawnLine(list: unknown): string | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  const reasons: string[] = [];
  let n = 0;
  for (const item of list as Array<{ reason?: unknown }>) {
    const text = NOT_DRAWN_REASONS[item?.reason as MockupNotDrawnReason];
    if (!text) continue;
    n += 1;
    if (!reasons.includes(text)) reasons.push(text);
  }
  if (n === 0) return null;
  return `${n === 1 ? '1 screen was' : `${n} screens were`} not drawn: ${reasons.join('; ')}.`;
}

export interface MockupStateInput {
  uiFiles: ChangePreviewFile[] | null | undefined;
  /** `detail.mockup` as served by GET /runs/:id (failure already turned into copy). */
  mockup: unknown;
  isOwner: boolean;
  /** Set after a draw request was refused for want of an agent key. */
  noKeyMessage: string | null;
  /** A draw request from this page is in flight. */
  requestPending: boolean;
  /** The last draw request from this page failed for a reason other than a missing key. */
  requestFailed?: boolean;
}

/** What the mockup block shows. Covers every state in the spec's table. */
export function mockupBlockState(input: MockupStateInput): MockupBlockState {
  if (!hasDrawableScreens(input.uiFiles)) return { kind: 'hidden' };
  const m = (input.mockup ?? null) as {
    status?: unknown;
    screens?: unknown;
    notDrawn?: unknown;
    completedAt?: unknown;
    failure?: { sentence?: unknown; action?: unknown } | null;
  } | null;
  if (input.requestPending || m?.status === 'drawing') return { kind: 'drawing' };

  const ownerOnly = !input.isOwner;
  const noKeyMessage = input.isOwner ? input.noKeyMessage : null;
  const canDraw = input.isOwner && !noKeyMessage;
  const common = { canDraw, ownerOnly, noKeyMessage };

  if (input.requestFailed && m?.status !== 'ready' && m?.status !== 'failed' && m?.status !== 'too_large') {
    return { kind: 'failed', ...FALLBACK_FAILURE, ...common };
  }

  if (m?.status === 'ready') {
    const screens = Array.isArray(m.screens)
      ? (m.screens as MockupScreen[]).map(screenView).filter((s): s is ScreenView => s !== null)
      : [];
    if (screens.length > 0) {
      return {
        kind: 'ready',
        screens,
        guessed: screens.some((s) => s.assumptions.length > 0 || s.unreadable.length > 0),
        notDrawnLine: notDrawnLine(m.notDrawn),
        completedAt: typeof m.completedAt === 'string' ? m.completedAt : null,
        ...common,
      };
    }
  }
  if (m?.status === 'failed' || m?.status === 'too_large' || m?.status === 'ready') {
    const sentence = typeof m.failure?.sentence === 'string' ? m.failure.sentence : FALLBACK_FAILURE.sentence;
    const action = typeof m.failure?.action === 'string' ? m.failure.action : FALLBACK_FAILURE.action;
    return { kind: m.status === 'too_large' ? 'too_large' : 'failed', sentence, action, ...common };
  }
  return { kind: 'not_requested', ...common };
}

/** The error a refused draw request carries, when it is the no-key refusal (424). */
export function noKeyMessageFrom(status: number, body: unknown): string | null {
  if (status !== 424) return null;
  const msg = (body as { error?: unknown } | null)?.error;
  return typeof msg === 'string' && msg.trim() ? msg : null;
}

/** "Drawn 10 Dec 2026, 14:05", or null. */
export function drawnAtLabel(iso: string | null, locale?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `Drawn ${d.toLocaleString(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
}

/**
 * The profile chip shown beside the mockup when the style profile the frame
 * draws its tokens from is out of date, worded as the UI style tab words it.
 */
export function staleProfileLabel(profile: { status?: unknown; stale?: unknown } | null | undefined): string | null {
  if (!profile || profile.status !== 'ready' || profile.stale !== true) return null;
  return statusLabel(profile.status as StyleStatus, true);
}

/** The ui kind of a suggestion's stored preview, or null. */
function uiKindOf(preview: unknown): { detail?: unknown } | null {
  const kinds = (preview as { kinds?: unknown } | null)?.kinds;
  if (!Array.isArray(kinds)) return null;
  return (kinds.find((k) => (k as { kind?: unknown } | null)?.kind === 'ui') as { detail?: unknown } | undefined) ?? null;
}

/** Whether a suggestion's change preview has a ui kind, which is when the page reads the style profile. */
export function hasUiKind(suggestion: { preview?: unknown } | null | undefined): boolean {
  return uiKindOf(suggestion?.preview) !== null;
}

/**
 * Whether any suggestion has a mockup being drawn, so the run page keeps
 * polling until the drawing settles. A stale drawing is served by the server
 * as failed, so this cannot poll for ever.
 */
export function anyMockupDrawing(suggestions: ReadonlyArray<{ preview?: unknown }> | null | undefined): boolean {
  return (suggestions ?? []).some((s) => {
    const detail = uiKindOf(s?.preview)?.detail as { mockup?: { status?: unknown } } | null | undefined;
    return detail?.mockup?.status === 'drawing';
  });
}
