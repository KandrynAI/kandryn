/**
 * The run page's "Standards checks" section for an M candidate (M-4). The
 * server writes every sentence and sorts the findings (refused and fatal
 * first); this decides what shows, and how one finding reads as a line. In
 * `lib/` because a `.tsx` cannot be tested here. Advice for the reviewer:
 * nothing here, or anything the server sends, says a change is compliant,
 * correct or safe, or blocks a commit.
 */
import type { MStandardsLine, MStandardsView } from '@/services/api';

export interface StandardsSection {
  heading: string;
  summary: string;
  /** New in this change, already ordered by the server. */
  newLines: string[];
  /** The collapsed line, or null when nothing was already in the file. */
  existingLine: string | null;
  existingLines: string[];
  /** One line per routine the checks could not run on, with its reference. */
  notCheckedLines: string[];
  notCheckedAction: string | null;
}

/** "ZZXDEMO line 12. Fatal. A string on this line is not closed. Standard section 2.2.5." */
export function findingLine(l: MStandardsLine): string {
  const section = l.section ? ` Standard section ${l.section}.` : '';
  return `${l.routine} line ${l.line}. ${l.severityWord}. ${l.description}${section}`;
}

/** The section for one candidate, or null when the server sent none (any other language, or a server before M-4), or the candidate changed no routine. */
export function standardsSection(view: MStandardsView | null | undefined): StandardsSection | null {
  if (!view) return null;
  // M-3e: no routine was changed, so there is nothing to check and no box.
  if (view.state === 'no_routine') return null;
  const notChecked = view.notChecked ?? [];
  return {
    heading: view.heading,
    summary: view.summary,
    newLines: (view.newFindings ?? []).map(findingLine),
    existingLine: view.existingCount > 0 ? view.existingLine : null,
    existingLines: (view.existing ?? []).map(findingLine),
    notCheckedLines: notChecked.map(
      (n) => `${n.routine}: ${view.notCheckedCopy?.sentence ?? ''}${n.reference ? ` Reference ${n.reference}.` : ''}`.trim(),
    ),
    notCheckedAction: notChecked.length > 0 ? (view.notCheckedCopy?.action ?? null) : null,
  };
}
