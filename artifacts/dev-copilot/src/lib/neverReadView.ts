import { NEVER_READ_KINDS, type NeverReadKind } from '../../../../shared/types/neverRead.ts';

/**
 * The repository page's one neutral line about files Kandryn never reads
 * (M-0). Kinds and counts only: the server sends no path and no content, and
 * nothing here could show one. Nothing at all when the count is zero or was
 * never taken. In `lib/` because a `.tsx` cannot be tested here.
 */
export interface NeverReadSummaryView {
  total: number;
  kinds: Array<{ kind: string; count: number }>;
}

export interface NeverReadLine {
  headline: string;
  kinds: string;
  reason: string;
}

export const NEVER_READ_REASON =
  'These kinds of files can hold patient records, other real data or secrets, so Kandryn never reads, sends or stores their contents.';

export function neverReadLine(summary: NeverReadSummaryView | null | undefined): NeverReadLine | null {
  if (!summary || !Number.isInteger(summary.total) || summary.total <= 0) return null;
  const parts = (summary.kinds ?? [])
    .filter((k) => Object.prototype.hasOwnProperty.call(NEVER_READ_KINDS, k.kind) && Number.isInteger(k.count) && k.count > 0)
    .map((k) => `${NEVER_READ_KINDS[k.kind as NeverReadKind].label} (${k.count.toLocaleString('en-US')})`);
  if (parts.length === 0) return null;
  const n = summary.total.toLocaleString('en-US');
  return {
    headline:
      summary.total === 1
        ? '1 file in this repository is never read by Kandryn'
        : `${n} files in this repository are never read by Kandryn`,
    kinds: parts.join(', ').replace(/^./, (c) => c.toUpperCase()) + '.',
    reason: NEVER_READ_REASON,
  };
}
