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
export const PARTLY_ESTABLISHED = 'Partly established';
export const NO_CHANGE_LABEL = 'No change';
export const COST_NOTE = 'Preparing the table makes one agent call on the key this run used.';
export const NOT_REQUESTED_NOTE = 'No behavior table has been prepared for this suggestion.';
export const PREPARE_BUTTON = 'Prepare behavior table';
export const PREPARE_AGAIN_BUTTON = 'Prepare again';
export const TRY_AGAIN_BUTTON = 'Try again';
export const PREPARING_NOTE = 'Preparing the table';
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
export const COLUMN_HEADERS = ['Scenario', 'Before', 'After', 'Criterion', 'Basis'] as const;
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
      uncoveredLine: string | null;
      assumptions: string[];
      notRead: string[];
      trimmed: boolean;
      completedAt: string | null;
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

export function rowView(r: BehaviorRow, criteria: BehaviorCriterion[]): RowView | null {
  if (!r || typeof r.scenario !== 'string' || r.scenario.trim() === '') return null;
  const before = valueView(r.before);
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
    files: Array.isArray(r.files) ? r.files.filter((f): f is string => typeof f === 'string') : [],
  };
}

/** "No scenario for AC 3, AC 5", or null. */
export function uncoveredLine(uncovered: unknown): string | null {
  if (!Array.isArray(uncovered)) return null;
  const nums = uncovered.filter((n): n is number => typeof n === 'number');
  return nums.length > 0 ? `No scenario for ${nums.map((n) => `AC ${n}`).join(', ')}` : null;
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
    uncovered?: unknown;
    assumptions?: unknown;
    notRead?: unknown;
    trimmed?: unknown;
    completedAt?: unknown;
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
    const rows = Array.isArray(t.rows)
      ? (t.rows as BehaviorRow[]).map((r) => rowView(r, criteria)).filter((r): r is RowView => r !== null)
      : [];
    if (rows.length > 0) {
      return {
        kind: 'ready',
        rows,
        criteria,
        noCriteria: criteria.length === 0,
        criteriaCapped: t.criteriaCapped === true,
        uncoveredLine: uncoveredLine(t.uncovered),
        assumptions: strings(t.assumptions),
        notRead: notReadLines(t.notRead),
        trimmed: t.trimmed === true,
        completedAt: typeof t.completedAt === 'string' ? t.completedAt : null,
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
