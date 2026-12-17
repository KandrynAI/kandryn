/**
 * The never-read filter (M-0): THE one list of repository files Kandryn must
 * never read, send to a model, store or log.
 *
 * Some files in a customer repository can hold patient records or other real
 * data: M global exports, KIDS transport files, database and journal files,
 * health message dumps. This module answers two questions and nothing else:
 *
 *   - by path:    is this path never read?            `neverReadPath`
 *   - by content: given a file's first lines, is it?  `neverReadContent`
 *
 * It is pure: it runs no code, calls no network, reads no environment and has
 * no exceptions inside it. Every place that reads, lists or selects repository
 * files asks it (see CLAUDE.md, "Never-read filter"); a guard test fails the
 * build when the list appears anywhere else. The one sanctioned mirror is
 * graphify-service/never_read.py (a separate Python deployable), held equal to
 * this file by `neverRead.parity.test.ts`.
 *
 * A file caught here is reported by PATH and KIND only. Nothing about its
 * content leaves the place that recognized it.
 */

export type NeverReadKind = "global_export" | "transport" | "database" | "health_message" | "environment";

export interface NeverReadKindInfo {
  /** Plural noun for the repository page: "global exports". */
  label: string;
  /** Why, in one short sentence, for the same line. */
  reason: string;
}

export const NEVER_READ_KINDS: Record<NeverReadKind, NeverReadKindInfo> = {
  global_export: { label: "global exports", reason: "M global exports can hold patient records." },
  transport: { label: "transport files", reason: "KIDS transport files can carry global data." },
  database: { label: "database and backup files", reason: "Database, journal and backup files hold real data." },
  health_message: { label: "health message dumps", reason: "HL7 messages carry patient details." },
  environment: { label: "environment files", reason: "Environment files hold secrets." },
};

/** Display order of the kinds. */
export const NEVER_READ_KIND_ORDER: NeverReadKind[] = [
  "global_export",
  "transport",
  "database",
  "health_message",
  "environment",
];

/**
 * Extensions never read, lowercase, with the dot. `.go` is deliberately NOT
 * here: `.go` is Go source unless its first lines are a global export header,
 * so it is decided by content only.
 */
export const NEVER_READ_EXTENSIONS: Readonly<Record<string, NeverReadKind>> = {
  ".zwr": "global_export",
  ".gsa": "global_export",
  ".gbl": "global_export",
  ".glo": "global_export",
  ".kid": "transport",
  ".dat": "database",
  ".gld": "database",
  ".mjl": "database",
  ".sqlite": "database",
  ".sqlite3": "database",
  ".db": "database",
  ".mdb": "database",
  ".accdb": "database",
  ".bak": "database",
  ".dump": "database",
  ".hl7": "health_message",
};

/** Whole file names never read, lowercase (all are also caught by `.dat`). */
export const NEVER_READ_NAMES: Readonly<Record<string, NeverReadKind>> = {
  "iris.dat": "database",
  "cache.dat": "database",
  "mumps.dat": "database",
};

/** Any file name starting with this (case-insensitive) is an environment file. */
export const NEVER_READ_NAME_PREFIX_ENV = ".env";

/**
 * Committed environment TEMPLATES: exact file names (case-insensitive, in any
 * folder) that are readable and changeable even though they start with `.env`.
 * They hold placeholder names, not values, and a change often has to add one.
 * Every other `.env` and `.env.*` stays never read. This is the one list of them.
 */
export const NEVER_READ_ENV_TEMPLATES: readonly string[] = Object.freeze([
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.dist",
  ".env.defaults",
]);

/** Is this path's file name one of the readable environment templates? */
export function isEnvTemplate(path: string): boolean {
  if (typeof path !== "string") return false;
  const segs = segments(path);
  if (segs.length === 0) return false;
  return NEVER_READ_ENV_TEMPLATES.includes(segs[segs.length - 1].toLowerCase());
}

/** How many leading lines the content rules look at. */
export const NEVER_READ_HEAD_LINES = 8;

function segments(path: string): string[] {
  return path.replace(/\\/g, "/").split("/").filter((s) => s.length > 0);
}

/**
 * Is this repository path never read? Returns its kind, or null when the path
 * may be read (its content may still be caught by `neverReadContent`).
 * Case-insensitive throughout. Never throws, whatever it is given.
 */
