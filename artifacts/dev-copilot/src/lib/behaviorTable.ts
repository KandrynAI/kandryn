/**
 * Display logic for the Business behavior area's behavior table (change
 * preview step 3).
 *
 * Pure, for the reason `changePreview.ts` and `screenMockup.ts` are: a `.tsx`
 * cannot be tested by the dev-copilot runner. The component owns markup,
 * focus and the one request; every decision about what to show lives here.
 *
 * Nothing in the table was run. Every value is an agent's reading of the
 * change against the acceptance criteria, and every value says so: "Expected"
 * as a word, or "Not established". The table never blocks a commit and has no
 * effect on ranking, and no copy here says or implies otherwise, including on
 * a run that was committed before the table was prepared.
 */

import { EXPECTED_LABEL } from './screenMockup.ts';
import type {
  BehaviorConcern,
  BehaviorCriterion,
  BehaviorNotReadReason,
  BehaviorRow,
  BehaviorValue,
  ChangePreviewFile,
} from '../../../../shared/types/changePreview.ts';

// --- copy -------------------------------------------------------------------

export const BEHAVIOR_TITLE = 'Behavior table';
export const READING_NOTE =
  "Expected values are Kandryn's reading of the change against the acceptance criteria. Nothing has been run.";
export { EXPECTED_LABEL };
export const NOT_ESTABLISHED = 'Not established';
/** A Before that cannot exist: every file the row relies on is created by this change. */
export const NEW_IN_CHANGE_LABEL = 'New in this change';
export const PARTLY_ESTABLISHED = 'Partly established';
export const NO_CHANGE_LABEL = 'No change';
export const COST_NOTE = 'Preparing the table makes one agent call on the key this run used.';
export const NOT_REQUESTED_NOTE = 'No behavior table has been prepared for this suggestion.';
export const PREPARE_BUTTON = 'Prepare behavior table';
export const PREPARE_AGAIN_BUTTON = 'Prepare again';
export const TRY_AGAIN_BUTTON = 'Try again';
export const PREPARING_NOTE = 'Preparing the table';
/** A table prepared before a commit that placed this change onto newer code. */
export const OUTDATED_NOTE = 'This change was placed onto newer code after this table was prepared. Prepare again to see it as it now stands.';
export const NOT_OWNER_NOTE = 'Only the run owner can prepare a behavior table.';
export const NO_CRITERIA_NOTE = 'This work item has no acceptance criteria, so no scenario is tied to one.';
export const CRITERIA_LABEL = 'Acceptance criteria';
export const ASSUMPTIONS_LABEL = 'Assumed';
export const NOT_READ_LABEL = 'Not read';
export const TRIMMED_NOTE = "Part of this table was cut to fit Kandryn's limits.";
export const CRITERIA_CAPPED_NOTE = 'Only the first 20 acceptance criteria are numbered.';
export const OPEN_LARGER = 'Open larger';
export const BEFORE_LABEL = 'Before';
export const AFTER_LABEL = 'After';
/** The dialog's columns. The criterion is each group's heading, so it is not repeated per row. */
export const COLUMN_HEADERS = ['Scenario', 'Before', 'After', 'Basis'] as const;
export const OTHER_BEHAVIOR_GROUP = 'Other behavior';
export const CONCERNS_TITLE = 'Worth checking before commit';
/** A4: once the run is committed there is no "before commit" left. */
export const CONCERNS_TITLE_COMMITTED = 'Worth checking';
/** A3: added to the first line when any concern is likely. Our words, never the agent's. */
export const CONCERNS_LIKELY_SENTENCE = 'The most serious may stop this change from working.';
/** Concerns carry the same basis as the rows: a reading, not a result. */
export const CONCERNS_NOTE = "Expected: Kandryn's reading of the change. Nothing has been run.";
export const SEVERITY_LABELS: Record<BehaviorConcern['severity'], string> = { likely: 'Likely', check: 'Check' };
export type CoverageState = 'shown' | 'partly' | 'none';
/** Never "satisfied", "met" or "passed": a reading of the code shows, it does not prove. */
export const COVERAGE_WORDS: Record<CoverageState, string> = {
  shown: 'shown',
  partly: 'partly shown',
  none: 'no scenario',
};
/** Matches the server's `behavior_not_applicable`. */
export const NOT_APPLICABLE = {
  sentence: 'This suggestion did not apply, so there is no behavior to describe.',
  action: 'Select a suggestion that applied, or re-run this item.',
};
/** Used only when a failed record arrives with no sentence of its own. Matches the server's `behavior_failed`. */
export const FALLBACK_FAILURE = { sentence: 'The behavior table could not be prepared.', action: 'Try again.' };

