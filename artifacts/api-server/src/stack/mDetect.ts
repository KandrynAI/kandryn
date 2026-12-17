/**
 * Is this an M (MUMPS) repository? (M-1)
 *
 * Decided by evidence, never by the `.m` extension alone: Objective-C and
 * MATLAB use `.m` too. Pure apart from the injected reader, which the caller
 * backs with the normal repository read path, so the never-read filter applies
 * to every file read here.
 *
 * Evidence for M:
 *  - a sampled `.m` file whose first line is a routine name (the file's own
 *    name, `_NAME.m` read as `%NAME`) followed by a comment, and whose second
 *    line starts with a double semicolon;
 *  - a `Packages.csv` with the VistA header, or a `Packages/<name>/Routines`
 *    layout, which decide the backend ("vista" rather than "m").
 * Evidence against: Objective-C markers (`@interface`, `@implementation`,
 * `#import`) and MATLAB markers (a `function` line, a `%` comment in column
 * one). A sampled file with either does not pass.
 *
 * At most MAX_SAMPLE `.m` files are read, and only their first lines are
 * looked at. Most of the files that could be read passing means M.
 */

/** Reads a file's text by repository path; null when unavailable. */
export type MReadFile = (path: string) => Promise<string | null>;

export const MAX_SAMPLE = 40;
/** How many leading lines of a sampled file are looked at. */
export const FIRST_LINES = 20;
/** How many sampled files may be chosen for looking like test routines. */
const TEST_SLOTS = 5;

const M_EXT = /\.m$/i;
/** `NAME ;comment` or `%NAME ;comment`: the routine's first line. */
const FIRST_LINE = /^([%A-Za-z][A-Za-z0-9]{0,30})[ \t]+;/;
/** The second line of a routine starts with whitespace then two semicolons. */
const SECOND_LINE = /^[ \t]+;;/;
const OBJC_MARKER = /^\s*(@interface|@implementation|#import)\b/;
const MATLAB_FUNCTION = /^\s*function\b/;
const MATLAB_COMMENT = /^%/;
/** A call into the M-Unit framework (`EN^%ut`, `CHKEQ^%ut`, ...). */
const M_UNIT_CALL = /\^%ut\b/i;
const PACKAGES_CSV_HEADER = /^Package Name,Directory Name,Prefixes/;
const ROUTINES_LAYOUT = /^Packages\/[^/]+\/Routines\/[^/]+\.m$/i;
const TEST_NAME = /(^ZZUT|UT\d*$|^_ut\d*$)/i;

export interface MEvidence {
  isM: boolean;
  /** Packages.csv with the VistA header, or the Packages/<name>/Routines layout. */
  vista: boolean;
  /** A sampled routine calls the M-Unit framework. */
  mUnit: boolean;
  sampled: number;
  passed: number;
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The routine name a file holds: its stem, with a leading `_` read as `%`. */
export function routineNameForPath(path: string): string {
  const stem = baseName(path).replace(M_EXT, "");
  return stem.startsWith("_") ? `%${stem.slice(1)}` : stem;
}

function firstLines(text: string): string[] {
  return text.slice(0, 8_000).split(/\r?\n/).slice(0, FIRST_LINES);
}

/** Does this file read as an M routine? Only its first lines are looked at. */
export function looksLikeRoutine(path: string, text: string): boolean {
  const lines = firstLines(text);
  const first = FIRST_LINE.exec(lines[0] ?? "");
  if (!first || first[1] !== routineNameForPath(path)) return false;
  if (!SECOND_LINE.test(lines[1] ?? "")) return false;
  // The first line is the routine's name; any other line starting with "%"
  // in column one is a MATLAB comment.
  if (lines.some((l) => OBJC_MARKER.test(l) || MATLAB_FUNCTION.test(l))) return false;
  if (lines.slice(1).some((l) => MATLAB_COMMENT.test(l))) return false;
  return true;
}

/**
 * The `.m` files to read: spread evenly over the sorted list so every
 * package is represented, plus a few that look like test routines, so the
 * M-Unit check has something to see. At most MAX_SAMPLE.
 */
export function sampleMFiles(paths: readonly string[]): string[] {
  const all = paths.filter((p) => M_EXT.test(p)).sort();
  if (all.length <= MAX_SAMPLE) return all;
  const tests = all.filter((p) => TEST_NAME.test(baseName(p).replace(M_EXT, ""))).slice(0, TEST_SLOTS);
  const rest = all.filter((p) => !tests.includes(p));
  const want = MAX_SAMPLE - tests.length;
  const spread: string[] = [];
  for (let i = 0; i < want; i++) spread.push(rest[Math.floor((i * rest.length) / want)]);
  return [...tests, ...spread];
}

export async function detectM(paths: readonly string[], readFile?: MReadFile): Promise<MEvidence> {
  const none: MEvidence = { isM: false, vista: false, mUnit: false, sampled: 0, passed: 0 };
  // Without a reader there is no evidence, only extensions, which never decide.
  if (!readFile) return none;
  const sample = sampleMFiles(paths);
  if (sample.length === 0) return none;

  let sampled = 0;
  let passed = 0;
  let mUnit = false;
  for (const path of sample) {
    const text = await readFile(path).catch(() => null);
    // A file that could not be read (or that the never-read filter refused)
    // is not evidence either way.
    if (text == null) continue;
    sampled++;
    if (looksLikeRoutine(path, text)) {
      passed++;
      if (firstLines(text).some((l) => M_UNIT_CALL.test(l))) mUnit = true;
    }
  }
  const isM = sampled > 0 && passed * 2 > sampled;
  if (!isM) return { ...none, sampled, passed };

  let vista = paths.some((p) => ROUTINES_LAYOUT.test(p));
  if (!vista && paths.includes("Packages.csv")) {
    const csv = await readFile("Packages.csv").catch(() => null);
    vista = csv != null && PACKAGES_CSV_HEADER.test(csv);
  }
  return { isM, vista, mUnit, sampled, passed };
}
