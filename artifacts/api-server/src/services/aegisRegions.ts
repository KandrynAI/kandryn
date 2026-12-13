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
 *   partly scanned, and the rest of that region is reported unsent);
 * - then, in the budget the regions left, the start of the file: the lines
 *   within its first 8,000 characters, which is what the scanner always read
 *   before. A finding there sits away from the change, so it is labelled
 *   already in the file, and it gates exactly as it did before. What does not
 *   fit is reported unsent, so the file reads as partly scanned.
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
/**
 * What the scanner read of every file before SEC-1: its first 8,000
 * characters. In region mode the lines they cover are added after the
 * regions, in whatever budget is left.
 */
export const FILE_START_CHARS = 8_000;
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
  let regionChars = 0;
  for (const r of bySize) {
    const len = rendered.get(r)!.join("\n").length + (chosen.size ? GAP.length + 2 : 0);
    if (regionChars + len <= budget) {
      chosen.add(r);
      regionChars += len;
    }
  }

  // Each sent part, placed by its first line so the text reads in file order.
  const pieces: Array<{ start: number; rows: string[] }> = [];
  const sentLines = new Set<number>();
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
    pieces.push({ start: r.start, rows: kept });
  } else {
    for (const r of candidates) {
      if (!chosen.has(r)) continue;
      pieces.push({ start: r.start, rows: rendered.get(r)! });
      for (let n = r.start; n <= r.end; n++) sentLines.add(n);
    }
  }

  // The start of the file, which the scanner always read before SEC-1, in
  // whatever budget the regions left, as parts of its own. Lines already sent
  // in a region are not repeated. What does not fit is reported unsent, like
  // a region that did not fit.
  const separator = GAP.length + 2;
  let used =
    pieces.reduce((sum, p) => sum + p.rows.join("\n").length, 0) + Math.max(0, pieces.length - 1) * separator;
  const startEnd = fileStartEnd(lines, FILE_START_CHARS);
  let full = false;
  let n = 1;
  while (n <= startEnd && !full) {
    if (sentLines.has(n)) {
      n++;
      continue;
    }
    const piece = { start: n, rows: [] as string[] };
    while (n <= startEnd && !sentLines.has(n)) {
      // A line and any deletion shown before it go together or not at all.
      const group = render(lines, changes, n, n, width, false);
      const cost = group.join("\n").length + (piece.rows.length ? 1 : pieces.length ? separator : 0);
      if (used + cost > budget) {
        full = true;
        break;
      }
      piece.rows.push(...group);
      used += cost;
      sentLines.add(n);
      n++;
    }
    if (piece.rows.length) pieces.push(piece);
  }

  pieces.sort((a, b) => a.start - b.start);
  const text = pieces.map((p) => p.rows.join("\n")).join(`\n${GAP}\n`);

  // Unsent: every line of a region, or of the file's start, that was not sent.
  const wanted: Array<[number, number]> = candidates.map((r) => [r.start, r.end]);
  if (startEnd >= 1) wanted.push([1, startEnd]);
  const unsent = mergeRanges(
    wanted.flatMap(([from, to]) => {
      const out: Array<[number, number]> = [];
      for (let k = from; k <= to; k++) {
        if (sentLines.has(k)) continue;
        const last = out[out.length - 1];
        if (last && last[1] === k - 1) last[1] = k;
        else out.push([k, k]);
      }
      return out;
    }),
  );
  return {
    ...base,
    mode: "regions",
    text,
    sentLines,
    partial: unsent.length ? { filePath: input.filePath, unsentRanges: unsent } : null,
  };
}

/** Overlapping or touching ranges joined, in order. */
function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const [from, to] of sorted) {
    const last = out[out.length - 1];
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/** The last line that starts within the first `chars` characters of the file. */
function fileStartEnd(lines: string[], chars: number): number {
  let offset = 0;
  let n = 0;
  for (const line of lines) {
    if (offset >= chars) break;
    n++;
    offset += line.length + 1;
  }
  return n;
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
