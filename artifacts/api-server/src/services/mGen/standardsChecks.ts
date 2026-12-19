/**
 * The M standards checker on runs (M-4). Advice for the reviewer, never a
 * gate: nothing in the commit path, the security gate, the status check or an
 * override reads what this writes (`standardsChecks.guard.test.ts`).
 *
 *  - `applyStandardsChecks` runs the checker (`services/mCheck`) on every M
 *    routine an M candidate applied, with the text the edit started from as
 *    the before text, and stores rule id, line, severity and origin on the
 *    file's `applyDetail.mCheck`. Never the line's text. Any other stack gets
 *    its files back untouched.
 *  - A "refuse" finding (an edit to a compiled routine, or to a routine marked
 *    do not modify outside the owned packages) must agree with what M-3a
 *    already decided from the index. When they disagree the stricter one
 *    wins, and the disagreement is logged by rule id only.
 *  - `mStandardsView`, `mStandardsRankLine`, `mStandardsRunbookLines` and
 *    `mStandardsTotals` read what was stored, for the run page, ranking, the
 *    runbook and the measurement harness.
 *
 * Pure apart from the injected reader and logger. Nothing here says an M
 * change is compliant, correct or safe.
 */
import type {
  StoredMCheck,
  StoredMFinding,
  StoredMSeverity,
  SuggestionFile,
} from "../../../../../shared/types/codeSuggestion.js";
import { isMProfile } from "../../../../../shared/types/stack.js";
import { newReference } from "../errorResponse.js";
import { describeFailure, type FailureCopy } from "../failureCopy.js";
import { checkRoutine, ORIGIN_EXISTING } from "../mCheck/checkRoutine.js";
import { M_RULES } from "../mCheck/rules.js";
import { inOwnedScope, type OwnedScope } from "../mIndex/finder.js";
import { readRoutine } from "../mIndex/readRoutine.js";
import { refuse } from "./postProcess.js";
import { routineNameFromPath } from "./routineRules.js";

type Reader = (path: string) => Promise<{ content: string; sha: string } | null>;
interface Log {
  warn: (obj: Record<string, unknown>, msg: string) => void;
}

/** The checker's rule for an edit to a routine that must not be edited. */
export const PROTECTED_RULE = "edit_protected_routine";

export const STANDARDS_HEADING = "Standards checks";
export const STANDARDS_CLEAN =
  "No problems found by Kandryn's text checks. The VA checker in your own account is the check that counts.";
export const STANDARDS_NO_NEW =
  "No new problems found by Kandryn's text checks in this change. The VA checker in your own account is the check that counts.";
export const STANDARDS_COUNTS_NOTE = "These are Kandryn's text checks. The VA checker in your own account is the check that counts.";
export const STANDARDS_NOT_RUN = "Kandryn's text checks did not run on this candidate.";
export const STANDARDS_NO_ROUTINE = "No routine in this candidate was checked.";

const isRoutine = (f: Pick<SuggestionFile, "filePath">) => /\.m$/i.test(f.filePath);
const baseName = (p: string) => p.split("/").pop() ?? p;

function emptyCounts(): StoredMCheck["counts"] {
  return { newFatal: 0, newStandard: 0, newWarning: 0, newRefuse: 0, existing: 0 };
}

function countsOf(findings: StoredMFinding[]): StoredMCheck["counts"] {
  const c = emptyCounts();
  for (const f of findings) {
    if (f.origin === "existing") c.existing++;
    else if (f.severity === "fatal") c.newFatal++;
    else if (f.severity === "standard") c.newStandard++;
    else if (f.severity === "warning") c.newWarning++;
    else c.newRefuse++;
  }
  return c;
}

function notChecked(log: Log, path: string): StoredMCheck {
  const reference = newReference();
  // The path names a file Kandryn may read; never any of its text.
  log.warn({ reference, path }, "M standards checks could not run on a routine");
  return { status: "not_checked", findings: [], counts: emptyCounts(), reference };
}

