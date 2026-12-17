import type {
  DependencyDataAge,
  DependencyFinding,
  DependencyFindingsResult,
  DependencyInventorySummary,
  DependencyLifecycleResult,
  DependencyMatchState,
} from '@/services/api';

/**
 * Display logic and wording for a repository's Dependencies section (SD-1c).
 *
 * In `lib/` because a `.tsx` cannot be tested here. Every state has its own
 * words, and failures come from the server's failureCopy, so no raw error
 * text, SQL or provider reply can reach the screen. Never the word "secure":
 * "no known vulnerabilities" is a statement about the data, not the code.
 *
 * Colour: amber for anything that needs a look, neutral otherwise. No red.
 */

export const AMBER = 'var(--c-amber, #b4802a)';
export const MUTED = 'var(--text-secondary, #8fa39a)';

/** Hosts an advisory link may point at; the server builds the link from the id. */
export const ADVISORY_HOSTS = ['github.com', 'osv.dev'];

export type PanelState =
  | 'not_applicable'
  | 'not_read'
  | 'reading'
  | 'read_failed'
  | 'not_matched'
  | 'matching'
  | 'match_failed'
  | 'matched';

/** What the section shows as its main state. */
export function panelState(r: DependencyFindingsResult): PanelState {
  const inv = r.inventory;
  // M-1: a repository with no package manifest (M) is never shown as checked.
  if (inv.status === 'not_applicable') return 'not_applicable';
  if (!r.matched) {
    if (inv.status === 'none') return inv.requested ? 'reading' : 'not_read';
    if (inv.status === 'reading') return 'reading';
    if (inv.status === 'failed') return 'read_failed';
    return 'not_matched';
  }
  if (r.matched.state === 'failed') return 'match_failed';
  if (r.matched.state === 'not_matched') return r.matching ? 'matching' : 'not_matched';
  return 'matched';
}

export const STATE_WORDS: Record<PanelState, string> = {
  // Shown only when the server sent no sentence of its own (failureCopy's dependency_m_no_manifest).
  not_applicable: 'M has no package manifest, so there is nothing to check.',
  not_read: 'The dependencies of this repository have not been read yet.',
  reading: 'Reading the dependency files. This runs in the background; this page updates when it is done.',
  read_failed: 'The dependency files could not be read.',
  not_matched: 'The packages have been read and are waiting to be compared with the vulnerability data. This usually happens within a few minutes.',
  matching: 'Comparing the packages with the vulnerability data.',
  match_failed: 'The packages could not be compared with the vulnerability data.',
  matched: '',
};

