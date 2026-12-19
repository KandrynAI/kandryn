/**
 * What the scorer (Synthesia) is shown of a candidate's change (M-3e).
 *
 * Until M-3e both ranking prompts carried `renderChangeSet`: each file's
 * resolved content cut at its first 4,000 characters. A change past that
 * point was never sent. Run 57 changed one line at line 118 of a long
 * routine, both candidates made the same correct edit, and the scorer, shown
 * only the top of the routine, wrote that there was "no visible change".
 *
 * The rule now, for every language: the changed lines are never cut. If a
 * candidate's changed lines cannot be shown inside the budget, the candidate
 * is not shown at all, and a candidate that was not shown is never scored.
 *
 * - Another language, every file within 4,000 characters: exactly the text
 *   it got before (the whole file is visible, so nothing was lost, and the
 *   pinned prompts stay byte-identical).
 * - Another language, any file over that: each changed line with its number,
 *   before and after, with up to CONTEXT_LINES unchanged lines either side
 *   when they fit. Unchanged lines are what is cut.
 * - M: always the before and after pairs with line numbers, and the whole
 *   label block each change sits in (from the label line to the line before
 *   the next label); the whole routine too when it fits. The count of changed
 *   lines is stated.
 *
 * Pure: no model, no database. The text is the caller's to wrap.
 */
import type { DiffLine, SuggestionFile } from "../../../../shared/types/codeSuggestion.js";
import { renderChangeSet } from "./suggestionFilesUtil.js";

/** Characters of change text one candidate may carry into a ranking prompt. */
export const SCORING_CHARS_PER_CANDIDATE = 40_000;
/** Today's per-file cut; at or under it a file is shown whole, as before. */
export const LEGACY_FILE_CHARS = 4_000;
/** Unchanged lines kept either side of a change outside M, when they fit. */
export const CONTEXT_LINES = 10;

export interface ScoringRender {
  /** False when the changed lines could not all be shown. Such a candidate is never scored. */
  shown: boolean;
  text: string;
  /** Lines added and removed across the change set. */
  added: number;
  removed: number;
}

interface FilePart {
  /** The smallest text that still shows every changed line (and, for M, its label block). */
  minimal: string;
  /** The preferred text, when it fits. Same as minimal when there is nothing to add. */
  full: string;
}

/** A line of M source that starts a label: anything but a space, a tab or a comment at column 1. */
export function isMLabelLine(line: string): boolean {
  return /^[%A-Za-z0-9]/.test(line);
}

function num(n: number | null): string {
  return String(n ?? "").padStart(5, " ");
}

/** One diff line, numbered: removed lines carry their old number, the rest their new one. */
function fmt(l: DiffLine): string {
  const marker = l.type === "add" ? "+" : l.type === "del" ? "-" : " ";
  const n = l.type === "del" ? l.oldNumber : l.newNumber;
  return `${marker}${num(n)} | ${l.content}`;
}

function flatLines(file: SuggestionFile): DiffLine[] | null {
  if (!file.diff) return null;
  return file.diff.flatMap((h) => h.lines);
}

function countLine(added: number, removed: number, m: boolean): string {
  const what = m ? "routine" : "file";
  const total = added + removed;
  return `Lines changed in this ${what}: ${total} (${added} added, ${removed} removed).`;
}

/** Index ranges [start, end] (inclusive) of each run of consecutive changed lines. */
function changedRuns(lines: DiffLine[]): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].type === "context") continue;
    if (runs.length && runs[runs.length - 1][1] === i - 1) runs[runs.length - 1][1] = i;
    else runs.push([i, i]);
  }
  return runs;
}

/** "before line 118: ..." / "after line 118: ..." for each changed run. */
function pairsText(lines: DiffLine[], runs: Array<[number, number]>): string {
  return runs
    .map(([a, b]) => {
      const seg = lines.slice(a, b + 1);
      const before = seg.filter((l) => l.type === "del").map((l) => `  before line ${l.oldNumber}: ${l.content}`);
      const after = seg.filter((l) => l.type === "add").map((l) => `  after line ${l.newNumber}: ${l.content}`);
      return [...(before.length ? before : ["  before: (no line; lines were added here)"]), ...(after.length ? after : ["  after: (no line; lines were removed here)"])].join("\n");
    })
    .join("\n\n");
}

