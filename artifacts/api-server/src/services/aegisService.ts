import Anthropic, { BadRequestError } from "@anthropic-ai/sdk";
import { z } from "zod/v4";
import { logger } from "../lib/logger.js";
import { AEGIS_MODEL, AEGIS_ZDR_MODEL } from "./modelIds.js";
import { getModel, onModelError } from "./modelSettings.js";
import {
  activeRuleSet,
  citedRuleId,
  owasp2025For,
  ruleIdsFor,
  scannerChecklist,
  selectRules,
  type RuleSelection,
  type RuleSet,
} from "./rulePacks/rulePack.js";
import { labelFinding, parseLineRef, prepareScanFile, type PreparedScanFile } from "./aegisRegions.js";
import { gateSummary } from "../../../../shared/types/aegisCounts.js";
import type { DiffHunk } from "../../../../shared/types/codeSuggestion.js";
import type {
  AegisScanResult,
  AegisFinding,
  AegisObservation,
  AegisPartialFile,
  SecuritySeverity,
  OwaspCategory,
} from "../../../../shared/types/aegisResult.js";

/** One changed file to scan independently. */
export interface AegisScanFile {
  filePath: string;
  code: string;
  language?: string;
  /** How the change touched the file (SEC-1). Absent reads as an edit. */
  op?: "create" | "edit";
  /** The stored diff, which says which lines the change added (SEC-1). */
  diff?: DiffHunk[] | null;
}

/** A file with what the scanner will be shown of it. */
export interface PreparedAegisFile extends AegisScanFile {
  prepared: PreparedScanFile;
}

export interface AegisInput {
  itemTitle: string;
  itemType: string;
  acceptanceCriteria: string[];
  /** The committed change set — every file is scanned in its own request. */
  files: AegisScanFile[];
  stackDesc?: string;
  /** The project's detected stack language (SD-2): picks the language rule packs. */
  stackLanguage?: string | null;
}

// A stop gate must give every changed file independent attention: a per-file
// scan makes "no findings" mean "examined and clean", never "crowded out of one
// big prompt". It is also the defensible control statement — every changed file
// received an independent security scan.
const PER_FILE_TIMEOUT_MS = 90_000;

/**
 * How many per-file scans are in flight at once.
 *
 * A committed diff is a handful of files, so this never used to matter. It does
 * now: the same function backs the baseline scan's fallback path, and firing
 * five hundred requests at once earns a wall of 429s. Because the gate fails
 * closed, those rate-limited files land in `unscannedFiles` and block — a
 * self-inflicted block with no security meaning behind it.
 */
const SCAN_CONCURRENCY = 8;

// AEGIS_MODEL (the default) and AEGIS_ZDR_MODEL (the zero-retention fallback)
// are the code DEFAULTS, in modelIds.ts with every other model id; the reasoning
// for the fallback is written there. A scan uses getModel("aegis") and
// getModel("aegis_zdr") (0055). Re-exported so existing importers are unchanged.
export { AEGIS_MODEL, AEGIS_ZDR_MODEL };

/**
 * True for the 400 Anthropic returns when the organisation's data-retention
 * configuration puts a Covered Model out of reach.
 *
 * This is a configuration problem, not a scan failure, and the two must not be
 * confused: a scan failure blocks the gate (correctly, fail-closed), while this
 * means no scan ever ran.
 */
export function isRetentionError(err: unknown): boolean {
  return err instanceof BadRequestError && /data retention/i.test(err.message);
}

/**
 * A safety classifier declined to analyse one file (HTTP 200,
 * `stop_reason: "refusal"`). Still fails the gate closed — an unexamined file
 * is not a clean file — but it is distinguishable from a timeout or a parse
 * failure so the gate can say which happened.
 */
export class AegisRefusalError extends Error {
  constructor(
    readonly filePath: string,
    readonly category: string | null,
  ) {
    super(`The model declined to analyse ${filePath}${category ? ` (${category})` : ""}.`);
    this.name = "AegisRefusalError";
  }
}