/** What the routine's own first lines say, read the way the checker reads them. */
function textFlags(text: string, path: string): { compiled: boolean; doNotModify: boolean } {
  const r = readRoutine(text, baseName(path));
  return r.status === "m_routine" ? { compiled: r.m.compiled, doNotModify: r.m.doNotModify } : { compiled: false, doNotModify: false };
}

function disagreement(log: Log, kandryn: string, checker: string): void {
  // Rule id and the two decisions only: no path, no routine name, no text.
  log.warn({ ruleId: PROTECTED_RULE, kandryn, checker }, "M standards checker and routine rules disagreed; the stricter decision was kept");
}

/**
 * Run the checker on every routine an M candidate applied. Returns the files
 * (with `applyDetail.mCheck` on each checked routine, and any routine the
 * agreement rule refused) and whether every file still applies. Any stack
 * other than M gets its files back exactly as they were.
 */
export async function applyStandardsChecks(
  stack: Parameters<typeof isMProfile>[0],
  files: SuggestionFile[],
  reader: Reader | undefined,
  owned: OwnedScope | null,
  log: Log,
): Promise<{ files: SuggestionFile[]; valid: boolean }> {
  if (!isMProfile(stack)) return { files, valid: files.every((f) => f.applyStatus === "applied") };
  const read: Reader = reader ?? (async () => null);
  const out: SuggestionFile[] = [];
  for (const f of files) {
    if (!isRoutine(f)) {
      out.push(f);
      continue;
    }
    // A routine M-3a refused for its flags: the checker's own reading of the
    // first lines should agree. M-3a's refusal stands either way.
    if (f.applyStatus !== "applied") {
      const code = f.applyDetail?.mRoutine;
      if (code === "m_routine_compiled" || code === "m_routine_do_not_modify") {
        const src = await read(f.filePath).catch(() => null);
        if (src) {
          const flags = textFlags(src.content, f.filePath);
          if (!flags.compiled && !flags.doNotModify) disagreement(log, code, "not_protected");
        }
      }
      out.push(f);
      continue;
    }
    if (f.op === "delete") {
      out.push(f);
      continue;
    }
    let before: string | null = "";
    if (f.op === "edit") {
      const src = await read(f.filePath).catch(() => null);
      before = src ? src.content : null;
    }
    if (before === null) {
      out.push({ ...f, applyDetail: { ...(f.applyDetail ?? {}), mCheck: notChecked(log, f.filePath) } });
      continue;
    }
    const result = checkRoutine({ text: f.content, fileName: baseName(f.filePath), beforeText: before });
    if (result.status !== "checked") {
      out.push({ ...f, applyDetail: { ...(f.applyDetail ?? {}), mCheck: notChecked(log, f.filePath) } });
      continue;
    }

    let file = f;
    let findings = result.findings;
    if (findings.some((x) => x.ruleId === PROTECTED_RULE)) {
      const flags = textFlags(before, f.filePath);
      const m3a = f.applyDetail?.mRoutine ?? "allowed";
      if (flags.compiled) {
        disagreement(log, m3a, "compiled");
        out.push(refuse(f, "m_routine_compiled"));
        continue;
      }
      // Marked do not modify. M-3a allows it only inside the owned packages.
      const name = routineNameFromPath(f.filePath) ?? "";
      const ownedHere = inOwnedScope({ name, package: f.applyDetail?.mPackage ?? null }, owned);
      if (!ownedHere) {
        disagreement(log, m3a, "do_not_modify");
        out.push(refuse(f, "m_routine_do_not_modify"));
        continue;
      }
      if (m3a !== "do_not_modify_owned") {
        disagreement(log, m3a, "do_not_modify_owned");
        file = { ...file, applyDetail: { ...(file.applyDetail ?? {}), mRoutine: "do_not_modify_owned" } };
      }
      // Inside the owned packages this is not a refusal: the run page already
      // carries M-3a's note for it, so the finding is not listed twice.
      findings = findings.filter((x) => x.ruleId !== PROTECTED_RULE);
    }

    const stored: StoredMFinding[] = findings.map((x) => ({
      ruleId: x.ruleId,
      line: x.line,
      severity: x.severity,
      origin: x.origin === ORIGIN_EXISTING ? "existing" : "new",
    }));
    // `origin` is always set here: a before text was given (empty for a new routine).
    out.push({ ...file, applyDetail: { ...(file.applyDetail ?? {}), mCheck: { status: "checked", findings: stored, counts: countsOf(stored) } } });
  }
  return { files: out, valid: out.every((f) => f.applyStatus === "applied") };
}

