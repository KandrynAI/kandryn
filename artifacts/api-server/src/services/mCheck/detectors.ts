/**
 * How each rule in `rules.ts` is found. One detector per rule id; each takes
 * the prepared text and returns the line numbers (1-based) it fires on.
 * Pure: nothing here runs, imports or evaluates what it reads.
 */
import { tokenize, type Command, type ParsedLine } from "../mIndex/lexer.js";
import { commentStart, indexOfTopLevel, parensUnbalanced, quotesUnbalanced, splitTopLevel } from "./text.js";

export interface SideText {
  lines: string[];
  parsed: ParsedLine[];
}

export interface CheckContext extends SideText {
  /** The routine name the file name stands for, or null when no file name was given. */
  fileRoutineName: string | null;
  /** The text before the change, when supplied. */
  before: (SideText & { protectedRoutine: boolean }) | null;
}

export type Detector = (ctx: CheckContext) => number[];

/** Limits from the standard, as used by the detectors. */
export const LIMITS = {
  routineChars: 20_000,
  codeChars: 15_000,
  lineChars: 245,
  labelChars: 16,
} as const;

/**
 * Line 1 after the label and line start: a comment with at least two pieces,
 * the later ones holding a date (`;SITE/AUTHOR - what it does ;date`). The
 * author and description are not checked word by word: many routines write
 * them without the dash.
 */
const LINE1_COMMENT = /^;[^;]*;.*[0-9]/;
/** A patch list is empty (a routine never patched) or a list between double asterisks. */
const PATCH_LIST = /^(\*\*[^*]*\*\*)?$/;
const WHOLE_GLOBAL = /^\^(\[[^\]]*\]|\|[^|]*\|)?(%[A-Za-z0-9]*|[A-Za-z][A-Za-z0-9]*)$/;
const LABEL_OFFSET = /^(%?[A-Za-z0-9]*)\+/;
const IPV4 = /(?<![0-9.])([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})(?![0-9.])/g;