/**
 * Neither the default model nor the zero-data-retention fallback could be
 * reached. Thrown rather than returned: a blocked gate must mean a security
 * judgement was made, never that the scanner could not start. The route turns
 * this into a 424 and writes no gate state.
 */
export class AegisModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AegisModelUnavailableError";
  }
}

/**
 * Promise.allSettled semantics with a ceiling on concurrency. Results stay in
 * input order, which the caller relies on to map each result back to its file.
 */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      try {
        results[i] = { status: "fulfilled", value: await fn(items[i]) };
      } catch (reason) {
        results[i] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// lineRef: the runtime prompt asks for a number (SEC-1), the baseline prompt
// for a string such as "L42". Both are read; the server decides what is usable.
const LineRefSchema = z.union([z.string(), z.number()]).nullish();

const FindingSchema = z.object({
  id: z.string().optional(),
  // "info" is still accepted, because the baseline prompt still offers it and
  // a model may return it anyway; the parser moves it to observations.
  severity: z.enum(["critical", "high", "medium", "low", "info"]),
  owasp: z.string().default("Other"),
  title: z.string().min(1),
  detail: z.string().default(""),
  lineRef: LineRefSchema,
  remediation: z.string().default(""),
  cveRef: z.string().optional(),
  // Read leniently (SD-2): a missing, malformed or unknown id must never make
  // the finding fail to parse, so it is checked after, by citedRuleId.
  ruleId: z.unknown().optional(),
});
const ObservationSchema = z.object({
  title: z.string().min(1),
  detail: z.string().default(""),
  lineRef: LineRefSchema,
});
const ScanSchema = z.object({
  summary: z.string().default(""),
  findings: z.array(FindingSchema).default([]),
  // A malformed observations list must not cost the file its scan: an
  // unscanned file blocks the gate, and observations never gate.
  observations: z.array(ObservationSchema).default([]).catch([]),
  gateReason: z.string().default(""),
});

function lineRefText(raw: string | number | null | undefined): string | undefined {
  if (raw == null) return undefined;
  return typeof raw === "number" ? `L${raw}` : raw;
}

function extractJson(raw: string): unknown {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/im, "")
    .replace(/\s*```$/im, "")
    .trim();
  return JSON.parse(cleaned);
}

/** What a scan prompt is told about the work, and what picks its rule packs. */
export interface ScanItem {
  itemTitle: string;
  stackDesc?: string;
  stackLanguage?: string | null;
}

/** The rule packs for one file: the project's stack language and the file's own extension (SD-2). */
export function scanSelection(item: Pick<ScanItem, "stackLanguage">, file: { filePath: string }): RuleSelection {
  return { stackLanguage: item.stackLanguage ?? null, paths: [file.filePath] };
}

/** The id shown in the output example: the first core rule's, so it always exists. */
function exampleRuleId(rules: RuleSet): string {
  return selectRules(rules)[0]?.id ?? "";
}

/**
 * Asks for the rule id (SD-2). A reply that leaves it out, or names one that
 * was not in the checklist, keeps its finding; only the id is dropped.
 */
const RULE_ID_INSTRUCTION =
  "- ruleId is the id in square brackets of the checklist rule the finding falls under; omit it if no rule fits.";

/**
 * The whole-file prompt every scan used before SEC-1, kept byte for byte for
 * the baseline scan (securityRules.test.ts pins it), whose findings must stay
 * comparable with older baseline scans. The runtime scan uses PER_FILE_PROMPT.
 */
const WHOLE_FILE_PROMPT = (
  item: ScanItem,
  file: AegisScanFile,
  rules: RuleSet = activeRuleSet(),
): string => `
You are Aegis, a senior application security engineer.
Your role is to scan ONE committed file for security vulnerabilities.

Work item: ${item.itemTitle}
File: ${file.filePath}
Stack: ${item.stackDesc ?? "unknown"}

Committed code:
\`\`\`${file.language ?? ""}
${file.code.slice(0, 8000)}
\`\`\`

Perform a thorough security review of THIS FILE ONLY. Check for:
${scannerChecklist(rules, scanSelection(item, file))}

Be specific — reference actual variable names, function names, and
line-level observations from the code above.

Severity definitions:
  CRITICAL: exploitable immediately, critical data exposure or RCE
  HIGH:     significant risk, likely to be exploited
  MEDIUM:   moderate risk, requires specific conditions
  LOW:      minor risk, defence-in-depth improvement
  INFO:     observation, not a vulnerability

Return ONLY a JSON object. No preamble. No markdown.

{
  "summary": "1-2 sentences on this file's security posture.",
  "findings": [
    {
      "severity": "critical|high|medium|low|info",
      "ruleId": "${exampleRuleId(rules)}",
      "owasp": "A03:Injection",
      "title": "Max 8 words describing the issue",
      "detail": "2-3 sentences. Reference specific code.",
      "lineRef": "L42",
      "remediation": "1-2 sentences. Concrete fix.",
      "cveRef": "CVE-XXXX-XXXX (only if genuinely applicable)"
    }
  ]
}

Rules:
- If no vulnerabilities: return an empty findings array.
- lineRef is a line number within THIS file (e.g. "L42"); omit if unknown.
${RULE_ID_INSTRUCTION}
- cveRef: omit the field entirely if not applicable (do not guess CVEs).
- Return valid JSON only. No trailing commas.
`;

/**
 * How the code is laid out for the scanner, said once in the prompt. The
 * scanner is shown line numbers so its lineRef can be checked against what it
 * was sent; it is never asked which findings the change introduced.
 */
const LAYOUT_NOTE =
  "Each line starts with its line number in the committed file. A + after the number marks a line this change added or modified. " +
  "A line with no number and a - was removed by this change; it is shown for context only.";

function codeHeading(file: PreparedAegisFile): string {
  if (file.prepared.mode === "whole") {
    return file.prepared.op === "create"
      ? `Committed code (a new file, shown whole). ${LAYOUT_NOTE}`
      : `Committed code (the whole file). ${LAYOUT_NOTE}`;
  }
  return (
    `Committed code (the parts of the file around the change, each with up to 40 unchanged lines either side, ` +
    `and the start of the file where there was room; a line reading ... separates parts). ${LAYOUT_NOTE}`
  );
}

/**
 * The runtime scan's prompt (SEC-1): the change itself, numbered and marked,
 * instead of the file's first 8,000 characters. The checklist is the shared
 * one (SEC-2), unchanged. INFO is no longer offered; notes that are not
 * vulnerabilities have their own list, which is never counted.
 */
export const PER_FILE_PROMPT = (
  item: ScanItem,
  file: PreparedAegisFile,
  rules: RuleSet = activeRuleSet(),
): string => `
You are Aegis, a senior application security engineer.
Your role is to scan ONE committed file for security vulnerabilities.

Work item: ${item.itemTitle}
File: ${file.filePath}
Stack: ${item.stackDesc ?? "unknown"}

${codeHeading(file)}
\`\`\`${file.language ?? ""}
${file.prepared.text}
\`\`\`

Perform a thorough security review of THIS FILE ONLY. Check for:
${scannerChecklist(rules, scanSelection(item, file))}

Be specific — reference actual variable names, function names, and
line-level observations from the code above.

Severity definitions:
  CRITICAL: exploitable immediately, critical data exposure or RCE
  HIGH:     significant risk, likely to be exploited
  MEDIUM:   moderate risk, requires specific conditions
  LOW:      minor risk, defence-in-depth improvement

Return ONLY a JSON object. No preamble. No markdown.

{
  "summary": "1-2 sentences on this file's security posture.",
  "findings": [
    {
      "severity": "critical|high|medium|low",
      "ruleId": "${exampleRuleId(rules)}",
      "owasp": "A03:Injection",
      "title": "Max 8 words describing the issue",
      "detail": "2-3 sentences. Reference specific code.",
      "lineRef": 42,
      "remediation": "1-2 sentences. Concrete fix.",
      "cveRef": "CVE-XXXX-XXXX (only if genuinely applicable)"
    }
  ],
  "observations": [
    { "title": "Max 8 words", "detail": "1-2 sentences.", "lineRef": 42 }
  ]
}

Rules:
- If no vulnerabilities: return an empty findings array.
- lineRef is required on every finding: the number at the start of the line the issue is on.
${RULE_ID_INSTRUCTION}
- Something worth noting that is not a vulnerability goes in observations, never in findings. Omit observations if there are none.
- cveRef: omit the field entirely if not applicable (do not guess CVEs).
- Return valid JSON only. No trailing commas.
`;

/**
 * The baseline variant of the per-file prompt.
 *
 * The runtime prompt frames the file as "ONE committed file" under a named work
 * item, because that is what it is. A baseline scan has neither: nothing was
 * committed and there is no work item, so the same wording would ask the model
 * to reason about a change that does not exist. The security checklist and the
 * output contract are identical — only the framing differs — so findings from
 * the two paths remain directly comparable.
 */
export function baselineFilePrompt(
  file: AegisScanFile,
  stackDesc?: string,
  stackLanguage?: string | null,
  rules: RuleSet = activeRuleSet(),
): string {
  return WHOLE_FILE_PROMPT({ itemTitle: BASELINE_ITEM_TITLE, stackDesc, stackLanguage }, file, rules).replace(
    "Your role is to scan ONE committed file for security vulnerabilities.",
    "Your role is to scan ONE file of an existing codebase for security vulnerabilities.",
  ).replace("Committed code:", "Source:");
}

/** Stands in for the work-item title the runtime prompt names; there is none here. */
const BASELINE_ITEM_TITLE = "Baseline security review of an existing codebase";

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`scan timed out after ${ms}ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/** The leading path token of a lineRef, if it carries one (for reliability logging). */
function lineRefPath(lineRef: string | undefined): string | null {
  if (!lineRef) return null;
  const head = lineRef.split(":")[0]?.trim() ?? "";
  return head.includes("/") || /\.[a-z0-9]+$/i.test(head) ? head : null;
}

export interface PerFileScan {
  filePath: string;
  summary: string;
  /** Never "info": the parser moves those to observations. */
  findings: Array<Omit<AegisFinding, "id">>;
  observations?: AegisObservation[];
  /**
   * The same informational notes in their original shape, for the baseline
   * scan, which keeps storing them as it always has (they stop counting there
   * at read time). The runtime scan uses `observations`.
   */
  infoNotes?: Array<Omit<AegisFinding, "id">>;
}

/** Scan a single file. Throws (→ counted as unscanned) on error/timeout/parse-fail. */
async function scanOneFile(
  client: Anthropic,
  item: ScanItem,
  file: PreparedAegisFile,
  model: string,
): Promise<PerFileScan> {
  const response = await withTimeout(
    client.messages
      .create({
        model,
        max_tokens: 2000,
        messages: [{ role: "user", content: PER_FILE_PROMPT(item, file) }],
      })
      .catch(onModelError(model)),
    PER_FILE_TIMEOUT_MS,
  );

  // A safety classifier can decline the request outright — HTTP 200, no
  // content. Asking a model to enumerate exploitable vulnerabilities in real
  // source is a plausible trigger. Reading `content` first would yield an empty
  // string and surface as a JSON parse failure, so the gate would report "could
  // not scan this file" when the truth is "the model would not". Both block;
  // only one is honest about why.
  if (response.stop_reason === "refusal") {
    throw new AegisRefusalError(file.filePath, response.stop_details?.category ?? null);
  }

  const raw = response.content
    .filter((b) => b.type === "text")
    .map((b) => (b as { type: "text"; text: string }).text)
    .join("")
    .trim();

  return parseFileScan(raw, file.filePath, ruleIdsFor(activeRuleSet(), scanSelection(item, file)));
}

/**
 * Turn one model response into a scan of one file. Throws on a parse failure,
 * which the live path counts as unscanned and the batch path records as a
 * skipped file. Shared by both so a batched scan and a live scan can never
 * interpret the same JSON differently.
 */
export function parseFileScan(
  raw: string,
  filePath: string,
  // The ids the scanner was shown for this file. A cited id outside this set
  // is dropped; the finding stays, at its own severity.
  ruleIds: ReadonlySet<string> = ruleIdsFor(activeRuleSet()),
): PerFileScan {
  const parsed = ScanSchema.parse(extractJson(raw));

  // filePath is assigned from the scanned file — never model-tagged — so a
  // finding can never be attached to a neighbouring file. lineRef is only
  // checked to log how reliably the model references its own file.
  //
  // An "info" finding is an observation whatever the prompt offered (SEC-1):
  // it is never counted and never gates, so it never sits among findings.
  let mismatches = 0;
  const findings: PerFileScan["findings"] = [];
  const observations: AegisObservation[] = [];
  const infoNotes: Array<Omit<AegisFinding, "id">> = [];
  for (const f of parsed.findings) {
    const lineRef = lineRefText(f.lineRef);
    const ruleId = citedRuleId(f.ruleId, ruleIds);
    const owasp2025 = owasp2025For(f.owasp);
    const tags = { ...(ruleId ? { ruleId } : {}), ...(owasp2025 ? { owasp2025 } : {}) };
    if (f.severity === "info") {
      observations.push({ filePath, title: f.title, detail: f.detail, ...(lineRef ? { lineRef } : {}) });
      infoNotes.push({
        severity: "info",
        owasp: f.owasp as OwaspCategory,
        filePath,
        title: f.title,
        detail: f.detail,
        lineRef,
        remediation: f.remediation,
        cveRef: f.cveRef,
        ...tags,
      });
      continue;
    }
    const refPath = lineRefPath(lineRef);
    if (refPath && refPath !== filePath && !filePath.endsWith(refPath)) mismatches++;
    findings.push({
      severity: f.severity as SecuritySeverity,
      owasp: f.owasp as OwaspCategory,
      filePath,
      title: f.title,
      detail: f.detail,
      lineRef,
      remediation: f.remediation,
      cveRef: f.cveRef,
      ...tags,
    });
  }
  for (const o of parsed.observations) {
    const lineRef = lineRefText(o.lineRef);
    observations.push({ filePath, title: o.title, detail: o.detail, ...(lineRef ? { lineRef } : {}) });
  }
  if (mismatches > 0) {
    logger.warn({ filePath, mismatches, total: findings.length }, "Aegis lineRef path disagreed with the scanned file");
  }
  return { filePath, summary: parsed.summary, findings, observations, infoNotes };
}

/**
 * Run Aegis over a committed change set. Each changed file is scanned in its own
 * request, in parallel. The gate FAILS CLOSED: any file that errors, times out,
 * or is otherwise not scanned forces a BLOCK — an unscanned file is not a clean
 * file. A total failure returns a blocked result with every file listed as
 * unscanned.
 *
 * The one thing it throws for is AegisModelUnavailableError: when neither model
 * can be reached because of the organisation's data-retention configuration,
 * nothing was examined, so there is no security judgement to record and a
 * blocked gate would be a lie.
 */
export async function runAegisScan(
  input: AegisInput,
  creds: { anthropicApiKey?: string },
  // The per-file scanner is injectable so the fail-closed gate can be unit-tested
  // without the model. Defaults to a real scan on the resolved model.
  deps?: { scanFile?: (file: PreparedAegisFile, model: string) => Promise<PerFileScan> },
): Promise<AegisScanResult> {
  const client = new Anthropic({ apiKey: creds.anthropicApiKey });
  const item: ScanItem = { itemTitle: input.itemTitle, stackDesc: input.stackDesc, stackLanguage: input.stackLanguage };
  const scanFile =
    deps?.scanFile ?? ((f: PreparedAegisFile, model: string) => scanOneFile(client, item, f, model));
  const filesTotal = input.files.length;
  // What each file's scanner is shown, decided once, before any call (SEC-1).
  const files: PreparedAegisFile[] = input.files.map((f) => ({
    ...f,
    prepared: prepareScanFile({ filePath: f.filePath, op: f.op ?? "edit", content: f.code, diff: f.diff }),
  }));

  // Deterministic fault injection for exercising the fail-closed gate on a real
  // run (default OFF — unset in production). When AEGIS_FORCE_FAIL_PATH is set,
  // any file whose path contains that substring is forced to fail its scan, so
  // it lands in unscannedFiles and blocks the gate exactly as a genuine
  // error/timeout/parse failure would.
  const forceFailPath = process.env.AEGIS_FORCE_FAIL_PATH?.trim();
  const runScan =
    (model: string) =>
    (f: PreparedAegisFile): Promise<PerFileScan> =>
      forceFailPath && f.filePath.includes(forceFailPath)
        ? Promise.reject(new Error(`AEGIS_FORCE_FAIL_PATH matched "${f.filePath}" — forced scan failure (test hook).`))
        : scanFile(f, model);

  const retentionBlocked = (rs: PromiseSettledResult<PerFileScan>[]): boolean =>
    rs.length > 0 && rs.every((r) => r.status === "rejected" && isRetentionError(r.reason));

  // Both read once per scan, so every file in it is scanned by the same pair.
  const [defaultModel, zdrModel] = await Promise.all([getModel("aegis"), getModel("aegis_zdr")]);
  let model = defaultModel;
  let modelFallbackReason: string | null = null;
  let results = await mapWithConcurrency(files, SCAN_CONCURRENCY, runScan(model));

  // Retention is an organisation-wide setting, so a Covered Model is out of
  // reach for every file or for none. Falling back only on a clean sweep keeps
  // a partial failure failing closed, where it belongs. Retrying the whole set
  // rather than probing one file first costs nothing on the happy path, and a
  // 400 bills no tokens.
  if (retentionBlocked(results)) {
    logger.warn(
      { from: defaultModel, to: zdrModel, files: filesTotal },
      "Aegis: default model is retention-gated for this organisation — falling back",
    );
    model = zdrModel;
    // Reads on the run page, so it names neither model id. The two ids are in
    // the log above and in `runs.security_scan`'s model column.
    modelFallbackReason =
      `Aegis's default model requires 30-day data retention, which this Anthropic organisation does not have. ` +
      `Scanned with its zero-retention fallback model instead.`;
    results = await mapWithConcurrency(files, SCAN_CONCURRENCY, runScan(model));

    if (retentionBlocked(results)) {
      throw new AegisModelUnavailableError(
        `Neither ${defaultModel} nor ${zdrModel} is reachable with this Anthropic API key: the organisation's ` +
          `data-retention configuration puts them out of reach. No files were scanned.`,
      );
    }
  }

  const scannedFiles: string[] = [];
  const unscannedFiles: string[] = [];
  // Subset of unscannedFiles the model declined to analyse, kept apart only so
  // the gate reason can say so. They block exactly like any other unscanned file.
  const refusedFiles: string[] = [];
  const summaries: string[] = [];
  const rawFindings: Array<Omit<AegisFinding, "id">> = [];
  const observations: AegisObservation[] = [];
  const partialFiles: AegisPartialFile[] = [];
  results.forEach((r, i) => {
    const path = files[i].filePath;
    const prepared = files[i].prepared;
    if (r.status === "fulfilled") {
      scannedFiles.push(path);
      if (r.value.summary) summaries.push(`${path}: ${r.value.summary}`);
      // The label is the server's: a line the scanner names is checked against
      // what it was sent, then placed against the stored diff (SEC-1). A line
      // it was not sent is no usable location, so it is dropped from lineRef.
      for (const f of r.value.findings) {
        const line = parseLineRef(f.lineRef);
        const origin = labelFinding(prepared, line);
        const usable = line != null && origin !== "unknown";
        const { lineRef: _raw, ...rest } = f;
        rawFindings.push({ ...rest, ...(usable ? { line, lineRef: `L${line}` } : {}), origin });
      }
      observations.push(...(r.value.observations ?? []));
      // Partly scanned still counts as scanned for the gate (decision 3).
      if (prepared.partial) partialFiles.push(prepared.partial);
    } else {
      unscannedFiles.push(path);
      if (r.reason instanceof AegisRefusalError) refusedFiles.push(path);
      logger.warn({ filePath: path, err: r.reason }, "Aegis per-file scan failed — file left unscanned (gate will block)");
    }
  });

  // Stable, sequential ids across the union of findings. Informational notes
  // never reach here (the parser moves them), so every count below is of
  // findings that count.
  const findings: AegisFinding[] = rawFindings
    .filter((f) => f.severity !== "info")
    .map((f, i) => ({ id: `aegis-${String(i + 1).padStart(3, "0")}`, ...f }));

  const criticalCount = findings.filter((f) => f.severity === "critical").length;
  const highCount = findings.filter((f) => f.severity === "high").length;
  const mediumCount = findings.filter((f) => f.severity === "medium").length;
  const lowCount = findings.filter((f) => f.severity === "low").length;

  // FAIL CLOSED: unscanned files block regardless of findings. The decision
  // reads every critical or high finding in the file, wherever it is: SEC-1
  // changed what is counted and shown, never what blocks.
  const blockedByCoverage = unscannedFiles.length > 0;
  const blockedByFindings = criticalCount > 0 || highCount > 0;
  const gateDecision: "approved" | "blocked" = blockedByCoverage || blockedByFindings ? "blocked" : "approved";

  const refusedNote =
    refusedFiles.length > 0
      ? ` The model declined to analyse ${refusedFiles.length} of them: ${refusedFiles.join(", ")}.`
      : "";
  const gateReason = blockedByCoverage
    ? `Could not scan ${unscannedFiles.length} of ${filesTotal} file(s): ${unscannedFiles.join(", ")}.${refusedNote} Gate blocked (fail-closed).`
    : gateSummary({ findings, gateDecision, gateReason: "", partialFiles });

  return {
    summary: summaries.join("\n") || "No security-relevant findings.",
    findings,
    observations,
    partialFiles,
    criticalCount,
    highCount,
    mediumCount,
    lowCount,
    gateDecision,
    gateReason,
    scannedFiles,
    unscannedFiles,
    filesTotal,
    filesScanned: scannedFiles.length,
    model,
    modelFallbackReason,
    generatedAt: new Date().toISOString(),
  };
}

