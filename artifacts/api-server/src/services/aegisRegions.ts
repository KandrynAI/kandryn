/**
 * What the security scanner is shown of one changed file, and where a finding
 * it returns sits relative to the change (SEC-1). Pure: no model, no database.
 *
 * Before SEC-1 the scanner saw the first 8,000 characters of the whole file
 * and never the change, so a change near the bottom of a long file was never
 * read. Now:
 * - when the whole file, numbered and marked, fits the budget, it is sent
 *   whole, so nothing the scanner used to read is taken away from it;
 * - otherwise it is sent as regions: each change with 40 lines either side,
 *   overlapping regions merged, as many whole regions as fit, largest change
 *   first. A region is never cut, except when the largest one alone does not
 *   fit, where its first lines are sent rather than nothing (the file is then
 *   partly scanned, and the rest of that region is reported unsent).
 *
 * The label is the server's, from the stored diff and the line numbers it sent
 * ("The server decides what is introduced. The model never does.").
 *
 * Every line of a stored diff carries a type and, unless deleted, its number
 * in the committed file: the diff is full context (diffService FULL_CONTEXT),
 * so it covers the whole file for a create (all `add`) and for an edit.
 */
import type { DiffHunk } from "../../../../shared/types/codeSuggestion.js";
import type { AegisPartialFile, FindingOrigin } from "../../../../shared/types/aegisResult.js";

/** Characters of numbered code sent per file. 8,000 before SEC-1. */
export const SCAN_CHAR_BUDGET = 16_000;
/** Lines of unchanged code shown either side of a change. */
export const REGION_CONTEXT_LINES = 40;
/** A finding this many lines or fewer from a changed line counts as introduced. */
export const INTRODUCED_DISTANCE = 3;

export interface ScanFileInput {
  filePath: string;
  op: "create" | "edit";
  /** The committed content. */
  content: string;
  /** The stored structured diff; null on rows from before it was stored. */
  diff: DiffHunk[] | null | undefined;
}

export interface ScanRegion {
  start: number;
  end: number;
  /** Changed positions inside, in committed-file numbers (added lines, and where a deletion sat). */
  changes: number[];
  /** Added plus deleted lines in the region: what "largest change first" sorts by. */
  size: number;
}

export interface PreparedScanFile {
  filePath: string;
  op: "create" | "edit";
  mode: "whole" | "regions";
  /** The numbered, marked code the scanner is sent. */
  text: string;
  /** Committed-file line numbers that were sent. */
  sentLines: ReadonlySet<number>;
  /** Every region of the change, sent or not. */
  regions: ScanRegion[];
  /** Line numbers the change added or modified. */
  addedLines: ReadonlySet<number>;
  /** False for an edit with no stored diff: nothing can be placed relative to a change. */
  hasDiff: boolean;
  /** Set when a changed part was not sent. */
  partial: AegisPartialFile | null;
  lineCount: number;
}

function toLf(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

/** The committed file's lines, numbered from 1 the way jsdiff numbers them. */
function fileLines(content: string): string[] {
  const lines = toLf(content).split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

interface ChangeMap {
  added: Set<number>;
  /** Deleted text, keyed by the committed line it sat before (lineCount + 1 = after the last line). */
  delsBefore: Map<number, string[]>;
}

function mapChanges(diff: DiffHunk[], lineCount: number): ChangeMap {
  const added = new Set<number>();
  const delsBefore = new Map<number, string[]>();
  for (const hunk of diff) {
    const lines = hunk.lines;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.type === "add" && l.newNumber != null) added.add(l.newNumber);
      if (l.type !== "del") continue;
      let anchor: number | null = null;
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].type !== "del" && lines[j].newNumber != null) {
          anchor = lines[j].newNumber;
          break;
        }
      }
      const at = anchor ?? lineCount + 1;
      const list = delsBefore.get(at) ?? [];
      list.push(l.content);
      delsBefore.set(at, list);
    }
  }
  return { added, delsBefore };
}

function render(
  lines: string[],
  changes: ChangeMap | null,
  from: number,
  to: number,
  width: number,
  includeTrailingDels: boolean,
): string[] {
  const out: string[] = [];
  const pad = " ".repeat(width);
  for (let n = from; n <= to; n++) {
    for (const d of changes?.delsBefore.get(n) ?? []) out.push(`${pad} - ${d}`);
    const mark = changes?.added.has(n) ? "+" : " ";
    out.push(`${String(n).padStart(width)} ${mark} ${lines[n - 1]}`);
  }
  if (includeTrailingDels) {
    for (const d of changes?.delsBefore.get(lines.length + 1) ?? []) out.push(`${pad} - ${d}`);
  }
  return out;
}

/** Regions around every change, merged where they overlap or touch, in file order. */
export function buildRegions(changes: ChangeMap, lineCount: number, context = REGION_CONTEXT_LINES): ScanRegion[] {
  const positions = new Set<number>(changes.added);
  for (const at of changes.delsBefore.keys()) positions.add(Math.min(Math.max(at, 1), Math.max(lineCount, 1)));
  const sorted = [...positions].sort((a, b) => a - b);
  const regions: ScanRegion[] = [];
  for (const c of sorted) {
    const start = Math.max(1, c - context);
    const end = Math.min(Math.max(lineCount, 1), c + context);
    const last = regions[regions.length - 1];
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
      last.changes.push(c);
    } else {
      regions.push({ start, end, changes: [c], size: 0 });
    }
  }
  for (const r of regions) {
    let size = 0;
    for (let n = r.start; n <= r.end; n++) {
      if (changes.added.has(n)) size++;
      size += changes.delsBefore.get(n)?.length ?? 0;
    }
    if (r.end >= lineCount) size += changes.delsBefore.get(lineCount + 1)?.length ?? 0;
    r.size = size;
  }
  return regions;
}

