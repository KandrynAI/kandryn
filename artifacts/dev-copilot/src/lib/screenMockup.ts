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
import { canSideBySide, frameDocHeight, rootTokenBlock, type FrameTokens } from './screenFrame.ts';
import type {
  ChangePreviewFile,
  MockupNotDrawnReason,
  MockupScreen,
  StyleChange,
} from '../../../../shared/types/changePreview.ts';
import {
  SCREEN_STATE_LABELS,
  groupScreens,
  normScreenPath,
  type ScreenState,
} from '../../../../shared/types/screenState.ts';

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
/** A drawing made before a commit that placed this change onto newer code. */
export const OUTDATED_NOTE = 'This change was placed onto newer code after this was drawn. Draw again to see it as it now stands.';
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
/** Beside a new screen's one picture. A new screen has no before, whatever was stored. */
export const NEW_SCREEN_NOTE = 'Everything shown is added by this change.';
/** Beside a removed screen's one picture. */
export const REMOVED_SCREEN_NOTE = 'Drawn from the file as it was. This change removes this screen.';
/** A changed screen drawn the same in both states with nothing marked: one picture, never two identical ones. */
export const NO_VISIBLE_DIFFERENCE_NOTE =
  'No visible difference was drawn for this screen. The change may affect behavior only.';
/** A renamed or moved screen: "Moved from src/pages/Screening.tsx". */
export function movedFromLine(fromPath: string): string {
  return `Moved from ${fromPath}`;
}
/** Only on a drawing stored before edits with no readable before were refused: never drawn as new again. */
export const NO_BEFORE_NOTE = 'The earlier version of this file could not be read.';
/** Matches the server's `mockup_not_applicable`. */
export const NOT_APPLICABLE = {
  sentence: 'This suggestion did not apply, so there is no screen to draw.',
  action: 'Select a suggestion that applied, or re-run this item.',
};
export const NEUTRAL_STYLING_NOTE = 'This project has no UI style profile, so the drawing uses neutral styling.';
export const NEUTRAL_STYLING_NO_TOKENS_NOTE =
  "This project's UI style profile has no design tokens the drawing can use, so it uses neutral styling.";
export const NEUTRAL_STYLING_OFF_NOTE = "This project's UI style profile is turned off, so the drawing uses neutral styling.";
export const PROFILE_SETUP_LINK = 'Set up the UI style profile';
/** A9: above the frames when the same suggestion's behavior table has a likely concern. */
export const BEHAVIOR_CONFLICT_NOTE =
  'This drawing shows what the code intends. Business behavior lists problems that may stop it working.';
export const SIDE_GROUP_LABEL = 'Show the screen';
export const VIEW_MODE_GROUP_LABEL = 'Layout';
export const SWITCH_MODE_LABEL = 'Switch';
export const SIDE_BY_SIDE_LABEL = 'Side by side';
export const PREVIOUS_SCREEN = 'Previous screen';
export const NEXT_SCREEN = 'Next screen';
export const FLIP_HINT = 'Left and right arrow keys switch between Before and After.';
export const FRAME_TITLE_BEFORE = 'Screen illustration, before the change';
export const FRAME_TITLE_AFTER = 'Screen illustration, after the change';
/** Used only when a failed record arrives with no sentence of its own. Matches the server's `mockup_failed`. */
export const FALLBACK_FAILURE = { sentence: 'The screen mockup could not be drawn.', action: 'Draw again.' };