/** Keep asking while something is in progress; stop once settled. */
export function isSettling(r: DependencyFindingsResult | undefined): boolean {
  if (!r) return false;
  const s = panelState(r);
  return s === 'reading' || s === 'not_matched' || s === 'matching' || r.inventory.requested || r.inventory.status === 'reading';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "16 Dec 2026", in UTC, the same on every machine. */
export function formatDay(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

/** The top line: packages read, then each count that is not zero. */
export function topLine(t: DependencyFindingsResult['totals']): string[] {
  const parts = [plural(t.packages, 'package read', 'packages read')];
  parts.push(`${t.affected.toLocaleString('en-US')} affected`);
  parts.push(`${t.possiblyAffected.toLocaleString('en-US')} possibly affected`);
  parts.push(`${t.exploited.toLocaleString('en-US')} known to be exploited`);
  parts.push(`${t.malicious.toLocaleString('en-US')} malicious`);
  parts.push(plural(t.pastEndOfLife, 'runtime or framework past end of life', 'runtimes or frameworks past end of life'));
  return parts;
}

/** The nothing-found sentence. Never "secure". */
export function nothingFoundLine(t: DependencyFindingsResult['totals']): string | null {
  if (t.affected + t.possiblyAffected > 0) return null;
  return `No known vulnerabilities in ${plural(t.packages, 'package', 'packages')}.`;
}

export function refreshedLine(data: DependencyFindingsResult['data']): string {
  if (data.neverLoaded.length) return 'Vulnerability data has not finished loading yet, so these results may be incomplete.';
  return data.refreshedAt ? `Vulnerability data last refreshed ${formatDay(data.refreshedAt)}` : 'Vulnerability data has not loaded yet.';
}

/** Amber: any source used is older than 3 days, naming how old. */
export function staleLine(data: DependencyFindingsResult['data']): string | null {
  const old = data.stale.filter((s: DependencyDataAge) => s.ageDays != null);
  if (!old.length) return null;
  const named = old.map((s) => `${s.label} ${plural(s.ageDays!, 'day', 'days')} old`).join(', ');
  return `Some vulnerability data is out of date: ${named}. Recent advisories may be missing.`;
}

/** Amber: some files in the read could not be read. */
export function partialLine(r: DependencyFindingsResult): string | null {
  const n = r.matched?.unreadFiles ?? 0;
  if (r.matched?.status !== 'partial' && n === 0) return null;
  return n > 0
    ? `${plural(n, 'dependency file', 'dependency files')} could not be read, so some packages may be missing from this list.`
    : 'Some dependency files were read only in part, so some packages may be missing from this list.';
}

/** Neutral: what Kandryn does not check yet, with the count. */
export function notCheckedLine(r: DependencyFindingsResult): string | null {
  const parts: string[] = [];
  if (r.totals.notCheckedPackages > 0) parts.push(plural(r.totals.notCheckedPackages, 'package', 'packages'));
  if (r.totals.notCheckedFiles > 0) parts.push(plural(r.totals.notCheckedFiles, 'file', 'files'));
  if (!parts.length) return null;
  return `Not checked: ${parts.join(' and ')} in an ecosystem or file format Kandryn does not check yet.`;
}

/** Amber: the latest read failed while older results are shown. */
export function olderResultsLine(r: DependencyFindingsResult): string | null {
  if (!r.matched || r.inventory.status !== 'failed' || !r.inventory.readAt) return null;
  return `The latest read on ${formatDay(r.inventory.readAt)} did not complete. Showing the read from ${formatDay(r.matched.readAt)}.`;
}

export const STATE_LABEL: Record<DependencyMatchState, string> = {
  affected: 'Affected',
  possibly_affected: 'Possibly affected',
  not_comparable: 'Could not compare',
};

export const STATE_HINT: Record<DependencyMatchState, string> = {
  affected: 'The version in use is inside the advisory\u2019s affected versions.',
  possibly_affected: 'Only a range is declared, and part of that range is affected.',
  not_comparable: 'The version, or the advisory\u2019s range, could not be read, so this is neither safe nor affected.',
};

export function stateColor(state: DependencyMatchState): string {
  return state === 'not_comparable' ? MUTED : AMBER;
}

/** The data's own severity, in sentence case; none is "Not rated". */
export function severityLabel(severity: string | null): string {
  if (!severity) return 'Not rated';
  const s = severity.toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function directLabel(direct: boolean | null): string {
  return direct === true ? 'Direct' : direct === false ? 'Indirect' : 'Not known';
}

export function fixedLabel(fixed: string | null): string | null {
  return fixed ? `Fixed in ${fixed}` : null;
}

/** Exploit likelihood as a percentage, when the data has a score. */
export function likelihoodLabel(epss: number | null): string | null {
  if (epss == null || !Number.isFinite(epss)) return null;
  return `Exploit likelihood ${(epss * 100).toFixed(epss < 0.01 ? 2 : 1)}%`;
}

/** The link only when it points at a known host; anything else is dropped. */
export function safeAdvisoryLink(link: string | null): string | null {
  if (!link) return null;
  try {
    const u = new URL(link);
    return u.protocol === 'https:' && ADVISORY_HOSTS.includes(u.host) ? u.toString() : null;
  } catch {
    return null;
  }
}

export interface FindingFilter {
  state: DependencyMatchState | 'all';
  ecosystem: string | 'all';
}

export function filterFindings(rows: DependencyFinding[], f: FindingFilter): DependencyFinding[] {
  return rows.filter((r) => (f.state === 'all' || r.state === f.state) && (f.ecosystem === 'all' || r.ecosystem === f.ecosystem));
}

export function lifecycleLine(l: DependencyLifecycleResult): string {
  const who = `${l.name} ${l.version}`;
  switch (l.state) {
    case 'past':
      return l.eolDate ? `${who} reached end of life on ${formatDay(l.eolDate)}.` : `${who} has reached end of life.`;
    case 'soon':
      return `${who} reaches end of life on ${formatDay(l.eolDate)}.`;
    case 'supported':
      return l.eolDate ? `${who} is supported until ${formatDay(l.eolDate)}.` : `${who} has no end-of-life date published.`;
    case 'not_compared':
      return `${who} is a range or an unrecognised version, so its end of life was not checked.`;
    default:
      return `${who}: Kandryn does not check end-of-life dates for this yet.`;
  }
}

export function lifecycleColor(l: DependencyLifecycleResult): string {
  return l.state === 'past' || l.state === 'soon' ? AMBER : MUTED;
}

/** The project's chip: null when there is nothing to count yet. */
export function chipText(s: DependencyInventorySummary | undefined): { text: string; warn: boolean } | null {
  const m = s?.matches;
  if (!m) return null;
  if (m.malicious > 0) return { text: `${m.malicious} malicious`, warn: true };
  if (m.exploited > 0) return { text: `${m.exploited} exploited`, warn: true };
  if (m.affected > 0) return { text: `${m.affected} affected`, warn: true };
  if (m.possiblyAffected > 0) return { text: `${m.possiblyAffected} possibly`, warn: true };
  return { text: 'None known', warn: false };
}
