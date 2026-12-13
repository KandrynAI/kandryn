/**
 * How a security scan is counted and worded (SEC-1). Pure, and shared by the
 * server (the stored gate reason, the pull request status, reports) and the run
 * page, so every place a number appears agrees with every other.
 *
 * Three rules live here and nowhere else:
 * - an informational note is an observation, never a finding: it is not
 *   counted and it never gates (`normalizeAegisScan`);
 * - a "new" finding is one the server labelled `introduced` or `unknown`; one
 *   it labelled `existing` was already in the file (`countFindings`);
 * - the wording follows the gate decision the scan already made. Nothing here
 *   decides the gate (`gateSummary`).
 *
 * The types are structural so the client's own copies of the scan type fit.
 */

export type FindingOriginLike = 'introduced' | 'existing' | 'unknown';

export interface FindingLike {
  severity: string;
  filePath?: string;
  title?: string;
  detail?: string;
  lineRef?: string;
  origin?: FindingOriginLike;
}

export interface ObservationLike {
  filePath: string;
  title: string;
  detail: string;
  lineRef?: string;
}

export interface ScanLike<F extends FindingLike = FindingLike> {
  findings: F[];
  observations?: ObservationLike[];
  gateDecision: 'approved' | 'blocked';
  gateReason: string;
  unscannedFiles?: string[];
  scannedFiles?: string[];
  partialFiles?: Array<{ filePath: string; unsentRanges: Array<[number, number]> }>;
}

export interface SeverityTally {
  critical: number;
  high: number;
  medium: number;
  low: number;
  total: number;
}

export interface FindingCounts {
  /** Introduced by the change, or with no usable location. */
  new: SeverityTally;
  /** Already in the file before the change. */
  existing: SeverityTally;
  /** Scans from before SEC-1 carry no label; these are neither new nor existing. */
  unlabelled: SeverityTally;
}

const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
type CountedSeverity = (typeof SEVERITIES)[number];

function emptyTally(): SeverityTally {
  return { critical: 0, high: 0, medium: 0, low: 0, total: 0 };
}

function isCounted(severity: string): severity is CountedSeverity {
  return (SEVERITIES as readonly string[]).includes(severity);
}

/** Which bucket a finding counts in. `null` for an informational note. */
export function findingBucket(f: FindingLike): keyof FindingCounts | null {
  if (!isCounted(f.severity)) return null;
  if (f.origin === 'existing') return 'existing';
  if (f.origin === 'introduced' || f.origin === 'unknown') return 'new';
  return 'unlabelled';
}

