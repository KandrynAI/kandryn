/**
 * What the repository page says about an M repository's routine index
 * (M-2a). The server decides whether there is one (an M repository whose
 * workspace has the M language pack) and sends counts only; this lays them
 * out. In `lib/` because a `.tsx` cannot be tested here.
 */
import type { CodeIndexView } from '@/services/api';

export const AMBER = 'var(--c-amber, #b4802a)';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatDay(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** Should the panel show at all? Only for a repository that gets an index. */
export function showsCodeIndex(view: CodeIndexView | null | undefined): boolean {
  return Boolean(view && typeof view === 'object' && view.applicable === true);
}

/** "Routine index: N routines in P packages, built from commit abc1234 on 17 Dec 2026". */
export function indexLine(view: CodeIndexView): string | null {
  if (!view.applicable || !view.index) return null;
  const i = view.index;
  const commit = i.sourceRef ? i.sourceRef.slice(0, 7) : 'unknown';
  return `Routine index: ${plural(i.routines, 'routine', 'routines')} in ${plural(i.packages, 'package', 'packages')}, built from commit ${commit} on ${formatDay(i.builtAt)}`;
}

/** The three flag counts, each with its word. */
export function flagCounts(view: CodeIndexView): Array<{ label: string; count: number }> {
  if (!view.applicable || !view.index) return [];
  return [
    { label: 'Do not modify', count: view.index.doNotModify },
    { label: 'Compiled', count: view.index.compiled },
    { label: 'With lines that cannot be resolved by reading', count: view.index.unresolved },
  ];
}

/** The state line, one per state. Null for `built`, whose index line says it all. */
export function stateLine(view: CodeIndexView): string | null {
  if (!view.applicable) return null;
  switch (view.state) {
    case 'not_built':
      return 'The routine index has not been built yet. It is built in the background, usually within a few minutes.';
    case 'building': {
      const a = view.active;
      if (!a || a.total == null) return 'Building the routine index. Listing the repository’s files.';
      return `Building the routine index: ${a.done.toLocaleString('en-US')} of ${plural(a.total, 'file', 'files')} read.`;
    }
    case 'partial':
      return `Partly built: ${plural(view.index?.failedFiles ?? 0, 'file', 'files')} could not be read. The rest of the index is used.`;
    case 'failed':
      return view.failure ? `${view.failure.sentence} ${view.failure.action}` : 'The routine index did not finish.';
    case 'built':
      return null;
  }
}

/** The reference a failed build carries, for support. */
export function referenceLine(view: CodeIndexView): string | null {
  if (!view.applicable || view.state !== 'failed' || !view.failure?.reference) return null;
  return `Reference ${view.failure.reference}.`;
}

/** Amber for what needs attention; muted otherwise. Never red. */
export function stateTone(view: CodeIndexView): 'amber' | 'muted' {
  return view.applicable && (view.state === 'failed' || view.state === 'partial') ? 'amber' : 'muted';
}

/** Poll while a build is waiting or running. */
export function isSettling(view: CodeIndexView | null | undefined): boolean {
  return Boolean(view && view.applicable && (view.state === 'building' || view.state === 'not_built'));
}

/** Only an admin sees Rebuild, and not while a build is already running. */
export function showsRebuild(view: CodeIndexView): boolean {
  return view.applicable === true && view.canRebuild === true && view.state !== 'building';
}
