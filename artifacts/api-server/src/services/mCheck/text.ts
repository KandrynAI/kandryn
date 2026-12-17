/**
 * Small text helpers for the checker. Pure; nothing here runs what it reads.
 */

/** Split text into lines on any line ending; a final empty piece after the last ending is dropped. */
export function splitLines(text: string): string[] {
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Index of the first `;` outside a string in `body`, or -1. A `;` is not an M operator, so outside a string it starts a comment. */
export function commentStart(body: string): number {
  let inStr = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"') inStr = !inStr;
    else if (!inStr && c === ";") return i;
  }
  return -1;
}

/** Split on `sep` at the top level: outside strings and parentheses. */
export function splitTopLevel(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let inStr = false;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') inStr = !inStr;
    else if (inStr) continue;
    else if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (c === sep && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out;
}

/** Index of the first `ch` at the top level, or -1. */
export function indexOfTopLevel(s: string, ch: string): number {
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') inStr = !inStr;
    else if (inStr) continue;
    else if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (c === ch && depth === 0) return i;
  }
  return -1;
}

/** True when `s` has an odd number of double quotes (a doubled quote inside a string counts twice, so stays even). */
export function quotesUnbalanced(s: string): boolean {
  let n = 0;
  for (const c of s) if (c === '"') n++;
  return n % 2 === 1;
}

/** True when the parentheses outside strings in `s` do not pair up. */
export function parensUnbalanced(s: string): boolean {
  let depth = 0;
  let inStr = false;
  for (const c of s) {
    if (c === '"') inStr = !inStr;
    else if (inStr) continue;
    else if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth < 0) return true;
    }
  }
  return depth !== 0;
}
