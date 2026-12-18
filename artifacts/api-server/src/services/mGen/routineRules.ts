/**
 * Line 1 and line 2 of an M routine, decided by the server (M-3a). Pure.
 *
 * Line 2 of a routine is `<line start>;;version;package;**patches**;date;Build n`.
 * The model is told to leave it alone, and the server does not trust that:
 * after an edit is applied, line 2 is set to the original line 2, with the
 * project's patch number added to the patch list when a patch id is set. A
 * change to the build piece (the last piece, set by the release tooling) is
 * refused for that file, and so is a change that moves or removes line 2.
 *
 * A new routine's first two lines are written here from the project's release
 * settings, never taken from the model.
 */

/** A routine name: `%` allowed first, then a letter, then letters and digits, 16 at most. */
const ROUTINE_NAME = /^%?[A-Z][A-Z0-9]{0,15}$/;
/** A patch id: NAMESPACE*version*number, for example ZZS*1.0*12. */
export const PATCH_ID = /^%?[A-Z][A-Z0-9]{0,7}\*[0-9]+(\.[0-9]+)*\*[0-9]{1,6}$/;
/** Line 2's shape: a line start, then `;;`, then its pieces. */
const LINE2 = /^([ \t]+);;(.*)$/;
/** Line 1's shape: the routine name, a line start, then a comment. */
const LINE1 = /^(%?[A-Z][A-Z0-9]*)([ \t]+);(.*)$/;
export const MAX_LINE = 245;

/** The routine a file stands for: `ABC.m` is ABC, `_ABC.m` is %ABC. Null when it is not a valid routine name. */
export function routineNameFromPath(path: string): string | null {
  const file = path.split("/").pop() ?? "";
  if (!/\.m$/.test(file)) return null;
  const stem = file.slice(0, -2);
  const name = stem.startsWith("_") ? `%${stem.slice(1)}` : stem;
  return ROUTINE_NAME.test(name) ? name : null;
}

/** The patch number of a patch id (`ZZS*1.0*12` is 12), or null. */
export function patchNumberOf(patchId: string | null | undefined): string | null {
  if (!patchId || !PATCH_ID.test(patchId)) return null;
  return patchId.slice(patchId.lastIndexOf("*") + 1);
}

/** The version of a patch id (`ZZS*1.0*12` is 1.0), or null. */
export function patchVersionOf(patchId: string | null | undefined): string | null {
  if (!patchId || !PATCH_ID.test(patchId)) return null;
  return patchId.split("*")[1];
}

interface Split {
  lines: string[];
  eol: string;
  /** Whether the text ended with a line end. */
  trailing: boolean;
}

function split(text: string): Split {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const trailing = text.endsWith(eol);
  const body = trailing ? text.slice(0, -eol.length) : text;
  return { lines: body.length === 0 ? [] : body.split(eol), eol, trailing };
}

function join(s: Split): string {
  return s.lines.join(s.eol) + (s.trailing ? s.eol : "");
}

export interface Line2 {
  lineStart: string;
  /** The pieces after `;;`: version, package, patches, date, then the build piece when present. */
  pieces: string[];
}

/** Line 2's parts, or null when the line is not a `;;` line with at least four pieces. */
export function parseLine2(line: string | undefined): Line2 | null {
  if (line === undefined) return null;
  const m = LINE2.exec(line);
  if (!m) return null;
  const pieces = m[2].split(";");
  return pieces.length >= 4 ? { lineStart: m[1], pieces } : null;
}

/** The build piece of line 2 (the fifth piece), or null when there is none. */
export function buildPieceOf(line: string | undefined): string | null {
  const l2 = parseLine2(line);
  return l2 && l2.pieces.length >= 5 ? l2.pieces[4] : null;
}

/**
 * Line 2 with a patch number added to its patch list, in release order (at the
 * end). Unchanged when the number is already listed. `full` when the line
 * would pass 245 characters: the caller then keeps line 2 as it was, and a
 * person adds the number.
 */
export function addPatch(line: string, patchNumber: string): { line: string; added: boolean; full: boolean } {
  const l2 = parseLine2(line);
  if (!l2) return { line, added: false, full: false };
  const list = l2.pieces[2];
  const inner = /^\*\*(.*)\*\*$/.exec(list);
  if (list !== "" && !inner) return { line, added: false, full: false };
  const numbers = inner ? inner[1].split(",").filter((n) => n !== "") : [];
  if (numbers.includes(patchNumber)) return { line, added: false, full: false };
  const pieces = [...l2.pieces];
  pieces[2] = `**${[...numbers, patchNumber].join(",")}**`;
  const next = `${l2.lineStart};;${pieces.join(";")}`;
  if (next.length > MAX_LINE) return { line, added: false, full: true };
  return { line: next, added: true, full: false };
}