const NOT_DRAWN_REASONS: Record<MockupNotDrawnReason, string> = {
  limit: 'three screens are drawn per request',
  // Only on drawings stored before removed screens were drawn.
  deleted: 'removed screens are not drawn',
  razor_page: 'Razor pages are not drawn yet',
  too_large: 'the source was too large to send',
  unreadable: 'the file could not be read',
  no_source: 'no source was available for this file',
  no_before: 'the earlier version of this file could not be read',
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

/**
 * The style changes to show, or null when there are none to show. A
 * suggestion that did not apply has none: its files are stored empty, so a
 * stored "could not be read" would describe our storage, not its stylesheet.
 */
export function styleChangesView(detail: unknown, applied = true): StyleChangesView | null {
  if (!applied) return null;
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

/**
 * Whether the change has a screen the server would draw: a component or
 * template added, changed or removed (an Angular component's stylesheet
 * counts, as part of its component). The same rule `mockupCore.chooseScreens`
 * applies, through the shared `screenState.ts`.
 */
export function hasDrawableScreens(uiFiles: ChangePreviewFile[] | null | undefined): boolean {
  return groupScreens(uiFiles ?? []).some((g) => !g.razor);
}

export interface ScreenView {
  path: string;
  componentName: string | null;
  /** From the stored file operations, never from the drawing. */
  state: ScreenState;
  /** "New screen", "Changed" or "Removed", shown beside Expected and Sample data. */
  stateLabel: string;
  /** Every changed file in the screen is a create. Only then is there honestly no before. */
  isNew: boolean;
  /** "src/pages/Orders.tsx · Orders" */
  caption: string;
  /**
   * Both set only when Before and After are shown as a pair. One picture
   * leaves the other null: a new screen and a changed one drawn the same in
   * both states show After alone; a removed screen shows Before alone.
   */
  beforeHtml: string | null;
  afterHtml: string | null;
  /** The line beside a single picture, or null for a pair. */
  note: string | null;
  /** "Moved from <old path>" for a renamed or moved screen, else null. */
  movedFrom: string | null;
  /**
   * The height the shown states are laid out at: the larger of their hints, or
   * the old default when the drawing has none (every drawing stored before
   * the hint existed).
   */
  docHeight: number;
  assumptions: string[];
  unreadable: string[];
}

export type MockupBlockState =
  | { kind: 'hidden' }
  | { kind: 'not_applicable'; sentence: string; action: string }
  | { kind: 'not_requested'; canDraw: boolean; ownerOnly: boolean; noKeyMessage: string | null }
  | { kind: 'drawing' }
  | {
      kind: 'ready';
      screens: ScreenView[];
      guessed: boolean;
      notDrawnLine: string | null;
      completedAt: string | null;
      /** Drawn before a commit re-applied the change onto newer code. */
      outdated: boolean;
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

const STATES: readonly ScreenState[] = ['new', 'changed', 'removed'];

/**
 * A stored screen's state. The server records it; a drawing stored before it
 * did is read from `isNew`, then from the change's own file operations by the
 * shared rule. Never inferred from what the drawing contains.
 */
export function screenStateOf(
  s: Pick<MockupScreen, 'path' | 'isNew' | 'state'>,
  uiFiles: ChangePreviewFile[] | null | undefined,
): ScreenState {
  if (s.state && STATES.includes(s.state)) return s.state;
  if (s.isNew === true) return 'new';
  if (s.isNew === false) return 'changed';
  const path = normScreenPath(s.path);
  const group = groupScreens(uiFiles ?? []).find((g) => g.path === path);
  return group?.state ?? 'changed';
}

/** Whether a stored screen is new. Kept for callers that ask only that. */
export function screenIsNew(s: Pick<MockupScreen, 'path' | 'isNew' | 'state'>, uiFiles: ChangePreviewFile[] | null | undefined): boolean {
  return screenStateOf(s, uiFiles) === 'new';
}

const CHANGED_MARK = /\sdata-changed(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]*))?(?=[\s/>])/gi;

/** The drawing with every change mark removed. Nothing else changes. */
export function withoutMarks(html: string): string {
  return html.replace(CHANGED_MARK, '');
}

/** Whether the drawing marks anything as changed. */
export function hasMarks(html: string): boolean {
  CHANGED_MARK.lastIndex = 0;
  const found = CHANGED_MARK.test(html);
  CHANGED_MARK.lastIndex = 0;
  return found;
}

/** Two drawings that render the same: equal once marks are gone and whitespace is settled. */
export function sameDrawing(a: string, b: string): boolean {
  const n = (h: string) => withoutMarks(h).replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim();
  return n(a) === n(b);
}

function html(state: { bodyHtml?: unknown } | null | undefined): string | null {
  return typeof state?.bodyHtml === 'string' ? state.bodyHtml : null;
}

function screenView(s: MockupScreen, uiFiles: ChangePreviewFile[] | null | undefined): ScreenView | null {
  if (!s || typeof s.path !== 'string') return null;
  const componentName = typeof s.componentName === 'string' && s.componentName ? s.componentName : null;
  const state = screenStateOf(s, uiFiles);
  const before = html(s.before);
  const after = html(s.after);
  let beforeHtml: string | null = null;
  let afterHtml: string | null = null;
  let note: string | null = null;
  if (state === 'new') {
    // A new screen has no before, so a stored one (any drawing made before
    // this rule) is ignored, and nothing can be marked as changed.
    if (after === null) return null;
    afterHtml = withoutMarks(after);
    note = NEW_SCREEN_NOTE;
  } else if (state === 'removed') {
    if (before === null) return null;
    beforeHtml = withoutMarks(before);
    note = REMOVED_SCREEN_NOTE;
  } else {
    if (after === null) return null;
    if (before === null) {
      afterHtml = after;
      note = NO_BEFORE_NOTE;
    } else if (!hasMarks(after) && sameDrawing(before, after)) {
      // Never two identical pictures.
      afterHtml = after;
      note = NO_VISIBLE_DIFFERENCE_NOTE;
    } else {
      beforeHtml = before;
      afterHtml = after;
    }
  }
  const fromPath = typeof s.fromPath === 'string' && s.fromPath ? s.fromPath : null;
  return {
    path: s.path,
    componentName,
    state,
    stateLabel: SCREEN_STATE_LABELS[state],
    isNew: state === 'new',
    caption: componentName ? `${s.path} · ${componentName}` : s.path,
    beforeHtml,
    afterHtml,
    note,
    movedFrom: state === 'changed' && fromPath ? movedFromLine(fromPath) : null,
    docHeight: frameDocHeight(beforeHtml === null ? null : s.before?.heightPx, afterHtml === null ? null : s.after?.heightPx),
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
  /** False when the suggestion did not apply. Nothing is drawn or offered for it. */
  applied?: boolean;
}

/** What the mockup block shows. Covers every state in the spec's table. */
export function mockupBlockState(input: MockupStateInput): MockupBlockState {
  if (!hasDrawableScreens(input.uiFiles)) return { kind: 'hidden' };
  // Before any stored drawing: one drawn from a suggestion that did not apply
  // was drawn from empty files, so it is not shown either.
  if (input.applied === false) return { kind: 'not_applicable', ...NOT_APPLICABLE };
  const m = (input.mockup ?? null) as {
    status?: unknown;
    screens?: unknown;
    notDrawn?: unknown;
    completedAt?: unknown;
    outdated?: unknown;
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
      ? (m.screens as MockupScreen[]).map((s) => screenView(s, input.uiFiles)).filter((s): s is ScreenView => s !== null)
      : [];
    if (screens.length > 0) {
      return {
        kind: 'ready',
        screens,
        guessed: screens.some((s) => s.assumptions.length > 0 || s.unreadable.length > 0),
        notDrawnLine: notDrawnLine(m.notDrawn),
        completedAt: typeof m.completedAt === 'string' ? m.completedAt : null,
        outdated: m.outdated === true,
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

export interface ScreenLayout {
  /** Before and After are shown as a pair. False: one picture takes the full width. */
  showBefore: boolean;
  /** The one line beside a single picture, or null. */
  note: string | null;
}

type PairFields = Pick<ScreenView, 'beforeHtml'> & Partial<Pick<ScreenView, 'afterHtml' | 'note' | 'isNew'>>;

/** True when the screen is shown as a Before and After pair. */
function isPair(screen: PairFields): boolean {
  return screen.beforeHtml !== null && screen.afterHtml !== null;
}

/**
 * How one screen is laid out: a pair, or one picture under one line. The line
 * is the view's own (new, removed, no visible difference, no readable before).
 */
export function screenLayout(screen: PairFields): ScreenLayout {
  if (isPair(screen)) return { showBefore: true, note: null };
  return { showBefore: false, note: screen.note ?? (screen.isNew ? NEW_SCREEN_NOTE : NO_BEFORE_NOTE) };
}

export type ScreenSide = 'before' | 'after';

/** What the thumbnail and the large view show first. */
export const DEFAULT_SIDE: ScreenSide = 'after';

/** The Before | After switch is offered only for a pair. */
export function showSideSwitch(screen: PairFields): boolean {
  return isPair(screen);
}

/** The side actually shown: the one picture there is, or the requested side of a pair. */
export function visibleSide(screen: PairFields, requested: ScreenSide): ScreenSide {
  if (screen.afterHtml === null) return 'before';
  return requested === 'before' && isPair(screen) ? 'before' : 'after';
}

/**
 * The side an arrow key flips to in the large view, or null when the key is
 * not ours (so it keeps its usual job). Left is Before and Right is After,
 * the order of the switch's buttons. Focus is never moved.
 */
export function sideForKey(key: string, screen: PairFields): ScreenSide | null {
  if (!showSideSwitch(screen)) return null;
  if (key === 'ArrowLeft') return 'before';
  if (key === 'ArrowRight') return 'after';
  return null;
}

export interface ScreenPager {
  /** The index to show, kept inside the list. */
  index: number;
  /** "1 of 3", or null for a single screen (no controls are shown). */
  label: string | null;
  canPrevious: boolean;
  canNext: boolean;
}

export function screenPager(count: number, index: number): ScreenPager {
  const n = Math.max(0, Math.floor(count));
  const i = n === 0 ? 0 : Math.min(n - 1, Math.max(0, Math.floor(Number.isFinite(index) ? index : 0)));
  return { index: i, label: n > 1 ? `${i + 1} of ${n}` : null, canPrevious: i > 0, canNext: i < n - 1 };
}

export type LargeViewMode = 'switch' | 'side_by_side';

/** Side by side is offered only for a screen with a before, in a body wide enough. */
export function sideBySideOffered(screen: PairFields, bodyWidth: number | null | undefined): boolean {
  return showSideSwitch(screen) && canSideBySide(bodyWidth);
}

/** The mode the large view renders: the remembered choice, when it is still offered; otherwise Switch. */
export function effectiveMode(
  chosen: LargeViewMode,
  screen: PairFields,
  bodyWidth: number | null | undefined,
): LargeViewMode {
  return chosen === 'side_by_side' && sideBySideOffered(screen, bodyWidth) ? 'side_by_side' : 'switch';
}

/**
 * Why a drawing looks generic, said by us rather than left to the drawing's
 * own notes. Null when the frame has the project's tokens to draw with. The
 * frame resolves var(--name) only from the profile's tokens, so "usable" is
 * exactly "the frame has at least one token".
 */
export function neutralStylingNote(
  profile: { status?: unknown; enabled?: unknown; tokens?: FrameTokens | null } | null | undefined,
  /** B2: false while the profile request is in flight, so the line never flashes on load. */
  loaded = true,
): string | null {
  if (!loaded) return null;
  if (!profile || profile.status !== 'ready') return NEUTRAL_STYLING_NOTE;
  if (profile.enabled === false) return NEUTRAL_STYLING_OFF_NOTE;
  return rootTokenBlock(profile.tokens ?? null) === '' ? NEUTRAL_STYLING_NO_TOKENS_NOTE : null;
}

/**
 * B6: the tokens the frame may use. Only a profile that is ready and turned
 * on, the same rule the server applies to the drawing itself; anything else
 * draws with neutral styling.
 */
export function frameTokens(
  profile: { status?: unknown; enabled?: unknown; tokens?: FrameTokens | null } | null | undefined,
): FrameTokens | null {
  if (!profile || profile.status !== 'ready' || profile.enabled === false) return null;
  return profile.tokens ?? null;
}

/** A9: the line above the frames, or null. Nothing is said before a table exists. */
export function behaviorConflictNote(tableHasLikelyConcern: boolean): string | null {
  return tableHasLikelyConcern ? BEHAVIOR_CONFLICT_NOTE : null;
}

/** Where a workspace admin sets the profile up: the project's UI style tab. */
export function profileSetupHref(projectId: number): string {
  return `/p/${projectId}/settings?tab=ui-style`;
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
