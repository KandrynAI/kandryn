/**
 * The M routine reader: the text of one routine and its file name in, its
 * structure out. Pure and deterministic. It never executes what it reads,
 * never touches the network or the file system, and never throws: bad input
 * returns `{status: "not_m_routine", reason}` and nothing else.
 *
 * See README.md in this folder for what it extracts and what it cannot.
 */
import { parseLine, tokenize, type Command, type ParsedLine, type Tok } from "./lexer.js";
import {
  UNRESOLVED_NOTE,
  type CallEdge,
  type CallKind,
  type DataAccess,
  type DataRef,
  type EntryPoint,
  type FileManCall,
  type LineInfo,
  type MRoutine,
  type NotMReason,
  type ReadResult,
  type RoutineHeader,
  type Unresolved,
  type UnresolvedReason,
} from "./types.js";

/** How many leading lines are searched for the "do not modify" and "generated" notices. */
export const HEADER_NOTICE_LINES = 12;

/** Above this share of malformed non-blank lines, the file is not read as M. */
export const MAX_MALFORMED_SHARE = 0.1;

const DO_NOT_MODIFY = /should not be modified|do not modify|must not be modified|not to be modified|do not edit/i;

/**
 * Notices a generator writes into what it produces. "Compiled" counts only
 * as "compiled from" or "compiled by": a bare "; Compiled <date>" is an
 * editor's save stamp, and "compiled code debugger" names a tool.
 */
const COMPILED = /automatically generated|\bgenerated (from|by)\b|will be lost the next time|\bcompiled (from|by)\b/i;

/** FileMan's namespaces: DI* (database server) and DD* (data dictionary, ScreenMan). */
const FILEMAN_ROUTINE = /^(DI|DD)[A-Z0-9]*$/;

/** Routines of the M-Unit test framework. */
const UNIT_TEST_ROUTINE = /^(%ut|XTMUNIT)[0-9]*$/i;

/** Classic FileMan calls take the file in a variable set on the same line. */
const CLASSIC_FILE_VARIABLE: Readonly<Record<string, string>> = { DIC: "DIC", DIE: "DIE", DIQ: "DIC" };

const NUMERIC = /^[0-9]+(\.[0-9]+)?$/;

/** How many leading lines may hold the header comment block. */
export const HEADER_COMMENT_LINES = 60;
/** One comment is cut to this many characters. */
export const COMMENT_MAX = 240;

