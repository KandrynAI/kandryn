/**
 * Spacing in an M edit (M-3f). Pure.
 *
 * Matching stays strict (patchService): an edit applies only where its search
 * text occurs exactly, once. This module never applies anything. It answers
 * two questions for the one correction an M edit gets when it did not match:
 *
 *  - `findSpacingMatch`: is there exactly one place in the routine whose lines
 *    equal the search text once runs of spaces outside quoted strings are read
 *    as one space? Then the correction prompt hands the model those lines as
 *    they are in the file, and its new edit must still match strictly.
 *  - `spacingKept`: does a replacement keep the spacing of every part of the
 *    text it did not change? A correction that "fixes" the match by rewriting
 *    the spacing around the change is refused.
 *
 * Quoted strings keep every space: `"A  B"` and `"A B"` are different values.
 * A quote inside a comment (after a `;` outside a string) is comment text,
 * not the start of a string. Only the space character is collapsed.
 */

interface Collapsed {
  text: string;
  /** For each character of `text`, where it starts and ends in the original. */
  start: number[];
  end: number[];
}

/** The text with every run of spaces outside a quoted string read as one space. */
function collapse(original: string): Collapsed {
  const out: string[] = [];
  const start: number[] = [];
  const end: number[] = [];
  let inQuote = false;
  let inComment = false;
  for (let i = 0; i < original.length; i++) {
    const c = original[i];
    if (c === "\n") {
      inQuote = false;
      inComment = false;
    } else if (!inComment && c === '"') {
      inQuote = !inQuote;
    } else if (!inQuote && !inComment && c === ";") {
      inComment = true;
    }
    if (c === " " && !inQuote && i > 0 && original[i - 1] === " " && out.length > 0 && out[out.length - 1] === " " && end[end.length - 1] === i) {
      end[end.length - 1] = i + 1;
      continue;
    }
    out.push(c);
    start.push(i);
    end.push(i + 1);
  }
  return { text: out.join(""), start, end };
}

/** Exported for tests: the collapsed form of one line or block. */
export function collapseSpaces(text: string): string {
  return collapse(text).text;
}

function linesOf(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export interface SpacingMatch {
  /** 1-based line number of the first line of the match. */
  line: number;
  /** How many lines it spans. */
  lineCount: number;
  /** The lines exactly as they are in the file, joined with "\n". */
  text: string;
}

/**
 * The one place in `content` whose whole lines equal `search` apart from runs
 * of spaces outside quoted strings, or null when there is none, more than one,
 * or the search already occurs exactly (then spacing is not the problem).
 */
export function findSpacingMatch(content: string, search: string): SpacingMatch | null {
  const file = content.replace(/\r\n/g, "\n");
  const wanted = linesOf(search);
  if (wanted.length === 0 || wanted.every((l) => l.trim() === "")) return null;
  if (file.includes(search.replace(/\r\n/g, "\n"))) return null;
  const want = wanted.map(collapseSpaces);
  const lines = linesOf(file);
  const hits: number[] = [];
  for (let i = 0; i + want.length <= lines.length; i++) {
    let same = true;
    for (let k = 0; k < want.length && same; k++) same = collapseSpaces(lines[i + k]) === want[k];
    if (same) {
      hits.push(i);
      if (hits.length > 1) return null;
    }
  }
  if (hits.length !== 1) return null;
  const i = hits[0];
  return { line: i + 1, lineCount: want.length, text: lines.slice(i, i + want.length).join("\n") };
}

/**
 * True when `replace` keeps the spacing of every part of `search` it did not
 * change. The changed part is found on the collapsed forms (the common start
 * and end are what stayed); the original text of that common start and end
 * must then be identical, character for character, in both.
 */
export function spacingKept(search: string, replace: string): boolean {
  const a = collapse(search.replace(/\r\n/g, "\n"));
  const b = collapse(replace.replace(/\r\n/g, "\n"));
  const A = search.replace(/\r\n/g, "\n");
  const B = replace.replace(/\r\n/g, "\n");
  const max = Math.min(a.text.length, b.text.length);
  let p = 0;
  while (p < max && a.text[p] === b.text[p]) p++;
  let s = 0;
  while (s < max - p && a.text[a.text.length - 1 - s] === b.text[b.text.length - 1 - s]) s++;
  const prefixA = p > 0 ? A.slice(0, a.end[p - 1]) : "";
  const prefixB = p > 0 ? B.slice(0, b.end[p - 1]) : "";
  if (prefixA !== prefixB) return false;
  const suffixA = s > 0 ? A.slice(a.start[a.text.length - s]) : "";
  const suffixB = s > 0 ? B.slice(b.start[b.text.length - s]) : "";
  return suffixA === suffixB;
}