/** A version word (or a bare `v`) just before a dotted number: `v1.2.3.4`, `VERSION 5.0.1.2`, `ver: 1.0.0.12`. */
const VERSION_LEAD = /(?:\bv|\bver|\bvers|\bversion|\brelease|\bbuild)\s*[.:=#]?\s*["']?$/i;

const isBlank = (s: string) => s.trim().length === 0;

/** Each command on each line, with its 1-based line number. */
function* commands(ctx: SideText): Generator<[number, Command]> {
  for (let i = 0; i < ctx.parsed.length; i++) {
    for (const cmd of ctx.parsed[i].commands) yield [i + 1, cmd];
  }
}

function linesWhere(ctx: SideText, test: (cmd: Command) => boolean): number[] {
  const out: number[] = [];
  for (const [line, cmd] of commands(ctx)) if (test(cmd)) out.push(line);
  return out;
}

const named = (name: string) => (cmd: Command) => cmd.name === name;

/** Arguments of a command split at top-level commas, trimmed; empty when it has none. */
const argsOf = (cmd: Command) => (cmd.args === null ? [] : splitTopLevel(cmd.args, ",").map((a) => a.trim()));

/** The argument without a trailing `:postconditional` or `:timeout`. */
const beforeColon = (arg: string) => {
  const at = indexOfTopLevel(arg, ":");
  return at === -1 ? arg : arg.slice(0, at);
};

function line2Pieces(ctx: SideText): string[] | null {
  const p = ctx.parsed[1];
  if (!p || p.malformed || p.label !== null || p.depth !== 0 || !p.body.startsWith(";;")) return null;
  const pieces = p.body.slice(2).split(";");
  return pieces.length >= 4 ? pieces : null;
}

/** The build piece of line 2, or null when there is none. */
export function buildPiece(ctx: SideText): string | null {
  const pieces = line2Pieces(ctx);
  return pieces && pieces.length >= 5 ? pieces[4] : null;
}

function commentChars(ctx: SideText): number {
  let n = 0;
  for (const p of ctx.parsed) {
    if (p.malformed) continue;
    const at = commentStart(p.body);
    if (at !== -1) n += p.body.length - at;
  }
  return n;
}

/** Characters in the routine, counting one per line end. */
const totalChars = (ctx: SideText) => ctx.lines.reduce((n, l) => n + l.length + 1, 0);
/** Characters of code: the total less comments and line ends. */
const codeChars = (ctx: SideText) => totalChars(ctx) - ctx.lines.length - commentChars(ctx);

/** `^TMP` or `^UTILITY` keyed by the job: `^TMP($J,...)` or `^TMP("NAME",$J,...)`. */
const JOB_KEYED = /^\^(TMP|UTILITY)\((?:"[^"]*",)?\$J(?:OB)?\b/i;

/** The globals one argument names, each with the text from its caret on. */
function globalsIn(arg: string): string[] {
  const out: string[] = [];
  let inStr = false;
  for (let i = 0; i < arg.length; i++) {
    const c = arg[i];
    if (c === '"') inStr = !inStr;
    else if (!inStr && c === "^" && /[%A-Za-z]/.test(arg[i + 1] ?? "")) out.push(arg.slice(i));
  }
  return out;
}

/** A SET, MERGE or KILL that writes a global which is not job-keyed scratch storage. */
function writesGlobal(cmd: Command): boolean {
  if (cmd.name !== "SET" && cmd.name !== "MERGE" && cmd.name !== "KILL") return false;
  for (const raw of argsOf(cmd)) {
    let target = raw;
    if (cmd.name !== "KILL") {
      const eq = indexOfTopLevel(raw, "=");
      if (eq === -1) continue;
      target = raw.slice(0, eq);
    } else if (target.startsWith("(")) continue; // exclusive KILL: locals only
    if (globalsIn(target).some((g) => !JOB_KEYED.test(g))) return true;
  }
  return false;
}

export const DETECTORS: Readonly<Record<string, Detector>> = {
  line1_form: (ctx) => {
    const p = ctx.parsed[0];
    const ok = p !== undefined && !p.malformed && p.label !== null && p.formals === null && p.depth === 0 && LINE1_COMMENT.test(p.body);
    return ok ? [] : [1];
  },

  line1_name_file: (ctx) => {
    const p = ctx.parsed[0];
    if (!p || p.label === null || ctx.fileRoutineName === null || ctx.fileRoutineName === "") return [];
    return p.label === ctx.fileRoutineName ? [] : [1];
  },

  line2_form: (ctx) => (line2Pieces(ctx) === null ? [2] : []),

  line2_patch_list: (ctx) => {
    const pieces = line2Pieces(ctx);
    if (pieces === null) return [];
    return PATCH_LIST.test(pieces[2]) ? [] : [2];
  },

  line2_build_changed: (ctx) => {
    if (ctx.before === null) return [];
    const was = buildPiece(ctx.before);
    if (was === null) return [];
    return buildPiece(ctx) === was ? [] : [2];
  },

  routine_size: (ctx) => (totalChars(ctx) > LIMITS.routineChars ? [1] : []),

  routine_code_size: (ctx) => (codeChars(ctx) > LIMITS.codeChars ? [1] : []),

  line_too_long: (ctx) => ctx.lines.flatMap((l, i) => (l.length > LIMITS.lineChars ? [i + 1] : [])),

  line_bad_character: (ctx) =>
    ctx.lines.flatMap((l, i) => {
      for (let j = 0; j < l.length; j++) {
        const c = l.charCodeAt(j);
        if (c < 32 || c > 126) return [i + 1];
      }
      return [];
    }),

  trailing_blank: (ctx) => ctx.lines.flatMap((l, i) => (/[ \t]$/.test(l) ? [i + 1] : [])),

  empty_line: (ctx) => ctx.parsed.flatMap((p, i) => (p.label === null && !p.malformed && isBlank(p.body) ? [i + 1] : [])),

  label_invalid: (ctx) => ctx.parsed.flatMap((p, i) => (p.malformed && !isBlank(ctx.lines[i]) ? [i + 1] : [])),

  label_too_long: (ctx) => ctx.parsed.flatMap((p, i) => (p.label !== null && p.label.length > LIMITS.labelChars ? [i + 1] : [])),

  label_duplicate: (ctx) => {
    const seen = new Set<string>();
    const out: number[] = [];
    ctx.parsed.forEach((p, i) => {
      if (p.label === null) return;
      if (seen.has(p.label)) out.push(i + 1);
      seen.add(p.label);
    });
    return out;
  },

  label_offset: (ctx) =>
    linesWhere(ctx, (cmd) =>
      (cmd.name === "DO" || cmd.name === "GOTO" || cmd.name === "JOB") &&
      argsOf(cmd).some((a) => !a.startsWith("@") && LABEL_OFFSET.test(beforeColon(a))),
    ),

  lowercase_command: (ctx) => linesWhere(ctx, (cmd) => /[a-z]/.test(cmd.raw)),

  kill_argumentless: (ctx) => linesWhere(ctx, (cmd) => cmd.name === "KILL" && cmd.args === null),

  kill_exclusive: (ctx) => linesWhere(ctx, (cmd) => cmd.name === "KILL" && argsOf(cmd).some((a) => a.startsWith("("))),

  new_argumentless: (ctx) => linesWhere(ctx, (cmd) => cmd.name === "NEW" && cmd.args === null),

  new_exclusive: (ctx) => linesWhere(ctx, (cmd) => cmd.name === "NEW" && argsOf(cmd).some((a) => a.startsWith("("))),

  kill_whole_global: (ctx) => linesWhere(ctx, (cmd) => cmd.name === "KILL" && argsOf(cmd).some((a) => WHOLE_GLOBAL.test(a))),

  vendor_function: (ctx) =>
    linesWhere(ctx, (cmd) =>
      [cmd.postcond, cmd.args].some(
        (s) => s !== null && tokenize(s).some((t) => t.t === "fn" && (t.v.startsWith("Z") || t.v === "V" || t.v === "VIEW")),
      ),
    ),

  vendor_command: (ctx) => linesWhere(ctx, (cmd) => cmd.name !== null && cmd.name.startsWith("Z")),

  view_command: (ctx) => linesWhere(ctx, named("VIEW")),

  break_command: (ctx) => linesWhere(ctx, named("BREAK")),

  open_command: (ctx) => linesWhere(ctx, named("OPEN")),

  close_command: (ctx) => linesWhere(ctx, named("CLOSE")),

  halt_command: (ctx) =>
    linesWhere(ctx, (cmd) => {
      const up = cmd.raw.toUpperCase();
      if (up === "HALT") return true;
      // `H` with an argument is HANG; without one it is HALT.
      return cmd.name === "HALT" && cmd.args === null && "HALT".startsWith(up);
    }),

  job_command: (ctx) => linesWhere(ctx, named("JOB")),

  read_no_timeout: (ctx) =>
    linesWhere(ctx, (cmd) =>
      cmd.name === "READ" &&
      argsOf(cmd).some((a) => a.length > 0 && !`"!#?/`.includes(a[0]) && indexOfTopLevel(a, ":") === -1),
    ),

  lock_no_timeout: (ctx) =>
    linesWhere(ctx, (cmd) => cmd.name === "LOCK" && argsOf(cmd).some((a) => a.length > 0 && !a.startsWith("-") && indexOfTopLevel(a, ":") === -1)),

  lock_not_incremental: (ctx) =>
    linesWhere(ctx, (cmd) => cmd.name === "LOCK" && argsOf(cmd).some((a) => a.length > 0 && !a.startsWith("+") && !a.startsWith("-"))),

  extended_reference: (ctx) =>
    linesWhere(ctx, (cmd) => [cmd.postcond, cmd.args].some((s) => s !== null && tokenize(s).some((t) => t.t === "caret" && t.extended))),

  // M-3c: only lines the change brought in (a line of the same text before is not new).
  global_direct_write: (ctx) => {
    if (ctx.before === null) return [];
    const was = new Map<string, number>();
    for (const l of ctx.before.lines) was.set(l, (was.get(l) ?? 0) + 1);
    const out: number[] = [];
    for (let i = 0; i < ctx.parsed.length; i++) {
      const text = ctx.lines[i];
      const left = was.get(text) ?? 0;
      if (left > 0) {
        was.set(text, left - 1);
        continue;
      }
      if (ctx.parsed[i].commands.some(writesGlobal)) out.push(i + 1);
    }
    return out;
  },

  set_percent_global: (ctx) =>
    linesWhere(ctx, (cmd) =>
      (cmd.name === "SET" || cmd.name === "MERGE") &&
      argsOf(cmd).some((a) => {
        const eq = indexOfTopLevel(a, "=");
        if (eq === -1) return false;
        return tokenize(a.slice(0, eq)).some((t) => t.t === "caret" && t.name !== null && t.name.startsWith("%"));
      }),
    ),

  unbalanced_quotes: (ctx) =>
    linesWhere(ctx, (cmd) => [cmd.postcond, cmd.args].some((s) => s !== null && quotesUnbalanced(s))),

  unbalanced_parentheses: (ctx) =>
    linesWhere(ctx, (cmd) => [cmd.postcond, cmd.args].some((s) => s !== null && !quotesUnbalanced(s) && parensUnbalanced(s))),

  dot_depth_jump: (ctx) => {
    const out: number[] = [];
    let prev = 0;
    ctx.parsed.forEach((p, i) => {
      if (p.malformed || isBlank(ctx.lines[i])) return;
      if (p.depth > prev + 1) out.push(i + 1);
      prev = p.depth;
    });
    return out;
  },

  // Never line 2 (its pieces are version, package, patches and date), never a
  // number led by a version word, and never one with a zero-led part
  // (`2.0.1.05`), which an address does not have.
  address_literal: (ctx) =>
    ctx.lines.flatMap((l, i) => {
      if (i === 1) return [];
      for (const m of l.matchAll(IPV4)) {
        const parts = m.slice(1, 5);
        if (!parts.every((part) => Number(part) <= 255)) continue;
        if (parts.some((part) => part.length > 1 && part.startsWith("0"))) continue;
        if (VERSION_LEAD.test(l.slice(0, m.index))) continue;
        return [i + 1];
      }
      return [];
    }),

  edit_protected_routine: (ctx) => {
    if (ctx.before === null || !ctx.before.protectedRoutine) return [];
    const a = ctx.lines;
    const b = ctx.before.lines;
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) if (a[i] !== b[i]) return [Math.min(i + 1, Math.max(a.length, 1))];
    return [];
  },
};