const NOT_READ_REASONS: Record<BehaviorNotReadReason, string> = {
  limit: 'six files are read per table',
  too_large: 'too large to send',
  deleted: 'removed in this change',
  unreadable: 'could not be read',
  excluded: 'tests, documents and lockfiles are not read',
};

// --- views ------------------------------------------------------------------

export interface ValueView {
  /** The value, or "Not established". */
  text: string;
  unknown: boolean;
  /** Why it is unknown, or a short qualifier. */
  note: string | null;
}

export interface RowView {
  scenario: string;
  before: ValueView;
  after: ValueView;
  criterion: number | null;
  /** "AC 2", or null. */
  criterionLabel: string | null;
  /** The text of that criterion from the stored list, or null. */
  criterionText: string | null;
  /** A word, never a colour alone: "Expected", "Partly established" or "Not established". */
  basisLabel: string;
  /** Both values expected and identical. */
  noChange: boolean;
  files: string[];
}

export interface ConcernView {
  text: string;
  files: string[];
  likely: boolean;
  /** "Likely" or "Check": a word, never a colour alone. */
  severityLabel: string;
}

export interface CoverageItem {
  n: number;
  state: CoverageState;
  /** "AC 3 partly shown". */
  label: string;
  /** Amber for "partly shown" and "no scenario" only. */
  caution: boolean;
}

export interface RowGroup {
  /** Null for the last group, rows tied to no criterion. */
  criterion: number | null;
  /** "AC 2: Delays are recorded on the claim.", or "Other behavior". */
  heading: string;
  rows: RowView[];
}

export type BehaviorBlockState =
  | { kind: 'hidden' }
  | { kind: 'not_applicable'; sentence: string; action: string }
  | { kind: 'not_requested'; noCriteria: boolean; canPrepare: boolean; ownerOnly: boolean; noKeyMessage: string | null }
  | { kind: 'preparing' }
  | {
      kind: 'ready';
      rows: RowView[];
      criteria: BehaviorCriterion[];
      noCriteria: boolean;
      criteriaCapped: boolean;
      /** One entry per criterion, in criterion order. Empty with no criteria. */
      coverage: CoverageItem[];
      /** The dialog's rows, grouped under their criterion. */
      groups: RowGroup[];
      /** Likely first. Empty for a table prepared before concerns existed. */
      concerns: ConcernView[];
      assumptions: string[];
      notRead: string[];
      trimmed: boolean;
      completedAt: string | null;
      /** Prepared before a commit re-applied the change onto newer code. */
      outdated: boolean;
      canPrepare: boolean;
      ownerOnly: boolean;
      noKeyMessage: string | null;
    }
  | {
      kind: 'failed' | 'too_large';
      sentence: string;
      action: string;
      canPrepare: boolean;
      ownerOnly: boolean;
      noKeyMessage: string | null;
    };

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

/** A stored value as shown. Anything but an "expected" value with text reads as "Not established", never blank. */
export function valueView(v: Partial<BehaviorValue> | null | undefined): ValueView {
  if (v?.newInChange === true) return NEW_IN_CHANGE_VIEW;
  const note = str(v?.note);
  const text = str(v?.value);
  if (v?.basis === 'expected' && text !== null) return { text, unknown: false, note };
  return { text: NOT_ESTABLISHED, unknown: true, note };
}

export function criterionLabel(n: number | null): string | null {
  return typeof n === 'number' ? `AC ${n}` : null;
}

/** The text of criterion `n` from the stored list, for the "AC 2" expansion. */
export function criterionText(criteria: BehaviorCriterion[], n: number | null): string | null {
  if (n === null) return null;
  return criteria.find((c) => c.n === n)?.text ?? null;
}

function basisLabel(before: ValueView, after: ValueView): string {
  if (!before.unknown && !after.unknown) return EXPECTED_LABEL;
  if (before.unknown && after.unknown) return NOT_ESTABLISHED;
  return PARTLY_ESTABLISHED;
}

const NEW_IN_CHANGE_VIEW: ValueView = { text: NEW_IN_CHANGE_LABEL, unknown: false, note: null };

/**
 * One row as shown. `createdPaths` are the change's created files: a row
 * citing only those has no Before, so a table prepared before Kandryn stored
 * that (or any value the agent wrote there) reads "New in this change".
 */
