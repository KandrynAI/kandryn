/**
 * The run page's M blocks (M-3a). The server writes every line; this decides
 * which blocks show, in what order, and the headings. Nothing here, and
 * nothing the server sends, calls an M change compliant, correct or safe. In
 * `lib/` because a `.tsx` cannot be tested here.
 */
import type { MChangeView } from '@/services/api';

export const M_CHECKS_HEADING = 'Checks only a person can do for this M change';
export const M_NEEDED_HEADING = 'Needed, not made by Kandryn';
export const M_NEEDED_NOTE = 'Kandryn does not make these. Make each one by hand in your own account.';

export interface MBlock {
  key: 'notes' | 'needed' | 'checks';
  heading: string | null;
  intro: string | null;
  lines: string[];
}

/** The amber blocks for one suggestion, empty ones left out. Notes first, then the needed list, then the checks. */
export function mBlocks(view: MChangeView | null | undefined): MBlock[] {
  if (!view) return [];
  const out: MBlock[] = [];
  if (view.notes.length) out.push({ key: 'notes', heading: null, intro: null, lines: view.notes });
  if (view.needed.length) out.push({ key: 'needed', heading: M_NEEDED_HEADING, intro: M_NEEDED_NOTE, lines: view.needed });
  if (view.checks.length) out.push({ key: 'checks', heading: M_CHECKS_HEADING, intro: null, lines: view.checks });
  return out;
}

/** Words the M blocks must never use about a change. */
export const M_CLAIM_WORDS = /\b(compliant|compliance|correct|correctly|safe|safely|verified|validated|guaranteed)\b/i;
