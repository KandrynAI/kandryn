/**
 * What the run page says about a security scan (SEC-1). The counting and the
 * gate wording are the shared ones (shared/types/aegisCounts.ts), so the page,
 * the pull request status and the reports agree. Kept out of the .tsx so it can
 * be tested.
 */
import {
  countFindings,
  describeRanges,
  orderFindings,
  originLabel,
} from '../../../../shared/types/aegisCounts.ts';
import type { AegisFinding, AegisScanResult } from '../services/api';

export { orderFindings, originLabel };

/** The header over the findings list: "2 new · 1 already in the file". Observations are never in it. */
export function findingsHeader(findings: readonly AegisFinding[]): string {
  const c = countFindings(findings);
  const parts: string[] = [];
  if (c.new.total) parts.push(`${c.new.total} new`);
  if (c.unlabelled.total) parts.push(`${c.unlabelled.total} ${c.unlabelled.total === 1 ? 'finding' : 'findings'}`);
  if (c.existing.total) parts.push(`${c.existing.total} already in the file`);
  return parts.length ? parts.join(' · ') : 'No findings';
}

/** One amber line per partly scanned file. */
export function partialLines(scan: Pick<AegisScanResult, 'partialFiles'>): string[] {
  return (scan.partialFiles ?? []).map(
    (p) => `Partly scanned: ${p.filePath}. Not scanned for lack of space: ${describeRanges(p.unsentRanges)}.`,
  );
}

/** The observations list's title, with its count. */
export function observationsTitle(n: number): string {
  return `Observations (not findings) · ${n}`;
}

/**
 * Whether "Scan again" is offered. Not while a scan runs, and not on a gate an
 * admin overrode: the override stands on the findings it was given, and the
 * server refuses it too.
 */
export function canScanAgain(run: {
  securityScanStatus?: string | null;
  securityGate?: string | null;
  securityScan?: Pick<AegisScanResult, 'gateDecision'> | null;
}): boolean {
  if (run.securityScanStatus !== 'done' || !run.securityScan) return false;
  return !(run.securityGate === 'approved' && run.securityScan.gateDecision === 'blocked');
}
