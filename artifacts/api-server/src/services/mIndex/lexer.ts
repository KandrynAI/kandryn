/**
 * The M line and expression tokenizer behind the routine reader. Pure: it
 * reads text and returns tokens, and never runs anything it reads.
 *
 * A line is `[label[(formals)]] <line start> [dots] commands [;comment]`.
 * A command is `NAME[:postconditional]` followed by one space and its
 * arguments, or by two spaces (or the end of the line) when it has none.
 * Arguments end at the first space outside a string.
 */

/** Full command names, each with its shortest form. Z commands are left to the implementation. */
const COMMANDS: ReadonlyArray<readonly [string, string]> = [
  ["BREAK", "B"], ["CLOSE", "C"], ["DO", "D"], ["ELSE", "E"], ["FOR", "F"],
  ["GOTO", "G"], ["HALT", "H"], ["HANG", "H"], ["IF", "I"], ["JOB", "J"],
  ["KILL", "K"], ["LOCK", "L"], ["MERGE", "M"], ["NEW", "N"], ["OPEN", "O"],
  ["QUIT", "Q"], ["READ", "R"], ["SET", "S"], ["TCOMMIT", "TC"],
  ["TRESTART", "TRE"], ["TROLLBACK", "TRO"], ["TSTART", "TS"], ["USE", "U"],
  ["VIEW", "V"], ["WRITE", "W"], ["XECUTE", "X"],
];

/**
 * The full name for a command as written, in any case, from its shortest
 * form up to its full name. `H` reads as HALT (HANG is told apart only by
 * its argument, which nothing here needs). Z commands come back as written,
 * upper-cased. Unknown names return null.
 */
export function commandName(raw: string): string | null {
  const up = raw.toUpperCase();
  if (up.length === 0) return null;
  if (up.startsWith("Z")) return up;
  // Longest abbreviation first so TRO is not read as TS or T-anything.
  let best: string | null = null;
  let bestAbbr = 0;
  for (const [full, abbr] of COMMANDS) {
    if (up.length >= abbr.length && up.startsWith(abbr) && full.startsWith(up) && abbr.length > bestAbbr) {
      best = full;
      bestAbbr = abbr.length;
    }
  }
  return best;
}

export interface Command {
  /** Canonical name (`SET`), or null for a name this reader does not know. */
  name: string | null;
  raw: string;
  postcond: string | null;
  /** Null when the command has no arguments. */
  args: string | null;
}

export interface ParsedLine {
  label: string | null;
  /** Formal list text between the parentheses; null when there is none. */
  formals: string | null;
  depth: number;
  commands: Command[];
  /** True when the line is neither `<line start>...` nor `LABEL...`. */
  malformed: boolean;
  /** True when reading stopped before the end: something other than a command or a comment where a command was expected. */
  stopped: boolean;
  /** The text after the line start and dots, or "" when there is none. */
  body: string;
  /**
   * The comment: what follows a `;` met where a command was expected, without
   * the `;`. Null when the line has none, is malformed, or reading stopped
   * before reaching one. Never any part of a command or its arguments.
   */
  comment: string | null;
}

const LABEL = /^(%[A-Za-z0-9]*|[A-Za-z][A-Za-z0-9]*|[0-9]+)/;

const isLs = (c: string | undefined) => c === " " || c === "\t";

/** Index of the first space or tab outside a string, from `i`; the length when none. */
function endOfArgument(s: string, i: number): number {
  let inStr = false;
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === '"') inStr = !inStr;
    else if (!inStr && isLs(c)) return i;
  }
  return s.length;
}