export function rowView(r: BehaviorRow, criteria: BehaviorCriterion[], createdPaths: ReadonlySet<string> = new Set()): RowView | null {
  if (!r || typeof r.scenario !== 'string' || r.scenario.trim() === '') return null;
  const files = Array.isArray(r.files) ? r.files.filter((f): f is string => typeof f === 'string') : [];
  const allNew = files.length > 0 && files.every((f) => createdPaths.has(f));
  const before = allNew ? NEW_IN_CHANGE_VIEW : valueView(r.before);
  const after = valueView(r.after);
  const n = typeof r.criterion === 'number' && criteria.some((c) => c.n === r.criterion) ? r.criterion : null;
  return {
    scenario: r.scenario,
    before,
    after,
    criterion: n,
    criterionLabel: criterionLabel(n),
    criterionText: criterionText(criteria, n),
    basisLabel: basisLabel(before, after),
    noChange: !before.unknown && !after.unknown && before.text.trim() === after.text.trim(),
    files,
  };
}

/**
 * Each criterion's coverage, from its rows. "shown" needs at least one row
 * whose before and after are both established; rows that each carry an
 * unknown value only "partly show" it, so a criterion is never counted as
 * covered by a row whose result depends on code that was not read.
 */
export function coverage(criteria: BehaviorCriterion[], rows: RowView[]): CoverageItem[] {
  return criteria.map(({ n }) => {
    const mine = rows.filter((r) => r.criterion === n);
    const state: CoverageState =
      mine.length === 0 ? 'none' : mine.some((r) => !r.before.unknown && !r.after.unknown) ? 'shown' : 'partly';
    return { n, state, label: `AC ${n} ${COVERAGE_WORDS[state]}`, caution: state !== 'shown' };
  });
}

/** Rows under their criterion, in criterion order; rows with none go last under "Other behavior". */
export function groupRows(rows: RowView[], criteria: BehaviorCriterion[]): RowGroup[] {
  const groups: RowGroup[] = [];
  for (const c of criteria) {
    const mine = rows.filter((r) => r.criterion === c.n);
    if (mine.length > 0) groups.push({ criterion: c.n, heading: `AC ${c.n}: ${c.text}`, rows: mine });
  }
  const other = rows.filter((r) => r.criterion === null);
  if (other.length > 0) groups.push({ criterion: null, heading: OTHER_BEHAVIOR_GROUP, rows: other });
  return groups;
}

/** A4: the block's title, by whether the run has been committed. */
export function concernsTitle(committed: boolean): string {
  return committed ? CONCERNS_TITLE_COMMITTED : CONCERNS_TITLE;
}

/**
 * A3: the plain first line above the concerns, from our own code: a count,
 * and one fixed sentence when any of them is likely. Null with no concerns.
 */
export function concernsLead(concerns: ReadonlyArray<{ likely: boolean }>): string | null {
  const n = concerns.length;
  if (n === 0) return null;
  const count = n === 1 ? '1 thing to check.' : `${n} things to check.`;
  return concerns.some((c) => c.likely) ? `${count} ${CONCERNS_LIKELY_SENTENCE}` : count;
}

/**
 * A9: whether a suggestion's stored behavior table is ready and holds at
 * least one likely concern. No table, or one not ready yet, is false.
 */
export function hasLikelyConcern(preview: unknown): boolean {
  const detail = behaviorKindOf(preview)?.detail as { table?: { status?: unknown; concerns?: unknown } } | null | undefined;
  const t = detail?.table;
  if (t?.status !== 'ready') return false;
  return concernViews(t.concerns).some((c) => c.likely);
}

/** Stored concerns as shown, likely first. Anything malformed is skipped; an old table has none. */
export function concernViews(list: unknown): ConcernView[] {
  if (!Array.isArray(list)) return [];
  const out: ConcernView[] = [];
  for (const c of list as Array<Partial<BehaviorConcern> | null>) {
    const text = str(c?.text);
    if (!text) continue;
    const likely = c?.severity === 'likely';
    const files = Array.isArray(c?.files) ? c.files.filter((f): f is string => typeof f === 'string') : [];
    out.push({ text, files, likely, severityLabel: likely ? SEVERITY_LABELS.likely : SEVERITY_LABELS.check });
  }
  return [...out.filter((c) => c.likely), ...out.filter((c) => !c.likely)];
}

/** "src/days.ts: six files are read per table". */
export function notReadLines(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list as Array<{ path?: unknown; reason?: unknown }>) {
    const reason = NOT_READ_REASONS[item?.reason as BehaviorNotReadReason];
    if (typeof item?.path === 'string' && reason) out.push(`${item.path}: ${reason}`);
  }
  return out;
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
}

function criteriaOf(v: unknown): BehaviorCriterion[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (c): c is BehaviorCriterion => !!c && typeof (c as BehaviorCriterion).n === 'number' && typeof (c as BehaviorCriterion).text === 'string',
  );
}