/**
 * The label blocks (M) that hold a change, as index ranges into the diff
 * lines: from the label line at or before the change to the line before the
 * next label. Removed lines count as lines of the block they sat in.
 */
function labelBlocks(lines: DiffLine[], runs: Array<[number, number]>): Array<{ label: string; range: [number, number] }> {
  // Label starts, by index; a removed label line still opens a block for what follows it.
  const starts: number[] = [];
  for (let i = 0; i < lines.length; i++) if (isMLabelLine(lines[i].content)) starts.push(i);
  const blocks: Array<{ label: string; range: [number, number] }> = [];
  for (const [a, b] of runs) {
    let start = 0;
    for (const s of starts) if (s <= a) start = s;
    let end = lines.length - 1;
    for (const s of starts) {
      if (s > b) {
        end = s - 1;
        break;
      }
    }
    const last = blocks[blocks.length - 1];
    if (last && start <= last.range[1] + 1) {
      last.range[1] = Math.max(last.range[1], end);
      continue;
    }
    const labelLine = starts.includes(start) ? lines[start].content : "";
    const label = labelLine.match(/^[%A-Za-z0-9]+/)?.[0] ?? "(top of routine)";
    blocks.push({ label, range: [start, end] });
  }
  return blocks;
}

function renderRange(lines: DiffLine[], [a, b]: [number, number]): string {
  return lines.slice(a, b + 1).map(fmt).join("\n");
}