export function parseLine(text: string): ParsedLine {
  let i = 0;
  let label: string | null = null;
  let formals: string | null = null;
  let malformed = false;

  if (!isLs(text[0]) && text.length > 0) {
    const m = LABEL.exec(text);
    const next = m ? text[m[0].length] : undefined;
    if (m && (next === undefined || isLs(next) || next === "(" || next === ";")) {
      label = m[0];
      i = m[0].length;
      if (text[i] === "(") {
        const close = text.indexOf(")", i);
        if (close === -1) {
          formals = text.slice(i + 1);
          i = text.length;
        } else {
          formals = text.slice(i + 1, close);
          i = close + 1;
        }
      }
    } else {
      malformed = true;
    }
  }
  // Line start: a tab, or one or more spaces.
  while (isLs(text[i])) i++;
  // Dots, with spaces between them.
  let depth = 0;
  while (i < text.length && (text[i] === "." || isLs(text[i]))) {
    if (text[i] === ".") depth++;
    i++;
  }
  const body = malformed ? text : text.slice(i);
  const commands: Command[] = [];
  let stopped = false;
  if (malformed) return { label, formals, depth: 0, commands, malformed, stopped, body, comment: null };

  let comment: string | null = null;
  while (i < text.length) {
    const c = text[i];
    if (c === ";") {
      comment = text.slice(i + 1);
      break;
    }
    if (isLs(c)) { i++; continue; }
    const start = i;
    while (i < text.length && /[A-Za-z]/.test(text[i])) i++;
    const raw = text.slice(start, i);
    if (raw.length === 0) {
      stopped = true; // not a command: stop reading this line
      break;
    }
    let postcond: string | null = null;
    if (text[i] === ":") {
      const end = endOfArgument(text, i + 1);
      postcond = text.slice(i + 1, end);
      i = end;
    }
    let args: string | null = null;
    if (i < text.length && isLs(text[i])) {
      if (i + 1 < text.length && !isLs(text[i + 1])) {
        const end = endOfArgument(text, i + 1);
        args = text.slice(i + 1, end);
        i = end;
      }
    } else if (i < text.length) {
      // Something other than a space straight after the command name.
      stopped = true;
      break;
    }
    commands.push({ name: commandName(raw), raw, postcond, args });
  }
  return { label, formals, depth, commands, malformed, stopped, body, comment: stopped ? null : comment };
}

export type Tok =
  | { t: "str"; v: string }
  | { t: "num"; v: string }
  | { t: "name"; v: string }
  | { t: "caret"; name: string | null; naked: boolean; extended: boolean; indirect: boolean }
  /** `$$`, an extrinsic call. */
  | { t: "ext" }
  /** `$NAME`: an intrinsic function or special variable, upper-cased. */
  | { t: "fn"; v: string }
  | { t: "at" }
  | { t: "p"; v: string };

const NAME = /^(%[A-Za-z0-9]*|[A-Za-z][A-Za-z0-9]*)/;
const NUM = /^([0-9]+(\.[0-9]*)?|\.[0-9]+)([Ee][+-]?[0-9]+)?/;

/** Skip a quoted string starting at `i` (which is a quote); returns the index after it. */
function skipString(s: string, i: number): number {
  i++;
  while (i < s.length) {
    if (s[i] === '"') {
      if (s[i + 1] === '"') { i += 2; continue; }
      return i + 1;
    }
    i++;
  }
  return i;
}

/** Tokens of one argument string, or a postconditional. Never throws. */
export function tokenize(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"') {
      const end = skipString(s, i);
      out.push({ t: "str", v: s.slice(i + 1, Math.max(i + 1, end - 1)).replace(/""/g, '"') });
      i = end;
      continue;
    }
    if (c === "^") {
      const n = s[i + 1];
      if (n === "(") {
        out.push({ t: "caret", name: null, naked: true, extended: false, indirect: false });
        i++;
        continue;
      }
      if (n === "@") {
        out.push({ t: "caret", name: null, naked: false, extended: false, indirect: true });
        i++;
        continue;
      }
      let j = i + 1;
      let extended = false;
      if (n === "[" || n === "|") {
        extended = true;
        const close = n === "[" ? "]" : "|";
        j++;
        while (j < s.length && s[j] !== close) j = s[j] === '"' ? skipString(s, j) : j + 1;
        j++;
      }
      const m = NAME.exec(s.slice(j));
      out.push({ t: "caret", name: m ? m[0] : null, naked: false, extended, indirect: false });
      i = j + (m ? m[0].length : 0);
      continue;
    }
    if (c === "$") {
      if (s[i + 1] === "$") { out.push({ t: "ext" }); i += 2; continue; }
      const m = /^[A-Za-z%][A-Za-z0-9]*/.exec(s.slice(i + 1));
      if (m) { out.push({ t: "fn", v: m[0].toUpperCase() }); i += 1 + m[0].length; continue; }
      out.push({ t: "p", v: "$" });
      i++;
      continue;
    }
    if (c === "@") { out.push({ t: "at" }); i++; continue; }
    const rest = s.slice(i);
    const num = NUM.exec(rest);
    if (num && /[0-9.]/.test(c)) { out.push({ t: "num", v: num[0] }); i += num[0].length; continue; }
    const name = NAME.exec(rest);
    if (name) { out.push({ t: "name", v: name[0] }); i += name[0].length; continue; }
    out.push({ t: "p", v: c });
    i++;
  }
  return out;
}