export type Line2Outcome =
  | { ok: true; content: string; line2: "kept" | "patch_added" | "patch_list_full" }
  | { ok: false; code: "m_build_piece_changed" | "m_line2_moved" };

/**
 * Set line 2 of an edited routine. `original` is the routine before the
 * change, `changed` after the agent's hunks were applied. With a patch number
 * the original line 2 gains it; without one it is kept exactly as it was.
 * Whatever the agent wrote on line 2 is replaced, except that a changed build
 * piece refuses the file, and so does a change that left no line 2 where the
 * routine had one. A routine that had no line 2 is returned unchanged.
 */
export function enforceLine2(original: string, changed: string, patchNumber: string | null): Line2Outcome {
  const before = split(original);
  const after = split(changed);
  const was = before.lines[1];
  if (parseLine2(was) === null) return { ok: true, content: changed, line2: "kept" };
  const now = after.lines[1];
  if (parseLine2(now) === null) return { ok: false, code: "m_line2_moved" };
  if (buildPieceOf(now) !== buildPieceOf(was)) return { ok: false, code: "m_build_piece_changed" };
  let line2: "kept" | "patch_added" | "patch_list_full" = "kept";
  let target = was;
  if (patchNumber) {
    const p = addPatch(was, patchNumber);
    target = p.line;
    line2 = p.added ? "patch_added" : p.full ? "patch_list_full" : "kept";
  }
  after.lines[1] = target;
  return { ok: true, content: join(after), line2 };
}

/** Today as line 1 writes it: MM/DD/YYYY. */
export function line1Date(d: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getUTCMonth() + 1)}/${two(d.getUTCDate())}/${d.getUTCFullYear()}`;
}

/**
 * The description an agent gave on line 1 of a new routine, cleaned: the text
 * after `SITE/PROGRAMMER - ` when written that way, plain ASCII, upper case,
 * no semicolons, at most `max` characters. "NEW ROUTINE" when there is none.
 */
export function descriptionFrom(line1: string | undefined, max: number): string {
  const m = line1 ? LINE1.exec(line1) : null;
  let text = m ? m[3].split(";")[0] : "";
  const dash = text.indexOf(" - ");
  if (dash >= 0) text = text.slice(dash + 3);
  text = text.replace(/[^\x20-\x7e]/g, "").replace(/;/g, " ").replace(/\s+/g, " ").trim().toUpperCase();
  if (!text) text = "NEW ROUTINE";
  return text.slice(0, Math.max(0, max)).trim() || "NEW ROUTINE";
}

export interface NewRoutineHeader {
  name: string;
  siteProgrammer: string;
  date: Date;
  lineStart: string;
  version: string;
  packageName: string;
  versionDate: string;
  patchNumber: string | null;
}

/**
 * Lines 1 and 2 of a new routine, from the settings and the package's own
 * line 2, with the agent's description kept on line 1.
 */
export function newRoutineLines(h: NewRoutineHeader, agentLine1: string | undefined): [string, string] {
  const head = `${h.name}${h.lineStart};${h.siteProgrammer} - `;
  const tail = ` ;${line1Date(h.date)}`;
  const line1 = `${head}${descriptionFrom(agentLine1, MAX_LINE - head.length - tail.length)}${tail}`;
  const patches = h.patchNumber ? `**${h.patchNumber}**` : "";
  const line2 = `${h.lineStart};;${h.version};${h.packageName};${patches};${h.versionDate}`;
  return [line1, line2];
}

/**
 * Put the server's lines 1 and 2 on a new routine the agent wrote. When the
 * agent's text starts with a line 1 (and a `;;` line 2), those are replaced;
 * otherwise the two lines are put in front.
 */
export function withNewRoutineHeader(content: string, header: NewRoutineHeader): string {
  const s = split(content);
  if (s.lines.length === 0) s.trailing = true;
  const hasLine1 = s.lines.length > 0 && LINE1.test(s.lines[0]);
  const agentLine1 = hasLine1 ? s.lines[0] : undefined;
  const [l1, l2] = newRoutineLines(header, agentLine1);
  const drop = hasLine1 ? (parseLine2(s.lines[1]) || /^[ \t]+;;/.test(s.lines[1] ?? "") ? 2 : 1) : 0;
  s.lines = [l1, l2, ...s.lines.slice(drop)];
  return join(s);
}

/** Line 2's version, package name, date and line start, read from an existing routine's text. */
export function packageLine2(text: string): { lineStart: string; version: string; packageName: string; date: string } | null {
  const l2 = parseLine2(split(text).lines[1]);
  if (!l2) return null;
  const [version, packageName, , date] = l2.pieces;
  if (!version || !packageName || !date) return null;
  return { lineStart: l2.lineStart, version, packageName, date };
}

/** Does this routine text call the M-Unit framework (a test routine)? */
export function isTestRoutineText(text: string): boolean {
  return /\^%ut\b/i.test(text);
}
