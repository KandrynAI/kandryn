/**
 * The repository page's neutral line about an M (MUMPS) repository (M-1).
 * The server decides whether model work may run here (the workspace's M
 * support and the generation switch) and sends the sentence; this only lays
 * it out. Nothing at all for a repository that is not M. In `lib/` because a
 * `.tsx` cannot be tested here.
 */
export interface MRepositoryState {
  state: 'ready' | 'not_enabled' | 'not_ready';
  sentence: string | null;
}

export const M_REPOSITORY_LINE = 'This is an M (MUMPS) repository.';

export function mRepositoryLines(view: MRepositoryState | null | undefined): string[] | null {
  if (!view || typeof view !== 'object') return null;
  const lines = [M_REPOSITORY_LINE];
  if (view.state !== 'ready' && typeof view.sentence === 'string' && view.sentence) lines.push(view.sentence);
  return lines;
}