// ---------------------------------------------------------------------------
// Reading what was stored
// ---------------------------------------------------------------------------

type ViewFile = Pick<SuggestionFile, "op" | "filePath" | "applyStatus" | "applyDetail">;

const SEVERITY_ORDER: Record<StoredMSeverity, number> = { refuse: 0, fatal: 1, standard: 2, warning: 3 };
const SEVERITY_WORD: Record<StoredMSeverity, string> = { refuse: "Refused", fatal: "Fatal", standard: "Standard", warning: "Warning" };
const RULES = new Map(M_RULES.map((r) => [r.id, r]));

export interface MStandardsLine {
  routine: string;
  line: number;
  severity: StoredMSeverity;
  severityWord: string;
  ruleId: string;
  description: string;
  section: string | null;
}

export interface MStandardsView {
  heading: string;
  /** `no_routine` (M-3e): the candidate changed no routine, and the page shows no section. */
  state: "new" | "existing_only" | "clean" | "not_checked" | "not_run" | "no_routine";
  summary: string;
  newFindings: MStandardsLine[];
  existingCount: number;
  existingLine: string | null;
  existing: MStandardsLine[];
  notChecked: { routine: string; reference: string }[];
  notCheckedCopy: FailureCopy | null;
  counts: { newFatal: number; newStandard: number };
}

function storedCheck(value: unknown): StoredMCheck | null {
  const v = value as StoredMCheck | null | undefined;
  if (!v || (v.status !== "checked" && v.status !== "not_checked") || !Array.isArray(v.findings)) return null;
  return v;
}

function lineOf(routine: string, f: StoredMFinding): MStandardsLine | null {
  const rule = RULES.get(f.ruleId);
  if (!rule || !Number.isInteger(f.line) || SEVERITY_ORDER[f.severity] === undefined) return null;
  return {
    routine,
    line: f.line,
    severity: f.severity,
    severityWord: SEVERITY_WORD[f.severity],
    ruleId: f.ruleId,
    description: rule.description,
    section: rule.section,
  };
}

const byWeight = (a: MStandardsLine, b: MStandardsLine) =>
  SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.routine.localeCompare(b.routine) || a.line - b.line;

/** The "Standards checks" section for one M candidate, from what was stored. */
export function mStandardsView(files: ViewFile[]): MStandardsView {
  const routines = files.filter((f) => isRoutine(f) && f.applyStatus === "applied" && f.op !== "delete");
  const newFindings: MStandardsLine[] = [];
  const existing: MStandardsLine[] = [];
  const notCheckedList: { routine: string; reference: string }[] = [];
  let checked = 0;
  for (const f of routines) {
    const c = storedCheck(f.applyDetail?.mCheck);
    if (!c) continue;
    const routine = routineNameFromPath(f.filePath) ?? f.filePath;
    if (c.status === "not_checked") {
      notCheckedList.push({ routine, reference: typeof c.reference === "string" ? c.reference : "" });
      continue;
    }
    checked++;
    for (const x of c.findings) {
      const l = lineOf(routine, x);
      if (!l) continue;
      (x.origin === "existing" ? existing : newFindings).push(l);
    }
  }
  newFindings.sort(byWeight);
  existing.sort(byWeight);
  const counts = {
    newFatal: newFindings.filter((l) => l.severity === "fatal").length,
    newStandard: newFindings.filter((l) => l.severity === "standard").length,
  };
  const existingLine =
    existing.length > 0 ? `${existing.length} already in the file before this change` : null;
  const notCheckedCopy = notCheckedList.length > 0 ? describeFailure("m_check_not_run") : null;
  const base = { heading: STANDARDS_HEADING, newFindings, existing, existingCount: existing.length, existingLine, notChecked: notCheckedList, notCheckedCopy, counts };

  if (checked === 0 && notCheckedList.length > 0) return { ...base, state: "not_checked", summary: notCheckedCopy!.sentence };
  if (routines.length === 0) return { ...base, state: "no_routine", summary: STANDARDS_NO_ROUTINE };
  if (checked === 0) return { ...base, state: "not_run", summary: STANDARDS_NOT_RUN };
  if (newFindings.length > 0) {
    const n = newFindings.length;
    return { ...base, state: "new", summary: `${n} new in this change. ${STANDARDS_COUNTS_NOTE}` };
  }
  if (existing.length > 0) return { ...base, state: "existing_only", summary: STANDARDS_NO_NEW };
  return { ...base, state: "clean", summary: STANDARDS_CLEAN };
}