/** Counts by bucket and severity. Informational notes are never counted. */
export function countFindings(findings: readonly FindingLike[]): FindingCounts {
  const out: FindingCounts = { new: emptyTally(), existing: emptyTally(), unlabelled: emptyTally() };
  for (const f of findings) {
    const bucket = findingBucket(f);
    if (!bucket) continue;
    out[bucket][f.severity as CountedSeverity]++;
    out[bucket].total++;
  }
  return out;
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

/** "1 critical and 2 high", "a high" when there is exactly one, over the severe levels only. */
function severePhrase(t: SeverityTally, qualifier: string): string {
  const parts: string[] = [];
  const q = qualifier ? `${qualifier} ` : '';
  if (t.critical) parts.push(`${t.critical} ${q}critical`);
  if (t.high) parts.push(`${t.high} ${q}high`);
  const n = t.critical + t.high;
  return `${parts.join(' and ')} ${plural(n, 'finding', 'findings')}`;
}

function distinctFiles(findings: readonly FindingLike[], bucket: keyof FindingCounts): number {
  const files = new Set<string>();
  for (const f of findings) if (findingBucket(f) === bucket) files.add(f.filePath ?? '');
  return files.size;
}

/**
 * One line saying what the scan decided and what it found, worded from the
 * decision the scan already made. Used for the stored gate reason, the pull
 * request status and the run page.
 *
 * A scan blocked because a file could not be scanned is not worded here: its
 * reason names the files (and whether the scanner declined one), and the
 * caller keeps that text.
 */
export function gateSummary(scan: ScanLike): string {
  const c = countFindings(scan.findings);
  const existingFiles = distinctFiles(scan.findings, 'existing');
  const where = existingFiles > 1 ? 'in these files' : 'in the file';
  const existingTail = c.existing.total
    ? ` ${c.existing.total} already ${where}.`
    : '';
  const partial = scan.partialFiles?.length ?? 0;
  const partialTail = partial ? ` ${partial} ${plural(partial, 'file', 'files')} partly scanned.` : '';

  if (scan.gateDecision === 'blocked') {
    const newSevere = c.new.critical + c.new.high;
    const oldSevere = c.unlabelled.critical + c.unlabelled.high;
    if (newSevere > 0) {
      return `Blocked: ${severePhrase(c.new, 'new')}.${existingTail}${partialTail}`;
    }
    if (oldSevere > 0) {
      return `Blocked: ${severePhrase(c.unlabelled, '')}.${partialTail}`;
    }
    const exSevere = c.existing.critical + c.existing.high;
    if (exSevere > 0) {
      const one = exSevere === 1;
      const sev = c.existing.critical && c.existing.high
        ? `${exSevere} findings, ${c.existing.critical} critical and ${c.existing.high} high,`
        : one
          ? `a ${c.existing.critical ? 'critical' : 'high'} finding`
          : `${exSevere} ${c.existing.critical ? 'critical' : 'high'} findings`;
      const file = existingFiles > 1 ? 'these files' : 'this file';
      return `Blocked by ${sev} that ${one ? 'was' : 'were'} already in ${file}.${partialTail}`;
    }
    // Blocked with no severe finding and no unscanned file cannot come out of
    // the scanner; say only what is true.
    return `Blocked.${partialTail}`;
  }

  const head = c.new.total
    ? `Approved: ${c.new.total} new ${plural(c.new.total, 'finding', 'findings')}, none critical or high.`
    : c.unlabelled.total
      ? `Approved: ${c.unlabelled.total} ${plural(c.unlabelled.total, 'finding', 'findings')}, none critical or high.`
      : 'Approved: no new findings.';
  return `${head}${existingTail}${partialTail}`;
}

/**
 * A scan as every reader should see it, from any era. Informational notes move
 * out of `findings` into `observations`, and the gate reason is reworded from
 * the counts unless the scan was blocked by an unscanned file (that reason
 * names the files and stays). Pure and idempotent; the stored row is never
 * rewritten, so this runs where a scan leaves the server.
 */
export function normalizeAegisScan<S extends ScanLike>(scan: S): S {
  const findings: S['findings'] = [];
  const moved: ObservationLike[] = [];
  for (const f of scan.findings ?? []) {
    if (isCounted(f.severity)) findings.push(f);
    else
      moved.push({
        filePath: f.filePath ?? '',
        title: f.title ?? '',
        detail: f.detail ?? '',
        ...(f.lineRef ? { lineRef: f.lineRef } : {}),
      });
  }
  const observations = [...(scan.observations ?? []), ...moved];
  const out = { ...scan, findings, observations } as S;
  if ((scan.unscannedFiles?.length ?? 0) === 0) out.gateReason = gateSummary(out);
  return out;
}

/** The words a finding's origin is shown with. Null for a scan from before SEC-1. */
export function originLabel(origin: FindingOriginLike | undefined): string | null {
  if (origin === 'introduced') return 'New';
  if (origin === 'existing') return 'Already in the file';
  if (origin === 'unknown') return 'Location not given';
  return null;
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const BUCKET_RANK: Record<keyof FindingCounts, number> = { new: 0, unlabelled: 1, existing: 2 };

/** New findings first, then unlabelled, then those already in the file; by severity within each. Stable. */
export function orderFindings<F extends FindingLike>(findings: readonly F[]): F[] {
  return findings
    .map((f, i) => ({ f, i }))
    .sort((a, b) => {
      const ba = findingBucket(a.f);
      const bb = findingBucket(b.f);
      const ra = ba ? BUCKET_RANK[ba] : 3;
      const rb = bb ? BUCKET_RANK[bb] : 3;
      if (ra !== rb) return ra - rb;
      const sa = SEVERITY_RANK[a.f.severity] ?? 4;
      const sb = SEVERITY_RANK[b.f.severity] ?? 4;
      return sa !== sb ? sa - sb : a.i - b.i;
    })
    .map((x) => x.f);
}

/** "lines 120-180, 300-310" for a partly scanned file. */
export function describeRanges(ranges: ReadonlyArray<readonly [number, number]>): string {
  const parts = ranges.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`));
  const single = ranges.length === 1 && ranges[0][0] === ranges[0][1];
  return `${single ? 'line' : 'lines'} ${parts.join(', ')}`;
}

/**
 * Why a finished scan may not be scanned again, or null when it may. One rule,
 * read by the server's refusal and by the run page's button:
 * - `overridden`: an admin cleared the gate; the override stands on the
 *   findings it was given;
 * - `blocked`: a critical or high finding blocks the gate. Asking the scanner
 *   again could only re-roll it, so a blocked result is cleared by the audited
 *   override and nothing else.
 * A scan blocked only because a file could not be scanned may be scanned again:
 * that is a scan that failed, not a finding. So may an approved scan and a
 * partly scanned one.
 */
export function scanAgainRefusal(run: {
  securityGate?: string | null;
  securityScan?: Pick<ScanLike, 'gateDecision' | 'findings'> | null;
}): 'overridden' | 'blocked' | null {
  const scan = run.securityScan;
  if (!scan || scan.gateDecision !== 'blocked') return null;
  if (run.securityGate === 'approved') return 'overridden';
  const severe = (scan.findings ?? []).some((f) => f.severity === 'critical' || f.severity === 'high');
  return severe ? 'blocked' : null;
}