export interface BehaviorStateInput {
  /** The behavior kind's files. No files, no table block. */
  behaviorFiles: ChangePreviewFile[] | null | undefined;
  /** `detail.table` as served by GET /runs/:id (failure already turned into copy). */
  table: unknown;
  isOwner: boolean;
  /** Set after a request was refused for want of an agent key. */
  noKeyMessage: string | null;
  /** A request from this page is in flight. */
  requestPending: boolean;
  /** The last request from this page failed for a reason other than a missing key. */
  requestFailed?: boolean;
  /** False when the suggestion did not apply. */
  applied?: boolean;
  /** From the run's work item, before any table exists. Null when not known. */
  hasAcceptanceCriteria?: boolean | null;
}

/** What the behavior table block shows. Covers every state in the spec's table. */
export function behaviorBlockState(input: BehaviorStateInput): BehaviorBlockState {
  if (!Array.isArray(input.behaviorFiles) || input.behaviorFiles.length === 0) return { kind: 'hidden' };
  // Before any stored table: one prepared from a suggestion that did not apply is not shown.
  if (input.applied === false) return { kind: 'not_applicable', ...NOT_APPLICABLE };
  const t = (input.table ?? null) as {
    status?: unknown;
    rows?: unknown;
    criteria?: unknown;
    criteriaCapped?: unknown;
    concerns?: unknown;
    assumptions?: unknown;
    notRead?: unknown;
    trimmed?: unknown;
    completedAt?: unknown;
    outdated?: unknown;
    failure?: { sentence?: unknown; action?: unknown } | null;
  } | null;
  if (input.requestPending || t?.status === 'preparing') return { kind: 'preparing' };

  const ownerOnly = !input.isOwner;
  const noKeyMessage = input.isOwner ? input.noKeyMessage : null;
  const canPrepare = input.isOwner && !noKeyMessage;
  const common = { canPrepare, ownerOnly, noKeyMessage };

  if (input.requestFailed && t?.status !== 'ready' && t?.status !== 'failed' && t?.status !== 'too_large') {
    return { kind: 'failed', ...FALLBACK_FAILURE, ...common };
  }

  if (t?.status === 'ready') {
    const criteria = criteriaOf(t.criteria);
    const created = new Set((input.behaviorFiles ?? []).filter((f) => f?.op === 'create').map((f) => f.path));
    const rows = Array.isArray(t.rows)
      ? (t.rows as BehaviorRow[]).map((r) => rowView(r, criteria, created)).filter((r): r is RowView => r !== null)
      : [];
    if (rows.length > 0) {
      return {
        kind: 'ready',
        rows,
        criteria,
        noCriteria: criteria.length === 0,
        criteriaCapped: t.criteriaCapped === true,
        coverage: coverage(criteria, rows),
        groups: groupRows(rows, criteria),
        concerns: concernViews(t.concerns),
        assumptions: strings(t.assumptions),
        notRead: notReadLines(t.notRead),
        trimmed: t.trimmed === true,
        completedAt: typeof t.completedAt === 'string' ? t.completedAt : null,
        outdated: t.outdated === true,
        ...common,
      };
    }
  }
  if (t?.status === 'failed' || t?.status === 'too_large' || t?.status === 'ready') {
    const sentence = typeof t.failure?.sentence === 'string' ? t.failure.sentence : FALLBACK_FAILURE.sentence;
    const action = typeof t.failure?.action === 'string' ? t.failure.action : FALLBACK_FAILURE.action;
    return { kind: t.status === 'too_large' ? 'too_large' : 'failed', sentence, action, ...common };
  }
  return { kind: 'not_requested', noCriteria: input.hasAcceptanceCriteria === false, ...common };
}

/** "Prepared 11 Dec 2026, 14:05", or null. Says when, never that it was seen before a commit. */
export function preparedAtLabel(iso: string | null, locale?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `Prepared ${d.toLocaleString(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
}

/** The behavior kind of a suggestion's stored preview, or null. */
function behaviorKindOf(preview: unknown): { detail?: unknown } | null {
  const kinds = (preview as { kinds?: unknown } | null)?.kinds;
  if (!Array.isArray(kinds)) return null;
  return (kinds.find((k) => (k as { kind?: unknown } | null)?.kind === 'behavior') as { detail?: unknown } | undefined) ?? null;
}

/**
 * Whether any suggestion has a table being prepared, so the run page keeps
 * polling until it settles. A stale claim is served by the server as failed,
 * so this cannot poll for ever.
 */
export function anyBehaviorPreparing(suggestions: ReadonlyArray<{ preview?: unknown }> | null | undefined): boolean {
  return (suggestions ?? []).some((s) => {
    const detail = behaviorKindOf(s?.preview)?.detail as { table?: { status?: unknown } } | null | undefined;
    return detail?.table?.status === 'preparing';
  });
}