/** Per candidate: new fatal and new standard findings, summed over its routines; null when none was checked. */
export function mStandardsCounts(files: ViewFile[]): { newFatal: number; newStandard: number } | null {
  let any = false;
  const out = { newFatal: 0, newStandard: 0 };
  for (const f of files) {
    if (!isRoutine(f) || f.applyStatus !== "applied") continue;
    const c = storedCheck(f.applyDetail?.mCheck);
    if (!c || c.status !== "checked") continue;
    any = true;
    out.newFatal += c.counts?.newFatal ?? 0;
    out.newStandard += c.counts?.newStandard ?? 0;
  }
  return any ? out : null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The one plain fact ranking is given about an M candidate. */
export function mStandardsRankLine(files: ViewFile[]): string {
  const c = mStandardsCounts(files);
  if (!c) return "Kandryn's text checks: not run on this candidate.";
  return `Kandryn's text checks: ${plural(c.newFatal, "new fatal finding", "new fatal findings")}, ${plural(c.newStandard, "new standard finding", "new standard findings")}.`;
}

/** The runbook's "Before you install" lines: new findings only. */
export function mStandardsRunbookLines(files: ViewFile[]): string[] {
  return mStandardsView(files).newFindings.map(
    (l) => `${l.routine} line ${l.line} (${l.severityWord.toLowerCase()}): ${l.description}${l.section ? ` Standard section ${l.section}.` : ""}`,
  );
}

/** What the measurement harness reads per run: totals and one entry per candidate. */
export function mStandardsTotals(candidates: { agent: string; files: ViewFile[] }[]): {
  newFatal: number;
  newStandard: number;
  candidates: { agent: string; checked: boolean; newFatal: number; newStandard: number }[];
} {
  const list = candidates.map((c) => {
    const n = mStandardsCounts(c.files);
    return { agent: c.agent, checked: n !== null, newFatal: n?.newFatal ?? 0, newStandard: n?.newStandard ?? 0 };
  });
  return {
    newFatal: list.reduce((s, c) => s + c.newFatal, 0),
    newStandard: list.reduce((s, c) => s + c.newStandard, 0),
    candidates: list,
  };
}

/** `context_manifest.mStandards` as stored, checked on the way out; null when absent or malformed. */
export function storedMStandards(manifest: unknown): ReturnType<typeof mStandardsTotals> | null {
  const v = (manifest as { mStandards?: unknown } | null)?.mStandards as ReturnType<typeof mStandardsTotals> | undefined;
  if (!v || typeof v !== "object" || !Number.isInteger(v.newFatal) || !Number.isInteger(v.newStandard) || !Array.isArray(v.candidates)) return null;
  return {
    newFatal: v.newFatal,
    newStandard: v.newStandard,
    candidates: v.candidates
      .filter((c) => c && typeof c.agent === "string")
      .map((c) => ({ agent: c.agent, checked: c.checked === true, newFatal: Number(c.newFatal) || 0, newStandard: Number(c.newStandard) || 0 })),
  };
}