/** M commands, full and abbreviated, that commented-out code starts with. */
const CODE_COMMAND =
  /^(B|BREAK|C|CLOSE|D|DO|E|ELSE|F|FOR|G|GOTO|H|HALT|HANG|I|IF|J|JOB|K|KILL|L|LOCK|M|MERGE|N|NEW|O|OPEN|Q|QUIT|R|READ|S|SET|TC|TCOMMIT|TRO|TROLLBACK|TS|TSTART|U|USE|V|VIEW|W|WRITE|X|XECUTE|Z[A-Z]*)(:\S+)?(\s+\S*[=^$"(@,]|\s*$)/i;

/**
 * Does a comment read as code? Commented-out code, an intrinsic or extrinsic
 * call with arguments, or a subscripted global. Such a comment is dropped
 * whole: the index keeps what a routine says about itself, never its code.
 */
export function commentLooksLikeCode(text: string): boolean {
  const t = text.trim();
  if (/\$\$?[A-Z%][A-Z0-9]*\(/i.test(t)) return true;
  if (/\^[%A-Z][A-Z0-9]*\(/i.test(t)) return true;
  // An entry reference followed by arguments or a list: `EN^XYZ(1)`, `EN^XYZ,TAG^ABC`.
  if (/^[%A-Z][A-Z0-9]*(\+[0-9]+)?\^[%A-Z][A-Z0-9]*[,(:]/i.test(t)) return true;
  return CODE_COMMAND.test(t);
}

/** A comment as kept: control characters out, spaces collapsed, cut; null when nothing worth keeping is left. */
export function cleanComment(raw: string): string | null {
  if (raw.startsWith(";")) return null; // `;;` is data, not a comment
  const t = raw
    .replace(/[\u0000-\u001f\u007f\ufffd]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!/[A-Za-z]{2}/.test(t)) return null; // separators, blank comments
  if (commentLooksLikeCode(t)) return null;
  return t.length > COMMENT_MAX ? t.slice(0, COMMENT_MAX) : t;
}

function notM(reason: NotMReason): ReadResult {
  return { status: "not_m_routine", reason };
}

/** The routine name a file name stands for: folders and `.m` dropped, a leading `_` read as `%`. */
export function routineNameFromFile(fileName: string): { name: string; routineName: string } {
  const name = fileName.split(/[\\/]/).pop() ?? "";
  const stem = name.replace(/\.m$/i, "");
  return { name, routineName: stem.startsWith("_") ? `%${stem.slice(1)}` : stem };
}

function looksBinary(text: string): boolean {
  if (text.includes("\u0000")) return true;
  let odd = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 12 && code !== 13) || code === 0xfffd) odd++;
  }
  return odd > text.length * 0.01;
}

function splitLines(text: string): string[] {
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function parseHeader(line2: ParsedLine | undefined): RoutineHeader | null {
  if (!line2 || line2.label !== null || !line2.body.startsWith(";;")) return null;
  const pieces = line2.body.slice(2).split(";");
  const at = (n: number) => (n < pieces.length ? pieces[n] : null);
  return { version: at(0), packageName: at(1), patches: at(2), date: at(3), build: at(4) };
}

interface LineContext {
  line: number;
  fromLabel: string;
  routine: string;
  edges: CallEdge[];
  refs: DataRef[];
  fileMan: FileManCall[];
  reasons: Set<UnresolvedReason>;
  naked: boolean;
  /** Variables set to a numeric literal earlier on this line (for classic FileMan calls). */
  numericSets: Map<string, string>;
}

function matchingParen(toks: Tok[], open: number): number {
  let depth = 0;
  for (let i = open; i < toks.length; i++) {
    const t = toks[i];
    if (t.t === "p" && t.v === "(") depth++;
    else if (t.t === "p" && t.v === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return toks.length - 1;
}

/** Split at commas outside parentheses. */
function splitArgs(toks: Tok[]): Tok[][] {
  const out: Tok[][] = [];
  let cur: Tok[] = [];
  let depth = 0;
  for (const t of toks) {
    if (t.t === "p" && t.v === "(") depth++;
    if (t.t === "p" && t.v === ")") depth--;
    if (depth === 0 && t.t === "p" && t.v === ",") {
      out.push(cur);
      cur = [];
    } else cur.push(t);
  }
  out.push(cur);
  return out;
}

const isP = (t: Tok | undefined, v: string) => t !== undefined && t.t === "p" && t.v === v;

/** Past an indirection operand starting at `i` (which is `@`): a name, a `@(...)` group or a `$fn`. */
function skipIndirection(toks: Tok[], i: number): number {
  let j = i + 1;
  const t = toks[j];
  if (t === undefined) return j;
  if (isP(t, "(")) return matchingParen(toks, j) + 1;
  if (t.t === "fn") {
    j++;
    return isP(toks[j], "(") ? matchingParen(toks, j) + 1 : j;
  }
  if (t.t === "name" || t.t === "num" || t.t === "str") {
    j++;
    // A subscripted name: @X(1)
    if (isP(toks[j], "(")) return matchingParen(toks, j) + 1;
    return j;
  }
  return j;
}

function addEdge(ctx: LineContext, kind: CallKind, label: string | null, routine: string | null, offset: boolean): void {
  const toRoutine = routine ?? ctx.routine;
  const toLabel = label;
  const targetLabel = toLabel ?? toRoutine;
  const fromKey = `m:entry:${ctx.fromLabel}^${ctx.routine}`;
  const toKey = `m:entry:${targetLabel}^${toRoutine}`;
  const edge: CallEdge = {
    key: `m:call:${ctx.fromLabel}^${ctx.routine}>${targetLabel}^${toRoutine}`,
    kind,
    fromKey,
    fromLabel: ctx.fromLabel,
    line: ctx.line,
    toKey,
    toLabel,
    toRoutine,
    local: routine === null,
    offset,
  };
  ctx.edges.push(edge);
}

function addGlobal(ctx: LineContext, name: string, access: DataAccess | null, extended: boolean): void {
  ctx.refs.push({ key: `m:global:${name}`, kind: "global", name, line: ctx.line, fromLabel: ctx.fromLabel, access, extended });
}

/** The literal file number in a FileMan call's first actual parameter, starting at `open` (a `(`). */
function literalFirstParam(toks: Tok[], open: number): string | null {
  if (!isP(toks[open], "(")) return null;
  const close = matchingParen(toks, open);
  const first = splitArgs(toks.slice(open + 1, close))[0] ?? [];
  if (first.length !== 1) return null;
  const t = first[0];
  if (t.t === "num" && NUMERIC.test(t.v)) return t.v;
  if (t.t === "str" && NUMERIC.test(t.v)) return t.v;
  return null;
}

function recordFileMan(ctx: LineContext, toks: Tok[], after: number, label: string | null, routine: string | null): void {
  if (routine === null || !FILEMAN_ROUTINE.test(routine)) return;
  let fileNumber = literalFirstParam(toks, after);
  if (fileNumber === null && label === null) {
    const variable = CLASSIC_FILE_VARIABLE[routine];
    if (variable) fileNumber = ctx.numericSets.get(variable) ?? null;
  }
  ctx.fileMan.push({ line: ctx.line, fromLabel: ctx.fromLabel, label, routine, fileNumber });
  if (fileNumber !== null) {
    ctx.refs.push({
      key: `m:file:${fileNumber}`,
      kind: "fileman_file",
      name: fileNumber,
      line: ctx.line,
      fromLabel: ctx.fromLabel,
      access: null,
      extended: false,
    });
  }
}

/** Intrinsic functions whose first argument is a target, and what that does to a global there. */
const FIRST_ARG_ACCESS: Readonly<Record<string, DataAccess | null>> = {
  I: "set",
  INCREMENT: "set",
  NA: null,
  NAME: null,
};

/**
 * Walk an expression's tokens, recording globals, extrinsic calls,
 * indirection and naked references. `targets` maps token indexes to the
 * access a global there gets; every other global gets `access`.
 */
function walk(ctx: LineContext, toks: Tok[], access: DataAccess | null, targets?: Map<number, DataAccess | null>): void {
  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    if (t.t === "at") {
      ctx.reasons.add("indirection");
      i++;
      continue;
    }
    if (t.t === "ext") {
      i = walkExtrinsic(ctx, toks, i + 1);
      continue;
    }
    if (t.t === "fn" && (t.v === "T" || t.v === "TEXT") && isP(toks[i + 1], "(")) {
      // $TEXT(TAG^RTN) names a line of a routine; it is neither a call nor a global.
      const close = matchingParen(toks, i + 1);
      if (toks.slice(i + 2, close).some((x) => x.t === "at")) ctx.reasons.add("indirection");
      i = close + 1;
      continue;
    }
    if (t.t === "caret") {
      if (t.naked) ctx.naked = true;
      else if (t.indirect) {
        /* the following `@` is seen next */
      } else if (t.name !== null) {
        let a: DataAccess | null = targets?.has(i) ? (targets.get(i) ?? null) : access;
        const fn = toks[i - 2];
        if (isP(toks[i - 1], "(") && fn !== undefined && fn.t === "fn" && fn.v in FIRST_ARG_ACCESS) a = FIRST_ARG_ACCESS[fn.v];
        addGlobal(ctx, t.name, a, t.extended);
      }
      i++;
      continue;
    }
    i++;
  }
}

/** An extrinsic call after `$$`, starting at `i`. Returns the index after the entry reference. */
function walkExtrinsic(ctx: LineContext, toks: Tok[], i: number): number {
  let label: string | null = null;
  let routine: string | null = null;
  let unresolved = false;
  const t = toks[i];
  if (t !== undefined && t.t === "at") {
    ctx.reasons.add("indirection");
    i = skipIndirection(toks, i);
    unresolved = true;
  } else if (t !== undefined && (t.t === "name" || t.t === "num")) {
    label = t.v;
    i++;
  }
  const c = toks[i];
  if (c !== undefined && c.t === "caret" && !c.naked) {
    if (c.indirect) {
      ctx.reasons.add("indirection");
      i = skipIndirection(toks, i + 1);
      unresolved = true;
    } else if (c.name !== null) {
      routine = c.name;
      i++;
    }
  }
  if (!unresolved && (label !== null || routine !== null)) {
    addEdge(ctx, "extrinsic", label, routine, false);
    recordFileMan(ctx, toks, i, label, routine);
  }
  return i;
}

/** One argument of DO, GOTO or JOB: an entry reference, then parameters and a postconditional. */
function walkEntryRefArg(ctx: LineContext, kind: CallKind, toks: Tok[]): void {
  let i = 0;
  let label: string | null = null;
  let routine: string | null = null;
  let unresolved = false;
  let offset = false;
  const first = toks[0];
  if (first === undefined) return;
  if (first.t === "at") {
    ctx.reasons.add("indirection");
    i = skipIndirection(toks, 0);
    unresolved = true;
  } else if (first.t === "name" || first.t === "num") {
    label = first.v;
    i = 1;
  }
  if (isP(toks[i], "+")) {
    offset = true;
    const start = i + 1;
    let depth = 0;
    i++;
    while (i < toks.length) {
      const t = toks[i];
      if (isP(t, "(")) depth++;
      else if (isP(t, ")")) depth--;
      else if (depth === 0 && ((t.t === "caret" && !t.naked) || isP(t, ":"))) break;
      i++;
    }
    walk(ctx, toks.slice(start, i), "read");
  }
  const c = toks[i];
  if (c !== undefined && c.t === "caret" && !c.naked) {
    if (c.indirect) {
      ctx.reasons.add("indirection");
      i = skipIndirection(toks, i + 1);
      unresolved = true;
    } else {
      routine = c.name;
      i++;
    }
  }
  if (!unresolved && (label !== null || routine !== null)) {
    addEdge(ctx, kind, label, routine, offset);
    recordFileMan(ctx, toks, i, label, routine);
  }
  walk(ctx, toks.slice(i), "read");
}

/** Token indexes of SET/MERGE targets (left of `=`), with whether `$PIECE`-style targets count. */
function setTargets(left: Tok[], allowPiece: boolean): Set<number> {
  const out = new Set<number>();
  const isTargetFn = (t: Tok | undefined) =>
    allowPiece && t !== undefined && t.t === "fn" && ["P", "PIECE", "E", "EXTRACT", "LI", "LIST"].includes(t.v);
  const group = isP(left[0], "(");
  let depth = 0;
  for (let i = 0; i < left.length; i++) {
    const t = left[i];
    if (t.t === "caret" && t.name !== null && !t.naked) {
      const prev = left[i - 1];
      if (i === 0) out.add(i);
      else if (group && depth === 1 && (isP(prev, "(") || isP(prev, ","))) out.add(i);
      else if (isP(prev, "(") && isTargetFn(left[i - 2])) out.add(i);
    }
    if (isP(t, "(")) depth++;
    else if (isP(t, ")")) depth--;
  }
  return out;
}

function indexOfTopLevel(toks: Tok[], v: string): number {
  let depth = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (isP(t, "(")) depth++;
    else if (isP(t, ")")) depth--;
    else if (depth === 0 && isP(t, v)) return i;
  }
  return -1;
}

function walkCommand(ctx: LineContext, cmd: Command): void {
  if (cmd.postcond !== null) walk(ctx, tokenize(cmd.postcond), "read");
  if (cmd.name === "XECUTE") ctx.reasons.add("xecute");
  if (cmd.args === null) return;
  const args = splitArgs(tokenize(cmd.args));
  for (const arg of args) {
    switch (cmd.name) {
      case "DO":
      case "GOTO":
      case "JOB":
        walkEntryRefArg(ctx, cmd.name === "DO" ? "do" : cmd.name === "GOTO" ? "goto" : "job", arg);
        break;
      case "SET":
      case "MERGE": {
        const eq = indexOfTopLevel(arg, "=");
        if (eq === -1) {
          walk(ctx, arg, "read");
          break;
        }
        const left = arg.slice(0, eq);
        const targets = new Map<number, DataAccess | null>();
        for (const i of setTargets(left, cmd.name === "SET")) targets.set(i, "set");
        walk(ctx, left, "read", targets);
        const right = arg.slice(eq + 1);
        walk(ctx, right, "read");
        // Remember `S DIC=200` for a classic FileMan call later on the line.
        const lhs = left.length === 1 ? left[0] : undefined;
        const rhs = right.length === 1 ? right[0] : undefined;
        if (lhs?.t === "name" && rhs !== undefined && (rhs.t === "num" || rhs.t === "str")) {
          if (NUMERIC.test(rhs.v)) ctx.numericSets.set(lhs.v, rhs.v);
          else ctx.numericSets.delete(lhs.v);
        } else if (lhs?.t === "name") ctx.numericSets.delete(lhs.v);
        break;
      }
      case "KILL": {
        const targets = new Map<number, DataAccess | null>();
        if (arg[0]?.t === "caret") targets.set(0, "kill");
        walk(ctx, arg, "read", targets);
        break;
      }
      case "LOCK": {
        let s = 0;
        if (isP(arg[0], "+") || isP(arg[0], "-")) s = 1;
        const colon = indexOfTopLevel(arg, ":");
        const ref = colon === -1 ? arg : arg.slice(0, colon);
        const targets = new Map<number, DataAccess | null>();
        if (ref[s]?.t === "caret") targets.set(s, "lock");
        if (isP(ref[s], "(")) {
          let depth = 0;
          for (let i = s; i < ref.length; i++) {
            const t = ref[i];
            if (t.t === "caret" && depth === 1 && (isP(ref[i - 1], "(") || isP(ref[i - 1], ","))) targets.set(i, "lock");
            if (isP(t, "(")) depth++;
            else if (isP(t, ")")) depth--;
          }
        }
        walk(ctx, ref, "read", targets);
        if (colon !== -1) walk(ctx, arg.slice(colon), "read");
        break;
      }
      case "READ": {
        const targets = new Map<number, DataAccess | null>();
        if (arg[0]?.t === "caret") targets.set(0, "set");
        walk(ctx, arg, "read", targets);
        break;
      }
      case null:
        // A command this reader does not know: references are kept, access is not claimed.
        walk(ctx, arg, null);
        break;
      default:
        if (cmd.name.startsWith("Z")) walk(ctx, arg, null);
        else walk(ctx, arg, "read");
    }
  }
}

function readUnchecked(text: string, fileName: string): ReadResult {
  if (typeof text !== "string" || text.trim().length === 0) return notM("empty");
  if (looksBinary(text)) return notM("binary");
  const raw = splitLines(text);
  const parsed = raw.map(parseLine);
  const first = parsed[0];
  if (!first || first.label === null || first.malformed || !first.body.startsWith(";")) return notM("no_routine_header");
  const nonBlank = raw.filter((l) => l.trim().length > 0).length;
  const malformed = parsed.filter((p, i) => p.malformed && raw[i].trim().length > 0).length;
  if (malformed > nonBlank * MAX_MALFORMED_SHARE) return notM("not_m_line_form");

  const routine = first.label;
  const file = routineNameFromFile(typeof fileName === "string" ? fileName : "");
  const entryPoints: EntryPoint[] = [];
  const edges: CallEdge[] = [];
  const refs: DataRef[] = [];
  const fileMan: FileManCall[] = [];
  const unresolved: Unresolved[] = [];
  const lines: LineInfo[] = [];
  const nakedLines: number[] = [];
  const stoppedLines: number[] = [];
  let doNotModify = false;
  let compiled = false;
  let currentLabel = routine;
  const headerComments: string[] = [];
  const labelComments: { label: string; line: number; text: string }[] = [];
  let inHeader = true;

  parsed.forEach((p, idx) => {
    const line = idx + 1;
    if (p.label !== null) {
      currentLabel = p.label;
      entryPoints.push({
        key: `m:entry:${p.label}^${routine}`,
        label: p.label,
        line,
        params: p.formals === null ? null : p.formals.length === 0 ? [] : p.formals.split(","),
      });
    }
    lines.push({ line, depth: p.depth, hasLabel: p.label !== null });
    if (idx > 0) {
      if (inHeader && (p.label !== null || p.commands.length > 0 || p.malformed || p.stopped || idx >= HEADER_COMMENT_LINES)) {
        inHeader = false;
      }
      const kept = p.comment === null ? null : cleanComment(p.comment);
      if (inHeader && kept) headerComments.push(kept);
      if (p.label !== null && kept) labelComments.push({ label: p.label, line, text: kept });
    }
    if (idx < HEADER_NOTICE_LINES) {
      const comment = p.body.includes(";") ? p.body.slice(p.body.indexOf(";")) : "";
      if (DO_NOT_MODIFY.test(comment)) doNotModify = true;
      if (COMPILED.test(comment)) compiled = true;
    }
    const ctx: LineContext = {
      line,
      fromLabel: currentLabel,
      routine,
      edges,
      refs,
      fileMan,
      reasons: new Set(),
      naked: false,
      numericSets: new Map(),
    };
    for (const cmd of p.commands) walkCommand(ctx, cmd);
    for (const reason of ["indirection", "xecute"] as const) {
      if (ctx.reasons.has(reason)) unresolved.push({ line, fromLabel: currentLabel, reason, note: UNRESOLVED_NOTE });
    }
    if (ctx.naked) nakedLines.push(line);
    if (p.stopped) stoppedLines.push(line);
  });

  const result: MRoutine = {
    status: "m_routine",
    language: "m",
    unit: { key: `m:routine:${routine}`, kind: "routine", name: routine },
    file: { name: file.name, routineName: file.routineName, matches: file.routineName === routine },
    entryPoints,
    callEdges: edges,
    dataRefs: refs,
    unresolved,
    lines,
    comments: { header: headerComments, byLabel: labelComments },
    m: {
      header: parseHeader(parsed[1]),
      doNotModify,
      compiled,
      testRoutine: edges.some((e) => !e.local && UNIT_TEST_ROUTINE.test(e.toRoutine)),
      fileManCalls: fileMan,
      nakedReferenceLines: nakedLines,
      stoppedLines,
    },
  };
  return result;
}

/** Read one M routine. Never throws. */
export function readRoutine(text: string, fileName: string): ReadResult {
  try {
    return readUnchecked(text, fileName);
  } catch {
    return notM("reader_error");
  }
}
