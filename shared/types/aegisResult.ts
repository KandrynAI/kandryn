export type SecuritySeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export type OwaspCategory =
  | 'A01:Broken Access Control'
  | 'A02:Cryptographic Failures'
  | 'A03:Injection'
  | 'A04:Insecure Design'
  | 'A05:Security Misconfiguration'
  | 'A06:Vulnerable Components'
  | 'A07:Authentication Failures'
  | 'A08:Data Integrity Failures'
  | 'A09:Logging Failures'
  | 'A10:SSRF'
  | 'Other';

export interface AegisFinding {
  id: string; // e.g. "aegis-001"
  severity: SecuritySeverity;
  owasp: OwaspCategory;
  /** The changed file this finding is in — assigned server-side from the file
   *  that was scanned (never model-tagged), so it always maps to a real file in
   *  the change set. Empty only on legacy single-file scans. */
  filePath: string;
  title: string; // max 8 words
  detail: string; // 2-3 sentences, code-specific
  lineRef?: string; // e.g. "src/payments.ts:L42"
  /** The line in the committed file, when the scanner gave one the server could
   *  check against what it sent (SEC-1). Absent otherwise, and on older scans. */
  line?: number;
  /** Where the finding is relative to the change, decided by the server from
   *  the stored diff, never by the model (SEC-1). Absent on scans before SEC-1. */
  origin?: FindingOrigin;
  remediation: string; // 1-2 sentences, actionable
  cveRef?: string; // e.g. "CVE-2024-XXXX" if applicable
  /** The rule pack rule the scanner cited, when it cited one it was shown (SD-2).
   *  Absent on older scans and when the citation was missing or unknown. */
  ruleId?: string;
  /** The OWASP 2025 category, read from `owasp` through the core pack's table
   *  when the finding was parsed (SD-2). Absent on older scans. The 2021
   *  category stays what is counted, charted and fingerprinted. */
  owasp2025?: string;
  plmTicketUrl?: string; // populated after Jira/ADO ticket created
  plmTicketKey?: string; // e.g. "PAY-215"
  pushedToBoard?: boolean; // true after PLM ticket created + task synced
  remediationRunId?: number; // run ID if "Remediate Now" was triggered
  remediationStatus?: 'pending' | 'running' | 'committed' | 'failed';
}

/**
 * Where a finding sits relative to the change (SEC-1), decided by the server:
 * - introduced: the file is new, or the line was added or modified, or it is
 *   within 3 lines of such a line in the same part of the change;
 * - existing: a line the change did not touch, away from every change;
 * - unknown: the scanner gave no line, or one outside what it was sent. Counted
 *   with the new findings, because a finding nobody can place is not assumed to
 *   be someone else's.
 */
export type FindingOrigin = 'introduced' | 'existing' | 'unknown';

/** Something the scanner noticed that is not a vulnerability. Never counted, never gates. */
export interface AegisObservation {
  filePath: string;
  title: string;
  detail: string;
  lineRef?: string;
}

/** A file whose changed parts did not all fit the scanner's budget (SEC-1). */
export interface AegisPartialFile {
  filePath: string;
  /** Line ranges of the committed file, inclusive, that were not sent. */
  unsentRanges: Array<[number, number]>;
}

export interface AegisRemediateRequest {
  findingId: string; // e.g. "aegis-002"
  action: 'push' | 'remediate-now';
}

export interface AegisScanResult {
  summary: string; // 2-3 sentence overall assessment
  findings: AegisFinding[];
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  gateDecision: 'approved' | 'blocked';
  gateReason: string; // one sentence explaining the decision
  // Per-file coverage (Phase 2 post-commit): every changed file gets an
  // independent scan. The gate FAILS CLOSED — an unscanned file blocks.
  scannedFiles: string[]; // files that scanned cleanly
  unscannedFiles: string[]; // files whose scan errored/timed out — force a block
  filesTotal: number; // changed files that should have been scanned
  filesScanned: number; // == scannedFiles.length
  // Which model actually produced this gate decision. Recorded because the
  // model can differ from the default (see modelFallbackReason) and "what
  // gated this merge" is audit evidence, not a detail.
  model?: string;
  // Notes the scanner made that are not vulnerabilities (SEC-1). Older scans
  // kept them in `findings` with severity "info"; reading a scan through
  // normalizeAegisScan moves them here.
  observations?: AegisObservation[];
  // Files scanned in part because their changed parts did not all fit. They
  // count as scanned for the gate (unchanged), and are shown in amber.
  partialFiles?: AegisPartialFile[];
  // Set only when the default model was unreachable and Aegis fell back.
  // Null on the normal path. Surfaced in the UI — the fallback is never silent.
  modelFallbackReason?: string | null;
  generatedAt: string; // ISO timestamp
}
