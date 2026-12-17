/**
 * The M standards checker: text checks of one M routine against the VA M
 * programming standard, reported per line. Pure and deterministic; it never
 * runs what it reads and never throws. Nothing in the app calls it yet.
 *
 * It never says a routine is compliant: these are text checks, and a clean
 * result says only that they found nothing.
 */
import { parseLine } from "../mIndex/lexer.js";
import { readRoutine, routineNameFromFile } from "../mIndex/readRoutine.js";
import { DETECTORS, type CheckContext, type SideText } from "./detectors.js";
import { M_RULES, type MRule, type MSeverity } from "./rules.js";
import { splitLines } from "./text.js";

export const ORIGIN_NEW = "new in this change";
export const ORIGIN_EXISTING = "already in the file";
export type MFindingOrigin = typeof ORIGIN_NEW | typeof ORIGIN_EXISTING;

export const CLEAN_SUMMARY = "No problems found by these text checks.";
export const NOT_CHECKED_SUMMARY = "These text checks could not run on this file.";

export interface MCheckInput {
  text: string;
  fileName: string;
  /** The routine's text before the change; omit for a file read on its own. */
  beforeText?: string | null;
}

export interface MFinding {
  line: number;
  ruleId: string;
  description: string;
  section: string | null;
  reference: number | null;
  severity: MSeverity;
  /** Null when no before text was supplied. */
  origin: MFindingOrigin | null;
}

export interface MCheckResult {
  status: "checked" | "not_checked";
  findings: MFinding[];
  counts: Record<MSeverity, number> & { new: number; existing: number };
  summary: string;
}

function side(text: string): SideText {
  const lines = splitLines(text);
  return { lines, parsed: lines.map(parseLine) };
}

/** True when the reader says the routine is marked do-not-modify or is generated output. */
function isProtected(text: string, fileName: string): boolean {
  const r = readRoutine(text, fileName);
  return r.status === "m_routine" && (r.m.doNotModify || r.m.compiled);
}

interface Raw {
  line: number;
  rule: MRule;
  order: number;
}

function run(ctx: CheckContext, rules: readonly MRule[]): Raw[] {
  const out: Raw[] = [];
  rules.forEach((rule, order) => {
    const detect = DETECTORS[rule.id];
    if (!detect) return;
    for (const line of new Set(detect(ctx))) out.push({ line, rule, order });
  });
  return out.sort((a, b) => a.line - b.line || a.order - b.order);
}

function summarize(findings: MFinding[]): MCheckResult["counts"] & { summary: string } {
  const counts = { fatal: 0, standard: 0, warning: 0, refuse: 0, new: 0, existing: 0 };
  for (const f of findings) {
    counts[f.severity]++;
    if (f.origin === ORIGIN_NEW) counts.new++;
    if (f.origin === ORIGIN_EXISTING) counts.existing++;
  }
  if (findings.length === 0) return { ...counts, summary: CLEAN_SUMMARY };
  const parts = (["refuse", "fatal", "standard", "warning"] as const)
    .filter((s) => counts[s] > 0)
    .map((s) => `${counts[s]} ${s}`);
  const noun = findings.length === 1 ? "finding" : "findings";
  return { ...counts, summary: `${findings.length} ${noun} from these text checks: ${parts.join(", ")}.` };
}

function checkUnchecked(input: MCheckInput, rules: readonly MRule[]): MCheckResult {
  const text = typeof input.text === "string" ? input.text : "";
  const fileName = typeof input.fileName === "string" ? input.fileName : "";
  const beforeText = typeof input.beforeText === "string" ? input.beforeText : null;
  const fileRoutineName = fileName === "" ? null : routineNameFromFile(fileName).routineName;

  const after = side(text);
  const before = beforeText === null ? null : { ...side(beforeText), protectedRoutine: isProtected(beforeText, fileName) };
  const raw = run({ ...after, fileRoutineName, before }, rules);

  // What the same checks find in the before text, for "already in the file".
  const existing = new Map<string, number>();
  if (before !== null) {
    for (const r of run({ ...before, fileRoutineName, before: null }, rules)) {
      const key = r.rule.scope === "routine" ? r.rule.id : `${r.rule.id}\u0000${before.lines[r.line - 1] ?? ""}`;
      existing.set(key, (existing.get(key) ?? 0) + 1);
    }
  }

  const findings: MFinding[] = raw.map(({ line, rule }) => {
    let origin: MFindingOrigin | null = null;
    if (before !== null) {
      origin = ORIGIN_NEW;
      if (rule.scope !== "change") {
        const key = rule.scope === "routine" ? rule.id : `${rule.id}\u0000${after.lines[line - 1] ?? ""}`;
        const left = existing.get(key) ?? 0;
        if (left > 0) {
          origin = ORIGIN_EXISTING;
          existing.set(key, left - 1);
        }
      }
    }
    return {
      line,
      ruleId: rule.id,
      description: rule.description,
      section: rule.section,
      reference: rule.reference,
      severity: rule.severity,
      origin,
    };
  });

  const { summary, ...counts } = summarize(findings);
  return { status: "checked", findings, counts, summary };
}

/**
 * Check one routine's text. With `beforeText`, every finding is marked as
 * new in this change or already in the file: a finding is already in the
 * file when the same rule fires on a line of identical text before (each
 * before line is matched once), or, for whole-routine rules, when the rule
 * fired before at all. Never throws.
 */
export function checkRoutine(input: MCheckInput, rules: readonly MRule[] = M_RULES): MCheckResult {
  try {
    return checkUnchecked(input ?? ({} as MCheckInput), rules);
  } catch {
    return {
      status: "not_checked",
      findings: [],
      counts: { fatal: 0, standard: 0, warning: 0, refuse: 0, new: 0, existing: 0 },
      summary: NOT_CHECKED_SUMMARY,
    };
  }
}