/** Outside M: changed runs with up to CONTEXT_LINES either side, merged where they meet. */
function contextRanges(lines: DiffLine[], runs: Array<[number, number]>, ctx: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const [a, b] of runs) {
    const s = Math.max(0, a - ctx);
    const e = Math.min(lines.length - 1, b + ctx);
    const last = out[out.length - 1];
    if (last && s <= last[1] + 1) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

function head(f: SuggestionFile): string {
  // A path repair (Edit reliability 2) is stated as a fact, as renderChangeSet does.
  const moved =
    f.applyDetail?.chosenPath && f.applyDetail.originalPath
      ? `\n(Kandryn note: the agent aimed at ${f.applyDetail.originalPath}, which does not exist. This edit was applied to ${f.applyDetail.chosenPath}, where it matched exactly.)`
      : "";
  return `--- ${f.op} ${f.filePath} ---${moved}`;
}

function filePart(f: SuggestionFile, m: boolean): FilePart | null {
  const h = head(f);
  if (f.op === "delete") {
    const t = `${h}\n(${m ? "routine" : "file"} deleted)`;
    return { minimal: t, full: t };
  }
  const content = f.content ?? "";
  if (f.op === "create") {
    const lines = content.split("\n");
    const numbered = lines.map((l, i) => `+${num(i + 1)} | ${l}`).join("\n");
    const t = m
      ? `${h}\n${countLine(lines.length, 0, true)}\nA new routine: every line below is added.\n${numbered}`
      : `${h}\n${countLine(lines.length, 0, false)}\nA new file: every line below is added.\n${numbered}`;
    return { minimal: t, full: t };
  }
  const lines = flatLines(f);
  // An edit with no stored diff cannot have its changed lines found.
  if (!lines) return null;
  const runs = changedRuns(lines);
  const added = lines.filter((l) => l.type === "add").length;
  const removed = lines.filter((l) => l.type === "del").length;
  if (runs.length === 0) {
    const t = `${h}\n${countLine(0, 0, m)}\n(This edit leaves the ${m ? "routine" : "file"} as it was.)`;
    return { minimal: t, full: t };
  }
  const top = `${h}\n${countLine(added, removed, m)}\nChanged lines, before and after, with their line numbers:\n${pairsText(lines, runs)}`;
  if (m) {
    const blocks = labelBlocks(lines, runs);
    const blockText = blocks
      .map((b) => `Label block ${b.label} (the whole block the change sits in; + added, - removed):\n${renderRange(lines, b.range)}`)
      .join("\n\n");
    const minimal = `${top}\n\n${blockText}`;
    const whole = `${top}\n\nThe change sits in label block${blocks.length > 1 ? "s" : ""} ${blocks.map((b) => b.label).join(", ")}. The whole routine after the change (+ added, - removed):\n${renderRange(lines, [0, lines.length - 1])}`;
    return { minimal, full: whole.length > minimal.length ? whole : minimal };
  }
  const changedOnly = runs.map((r) => renderRange(lines, r)).join("\n...\n");
  const withContext = contextRanges(lines, runs, CONTEXT_LINES)
    .map((r) => renderRange(lines, r))
    .join("\n...\n");
  return {
    minimal: `${top}\n\nThe changed lines in place (+ added, - removed):\n${changedOnly}`,
    full: `${top}\n\nThe changed lines in place, with up to ${CONTEXT_LINES} unchanged lines either side (+ added, - removed):\n${withContext}`,
  };
}

function totals(files: SuggestionFile[]): { added: number; removed: number } {
  return {
    added: files.reduce((n, f) => n + (f.linesAdded ?? 0), 0),
    removed: files.reduce((n, f) => n + (f.linesRemoved ?? 0), 0),
  };
}

/**
 * The change set as the scorer will see it, or `shown: false` when the
 * changed lines cannot all be shown within `budget` characters.
 */
export function renderForScoring(
  files: SuggestionFile[],
  opts: { m: boolean; budget?: number },
): ScoringRender {
  const budget = opts.budget ?? SCORING_CHARS_PER_CANDIDATE;
  const { added, removed } = totals(files);
  if (files.length === 0) return { shown: true, text: "(no files)", added, removed };

  // Outside M, a change set whose every file fits the old cut is sent exactly
  // as before: the whole of each file was already visible.
  if (!opts.m && files.every((f) => f.op === "delete" || (f.content ?? "").length <= LEGACY_FILE_CHARS)) {
    return { shown: true, text: renderChangeSet(files), added, removed };
  }

  const parts: FilePart[] = [];
  for (const f of files) {
    // Outside M a file within the old cut is still shown whole, as before.
    if (!opts.m && (f.op === "delete" || (f.content ?? "").length <= LEGACY_FILE_CHARS)) {
      const t = renderChangeSet([f]);
      parts.push({ minimal: t, full: t });
      continue;
    }
    const p = filePart(f, opts.m);
    if (!p) return { shown: false, text: "", added, removed };
    parts.push(p);
  }
  const sep = 2; // "\n\n"
  let size = parts.reduce((n, p) => n + p.minimal.length + sep, 0);
  if (size > budget) return { shown: false, text: "", added, removed };
  // Upgrade files to their fuller text, in order, while it fits.
  const chosen = parts.map((p) => p.minimal);
  for (let i = 0; i < parts.length; i++) {
    const extra = parts[i].full.length - parts[i].minimal.length;
    if (extra > 0 && size + extra <= budget) {
      chosen[i] = parts[i].full;
      size += extra;
    }
  }
  const lead = opts.m ? `${countLine(added, removed, true).replace("in this routine", "in this candidate")}\n\n` : "";
  return { shown: true, text: `${lead}${chosen.join("\n\n")}`, added, removed };
}

/** Two candidates made the same change: the same files, operations and resulting text. */
export function sameChange(a: SuggestionFile[], b: SuggestionFile[]): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  const key = (fs: SuggestionFile[]) =>
    [...fs]
      .map((f) => `${f.op}\u0000${f.filePath}\u0000${f.op === "delete" ? "" : f.content ?? ""}`)
      .sort()
      .join("\u0001");
  return key(a) === key(b);
}
