/**
 * Two refusals decided from the routine reader's view of each line (M-3c),
 * on an edit to an existing routine. Pure.
 *
 *  - Code above the first entry point. A routine's head is line 1, line 2 and
 *    the comment lines after them; the first line after line 1 that carries a
 *    label or a command ends it. An executable line ADDED before that line
 *    runs on every call to the routine (`DO ^ROUTINE` enters at line 1 and
 *    falls through), so it is refused. A comment added there is allowed, and
 *    changing or replacing that first line itself is allowed.
 *  - A label added that the routine already has. A label defined twice is
 *    ambiguous to every caller, so a change that adds one is refused. A new
 *    label with a new name, anywhere, is allowed.
 *
 * Strict edit matching is untouched: this runs only on files that applied.
 */
import { parseLine, type ParsedLine } from "../mIndex/lexer.js";

function linesOf(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** True when a line runs something: it has at least one command. */
const executable = (p: ParsedLine): boolean => !p.malformed && p.commands.length > 0;

/** 0-based index of the first line after line 1 with a label or a command, or the line count. */
export function firstBodyLine(lines: string[]): number {
  for (let i = 1; i < lines.length; i++) {
    const p = parseLine(lines[i]);
    if (p.label !== null || executable(p)) return i;
  }
  return lines.length;
}

/**
 * True when the change adds an executable line above the routine's first line
 * of code or entry point. The old head's lines are matched by text, so an
 * unchanged head line is never counted as added.
 */
export function addsCodeAboveFirstEntry(before: string, after: string): boolean {
  const was = linesOf(before);
  const now = linesOf(after);
  const body = firstBodyLine(was);
  const bodyText = was[body];
  // Where the old first body line now sits: the first line after line 1 equal
  // to it. When the change rewrote that line itself, the new routine's own
  // first body line ends the head, and nothing above it runs by definition.
  let end = firstBodyLine(now);
  if (bodyText !== undefined) {
    for (let i = 1; i < now.length; i++) {
      if (now[i] === bodyText) {
        end = i;
        break;
      }
    }
  }
  // Every line of the new head that is not one of the old head's lines is added.
  const oldHead = new Map<string, number>();
  for (const l of was.slice(1, body)) oldHead.set(l, (oldHead.get(l) ?? 0) + 1);
  for (let i = 1; i < end; i++) {
    const l = now[i];
    const left = oldHead.get(l) ?? 0;
    if (left > 0) {
      oldHead.set(l, left - 1);
      continue;
    }
    // Line 2 is rewritten by Kandryn (the patch number) and is never code.
    if (i === 1) continue;
    if (executable(parseLine(l))) return true;
  }
  return false;
}

function labelCounts(lines: string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lines) {
    const p = parseLine(l);
    if (p.label !== null) out.set(p.label, (out.get(p.label) ?? 0) + 1);
  }
  return out;
}

/** The labels the change defines more often than before, where they were already defined. */
export function duplicateLabelsAdded(before: string, after: string): string[] {
  const was = labelCounts(linesOf(before));
  const now = labelCounts(linesOf(after));
  const out: string[] = [];
  for (const [label, n] of now) {
    const prev = was.get(label) ?? 0;
    if (n > 1 && n > prev) out.push(label);
  }
  return out.sort();
}
