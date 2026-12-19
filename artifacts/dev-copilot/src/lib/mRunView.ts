/**
 * The run page's M blocks (M-3a). The server writes every line; this decides
 * which blocks show, in what order, and the headings. Nothing here, and
 * nothing the server sends, calls an M change compliant, correct or safe. In
 * `lib/` because a `.tsx` cannot be tested here.
 */
import type { MChangeView } from '@/services/api';
import { agentDisplay } from './agents.ts';

export const M_CHECKS_HEADING = 'Checks only a person can do for this M change';
export const M_NEEDED_HEADING = 'Needed, not made by Kandryn';
export const M_NEEDED_NOTE = 'Kandryn does not make these. Make each one by hand in your own account.';

export interface MBlock {
  key: 'notes' | 'needed' | 'checks';
  heading: string | null;
  intro: string | null;
  lines: string[];
}

/** Past this many characters a needed item is shortened on screen (M-3e); the report has it all. */
export const NEEDED_SCREEN_MAX = 600;
export const NEEDED_MORE = '(more in the report)';

/** A needed item as the page shows it: whole, or cut at a word and pointing to the report. Never cut inside a word. */
export function neededForScreen(line: string, max = NEEDED_SCREEN_MAX): string {
  if (line.length <= max) return line;
  const head = line.slice(0, max + 1);
  const space = head.lastIndexOf(' ');
  const cut = (space > 0 ? head.slice(0, space) : line.slice(0, max)).replace(/[\s,;:.]+$/, '');
  return `${cut} ${NEEDED_MORE}`;
}

/**
 * The amber blocks for one suggestion, empty ones left out. Notes first, then
 * the needed list, then the checks. `shownElsewhere`: needed items already on
 * the page (the "No code change proposed" panel), left out here so no item
 * shows twice (M-3e); a check repeating a needed item is left out too.
 */
export function mBlocks(view: MChangeView | null | undefined, shownElsewhere: readonly string[] = []): MBlock[] {
  if (!view) return [];
  const out: MBlock[] = [];
  const seen = new Set(shownElsewhere);
  const needed = view.needed.filter((n) => {
    if (seen.has(n)) return false;
    seen.add(n);
    return true;
  });
  const checks = view.checks.filter((c) => !view.needed.some((n) => c.endsWith(n)));
  if (view.notes.length) out.push({ key: 'notes', heading: null, intro: null, lines: view.notes });
  if (needed.length) out.push({ key: 'needed', heading: M_NEEDED_HEADING, intro: M_NEEDED_NOTE, lines: needed.map((n) => neededForScreen(n)) });
  if (checks.length) out.push({ key: 'checks', heading: M_CHECKS_HEADING, intro: null, lines: checks });
  return out;
}

/** Words the M blocks must never use about a change. */
export const M_CLAIM_WORDS = /\b(compliant|compliance|correct|correctly|safe|safely|verified|validated|guaranteed)\b/i;

/* ---------------------------------------------------------------- M-3c */

export const NO_CHANGE_HEADING = 'No code change proposed';
export const NO_CHANGE_RUNBOOK_NOTE = 'The reason and the needed list are also in this run\'s runbook.';

interface MaybeDeclined {
  agent: string;
  explanation: string;
  mDeclined?: boolean;
  mDeclinedBy?: 'planner' | 'agent' | null;
  mNotScored?: { code: string; sentence: string; action: string } | null;
  mView?: MChangeView | null;
}

/** Split an M run's suggestions into the declines (no files) and the changes. Every other run: no declines. */
export function splitDeclined<S extends MaybeDeclined>(suggestions: S[]): { declined: S[]; changes: S[] } {
  return {
    declined: suggestions.filter((s) => s.mDeclined === true),
    changes: suggestions.filter((s) => s.mDeclined !== true),
  };
}

export interface DeclineEntry {
  who: string;
  reason: string;
  needed: string[];
}

/** One entry per decline: who said so, the reason as the agent gave it, and the needed list as the server wrote it. */
export function declineEntries(declined: MaybeDeclined[]): DeclineEntry[] {
  // Each needed item once across the panel (M-3e), cut only at a word.
  const seen = new Set<string>();
  return declined.map((s) => ({
    who: s.mDeclinedBy === 'planner' ? 'Planner' : agentDisplay(s.agent).name,
    reason: s.explanation,
    needed: (s.mView?.needed ?? [])
      .filter((n) => {
        if (seen.has(n)) return false;
        seen.add(n);
        return true;
      })
      .map((n) => neededForScreen(n)),
  }));
}

/** The needed items the "No code change proposed" panel already shows, as the server wrote them (uncut). */
export function declinedNeeded(declined: MaybeDeclined[]): string[] {
  return declined.flatMap((s) => s.mView?.needed ?? []);
}

/**
 * What a candidate tab says beside the agent's name (M-3e). On a run that
 * ended as "No code change proposed", and for a decline, the tab says that,
 * never "Not scored" or "Did not apply".
 */
export function candidateTabWords(
  s: { mDeclined?: boolean },
  runNoChange: boolean,
): { noChange: boolean } {
  return { noChange: s.mDeclined === true || runNoChange };
}

/** Why this candidate cannot be committed (an M change ranking never scored), or null. The server refuses with the same copy. */
export function mCommitRefusal(s: MaybeDeclined | null | undefined): { code: string; sentence: string; action: string } | null {
  return s?.mNotScored ?? null;
}