/** What a finding carries from the tracker and remediation, kept across a scan again. */
const CARRIED = ["plmTicketUrl", "plmTicketKey", "pushedToBoard", "remediationRunId", "remediationStatus"] as const;

function owaspId(o: string | undefined): string {
  return (o ?? "").split(":")[0].trim().toUpperCase();
}

/**
 * A scan again must not file a second tracker ticket for a finding that
 * already has one (SEC-1). Before SEC-1 a finished scan could not be run
 * again, which was the only thing keeping tickets single; this is what does it
 * now. Each new finding takes the ticket and remediation fields of a previous
 * finding in the same file with the same OWASP category, at a line within 3
 * of it or, when either has no line, with the same title. Each previous
 * finding is used once. Pure; returns new objects.
 */
export function carryForwardFindings(previous: readonly AegisFinding[], next: readonly AegisFinding[]): AegisFinding[] {
  const used = new Set<number>();
  const prevLine = (f: AegisFinding): number | null => f.line ?? parseLineRef(f.lineRef);
  return next.map((f) => {
    const line = f.line ?? null;
    const title = f.title.trim().toLowerCase();
    const i = previous.findIndex((p, k) => {
      if (used.has(k) || p.filePath !== f.filePath || owaspId(p.owasp) !== owaspId(f.owasp)) return false;
      if (!CARRIED.some((key) => p[key] != null)) return false;
      const pl = prevLine(p);
      if (line != null && pl != null) return Math.abs(line - pl) <= 3;
      return p.title.trim().toLowerCase() === title;
    });
    if (i < 0) return { ...f };
    used.add(i);
    const carried: Partial<AegisFinding> = {};
    for (const key of CARRIED) if (previous[i][key] != null) Object.assign(carried, { [key]: previous[i][key] });
    return { ...f, ...carried };
  });
}