const GAP = "...";

/**
 * Decide what the scanner sees of one file. Never throws on odd input: an
 * empty diff sends the whole file (up to the budget) with nothing marked.
 */
export function prepareScanFile(input: ScanFileInput, budget = SCAN_CHAR_BUDGET): PreparedScanFile {
  const lines = fileLines(input.content);
  const lineCount = lines.length;
  const width = String(Math.max(lineCount, 1)).length;
  const hasDiff = input.op === "create" || (Array.isArray(input.diff) && input.diff.length > 0);

  // A create is every line added, whatever the stored diff says.
  let changes: ChangeMap | null = null;
  if (input.op === "create") {
    changes = { added: new Set(lines.map((_, i) => i + 1)), delsBefore: new Map() };
  } else if (hasDiff) {
    changes = mapChanges(input.diff as DiffHunk[], lineCount);
  }
  const regions = changes ? buildRegions(changes, lineCount) : [];
  const addedLines = changes?.added ?? new Set<number>();

  const all = (): Set<number> => new Set(lines.map((_, i) => i + 1));
  const whole = render(lines, changes, 1, lineCount, width, true).join("\n");
  const base = { filePath: input.filePath, op: input.op, regions, addedLines, hasDiff, lineCount };
  if (whole.length <= budget) {
    return { ...base, mode: "whole", text: whole, sentLines: all(), partial: null };
  }

  // Regions to choose from. With no diff there is no change to centre on, so
  // the file is one region and only its start can be sent.
  const candidates: ScanRegion[] = regions.length
    ? regions
    : [{ start: 1, end: lineCount, changes: [], size: 0 }];
  const rendered = new Map<ScanRegion, string[]>();
  for (const r of candidates) rendered.set(r, render(lines, changes, r.start, r.end, width, r.end >= lineCount));

  const bySize = [...candidates].sort((a, b) => b.size - a.size || a.start - b.start);
  const chosen = new Set<ScanRegion>();
  let used = 0;
  for (const r of bySize) {
    const len = rendered.get(r)!.join("\n").length + (chosen.size ? GAP.length + 2 : 0);
    if (used + len <= budget) {
      chosen.add(r);
      used += len;
    }
  }

  const sentLines = new Set<number>();
  const unsent: Array<[number, number]> = [];
  let text: string;
  if (chosen.size === 0) {
    // The largest region alone is over the budget: send its first lines, cut
    // at a line, and report the rest. Sending nothing would leave the file
    // unscanned and block the gate for want of space, not for a finding.
    const r = bySize[0];
    const kept: string[] = [];
    let len = 0;
    let lastNumber = r.start - 1;
    for (const row of rendered.get(r)!) {
      if (len + row.length + 1 > budget) break;
      kept.push(row);
      len += row.length + 1;
      const n = Number(row.slice(0, width).trim());
      if (Number.isFinite(n) && n > 0) lastNumber = n;
    }
    // One line longer than the whole budget (minified or generated code): its
    // start is what can be read.
    if (kept.length === 0) {
      const rows = rendered.get(r)!;
      const first = rows.findIndex((row) => Number(row.slice(0, width).trim()) > 0);
      if (first >= 0) {
        kept.push(rows[first].slice(0, budget));
        lastNumber = Number(rows[first].slice(0, width).trim());
      }
    }
    for (let n = r.start; n <= lastNumber; n++) sentLines.add(n);
    if (lastNumber < r.end) unsent.push([lastNumber + 1, r.end]);
    for (const other of candidates) if (other !== r) unsent.push([other.start, other.end]);
    text = kept.join("\n");
  } else {
    const parts: string[] = [];
    for (const r of candidates) {
      if (!chosen.has(r)) {
        unsent.push([r.start, r.end]);
        continue;
      }
      parts.push(rendered.get(r)!.join("\n"));
      for (let n = r.start; n <= r.end; n++) sentLines.add(n);
    }
    text = parts.join(`\n${GAP}\n`);
  }
  unsent.sort((a, b) => a[0] - b[0]);
  return {
    ...base,
    mode: "regions",
    text,
    sentLines,
    partial: unsent.length ? { filePath: input.filePath, unsentRanges: unsent } : null,
  };
}

/**
 * A line number from the scanner's `lineRef`: a positive integer, or a string
 * that is only one ("42", "L42", or a range "L42-L45", taking its start).
 * Anything else is no usable location.
 */
export function parseLineRef(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isInteger(raw) && raw > 0 ? raw : null;
  if (typeof raw !== "string") return null;
  const m = /^\s*L?(\d{1,7})(?:\s*-\s*L?\d{1,7})?\s*$/i.exec(raw);
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 ? n : null;
}

/** Where a finding on `line` sits relative to the change. */
export function labelFinding(prep: PreparedScanFile, line: number | null): FindingOrigin {
  if (line == null || !prep.sentLines.has(line)) return "unknown";
  // A new file is all change, and an edit with no stored diff cannot be placed:
  // both count as introduced (fail closed).
  if (prep.op === "create" || !prep.hasDiff) return "introduced";
  if (prep.addedLines.has(line)) return "introduced";
  const region = prep.regions.find((r) => line >= r.start && line <= r.end);
  if (!region) return "existing";
  return region.changes.some((c) => Math.abs(line - c) <= INTRODUCED_DISTANCE) ? "introduced" : "existing";
}
