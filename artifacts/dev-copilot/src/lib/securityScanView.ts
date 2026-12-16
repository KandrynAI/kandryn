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
  scanAgainRefusal,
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
 * Whether "Scan again" is offered. Not while a scan runs, not on a gate an
 * admin overrode, and not on a gate a critical or high finding blocks: a
 * blocked result is cleared only by the override. The rule is the server's
 * (`scanAgainRefusal`), which refuses the same scans.
 */
export function canScanAgain(run: {
  securityScanStatus?: string | null;
  securityGate?: string | null;
  securityScan?: Pick<AegisScanResult, 'gateDecision' | 'findings'> | null;
}): boolean {
  if (run.securityScanStatus !== 'done' || !run.securityScan) return false;
  return scanAgainRefusal(run) === null;
}

/**
 * The rule a finding was checked against and its OWASP 2025 category (SD-2),
 * as one muted line: "CORE-01 · A05:2025 - Injection". Null when the finding
 * has neither, which is every finding from before SD-2, so those read exactly
 * as they always did.
 */
export function ruleTagLine(f: { ruleId?: string | null; owasp2025?: string | null }): string | null {
  const parts = [f.ruleId, f.owasp2025].filter((p): p is string => typeof p === 'string' && p.trim() !== '');
  return parts.length ? parts.join(' · ') : null;
}