export function neverReadPath(path: string): NeverReadKind | null {
  if (typeof path !== "string" || path.length === 0) return null;
  const segs = segments(path);
  if (segs.length === 0) return null;
  const name = segs[segs.length - 1].toLowerCase();

  if (name.startsWith(NEVER_READ_NAME_PREFIX_ENV) && !NEVER_READ_ENV_TEMPLATES.includes(name)) return "environment";
  const named = NEVER_READ_NAMES[name];
  if (named) return named;
  const dot = name.lastIndexOf(".");
  if (dot > 0 || (dot === 0 && name.length > 1)) {
    const kind = NEVER_READ_EXTENSIONS[name.slice(dot)];
    if (kind) return kind;
  }

  // Anything under a Globals folder inside a Packages folder (the VistA
  // layout: Packages/<package>/Globals/<file>), whatever its extension.
  const lower = segs.slice(0, -1).map((s) => s.toLowerCase());
  const pkg = lower.indexOf("packages");
  if (pkg >= 0 && lower.indexOf("globals", pkg + 1) > pkg) return "global_export";

  return null;
}

/** The first `n` lines of a text, without reading past what it needs. */
export function headLines(text: string, n: number = NEVER_READ_HEAD_LINES): string[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const out: string[] = [];
  let start = 0;
  while (out.length < n && start <= text.length) {
    const nl = text.indexOf("\n", start);
    const end = nl < 0 ? text.length : nl;
    out.push(text.slice(start, end).replace(/\r$/, ""));
    if (nl < 0) break;
    start = nl + 1;
  }
  return out;
}

/**
 * An HL7 v2 message starts with a header segment: MSH (or a batch FHS/BHS),
 * then the field separator, then the encoding characters, then the field
 * separator again (`MSH|^~\&|`). The separators are any non-alphanumeric,
 * non-space characters, so a site using other delimiters is caught too.
 * An optional byte-order mark or MLLP start block (0x0B) may precede it.
 */
const HL7_HEADER = /^(?:\uFEFF|\x0B)?(?:MSH|FHS|BHS)([^A-Za-z0-9\s])[^A-Za-z0-9\s]{3,5}\1/;

/**
 * The date/time stamp that is line 2 of a GT.M/YottaDB `MUPIP EXTRACT` or
 * `^%GO` output, and of every OSEHRA VistA-M `.zwr` file:
 * `09-NOV-2018 16:15:26 ZWR` (ZWR format) or without the trailing ZWR (GO).
 */
const EXPORT_DATE_LINE = /^\s*\d{1,2}-[A-Za-z]{3}-\d{2,4}\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s+ZWR)?\s*$/;

/** The same stamp ending in ZWR: on its own it is decisive. */
const ZWR_STAMP = /^\s*\d{1,2}-[A-Za-z]{3}-\d{2,4}\s+\d{1,2}:\d{2}(?::\d{2})?\s+ZWR\s*$/i;

/**
 * A global reference at the start of a line: `^NAME` or `^%NAME`, then a
 * subscript list or `=`. ZWR lines are `^X(1,0)="value"`; GO lines alternate
 * `^X(1,0)` and the value.
 */
const GLOBAL_REF_LINE = /^\^%?[A-Za-z][A-Za-z0-9]*(?:\(|=|$)/;

/** The content patterns, exported for the parity test with the indexing service's mirror. */
export const NEVER_READ_PATTERNS = {
  hl7Header: HL7_HEADER,
  exportDateLine: EXPORT_DATE_LINE,
  zwrStamp: ZWR_STAMP,
  globalRefLine: GLOBAL_REF_LINE,
} as const;

/**
 * Given the first lines of a file, is it never read? Whatever its extension.
 *
 * - a health message header on the first non-empty line;
 * - a global export: a ZWR date stamp within the first three lines, or a
 *   global reference line among the first lines before any Go `package`
 *   clause (a Go file must start with comments and `package`, so a line
 *   starting `^NAME(` before it is never Go source).
 *
 * Accepts the whole text or just its head; only the head is examined.
 */
export function neverReadContent(text: string): NeverReadKind | null {
  const lines = headLines(text);
  if (lines.length === 0) return null;

  const firstNonEmpty = lines.find((l) => l.trim().length > 0);
  if (firstNonEmpty !== undefined && HL7_HEADER.test(firstNonEmpty)) return "health_message";

  for (let i = 0; i < Math.min(3, lines.length); i++) {
    if (ZWR_STAMP.test(lines[i])) return "global_export";
  }

  let sawDateStamp = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/^\uFEFF/, "");
    if (/^\s*package\s+[A-Za-z_]/.test(line)) return null;
    if (i < 3 && EXPORT_DATE_LINE.test(line)) sawDateStamp = true;
    if (GLOBAL_REF_LINE.test(line)) {
      // A bare `^X` with nothing after it is only an export with the stamp.
      if (/[(=]/.test(line) || sawDateStamp) return "global_export";
    }
  }
  return null;
}
