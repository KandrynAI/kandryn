/**
 * What the M routine reader returns. The top level is not specific to M:
 * a unit (the routine), its entry points, the call edges out of it and the
 * data it references, each carrying a key built from names only, so later
 * work can link new code to them. What only M has sits under `m`.
 *
 * Keys:
 *   unit         m:routine:<ROUTINE>
 *   entry point  m:entry:<LABEL>^<ROUTINE>
 *   call edge    m:call:<FROM LABEL>^<ROUTINE>><TO LABEL>^<TO ROUTINE>
 *   global       m:global:<NAME>
 *   FileMan file m:file:<NUMBER>
 * A call to `^RTN` enters the routine's first line, whose label is by
 * convention the routine name, so its target key is m:entry:RTN^RTN.
 * A call edge key names the pair, not the occurrence: two calls from one
 * label to the same target share a key and differ by line.
 */

export type NotMReason =
  /** No text, or only blank lines. */
  | "empty"
  /** NUL bytes, or too many control or replacement characters for text. */
  | "binary"
  /** Line 1 is not `NAME<line start>;...`. */
  | "no_routine_header"
  /** Too many lines that are neither `<line start>...` nor `LABEL...`. */
  | "not_m_line_form"
  /** The reader hit something it did not expect. It never throws instead. */
  | "reader_error";

export interface NotMRoutine {
  status: "not_m_routine";
  reason: NotMReason;
}

export type CallKind = "do" | "goto" | "job" | "extrinsic";

export type DataAccess = "set" | "kill" | "read" | "lock";

export type UnresolvedReason = "indirection" | "xecute";

export const UNRESOLVED_NOTE = "cannot be resolved by reading";

export interface Unit {
  key: string;
  kind: "routine";
  /** From the label on line 1. */
  name: string;
}

export interface EntryPoint {
  key: string;
  label: string;
  line: number;
  /** The formal list as written, split on commas; null when the label has none. */
  params: string[] | null;
}

export interface CallEdge {
  key: string;
  kind: CallKind;
  fromKey: string;
  /** The label the calling line sits under. */
  fromLabel: string;
  line: number;
  toKey: string;
  /** Null for `^RTN`, which enters the first line. */
  toLabel: string | null;
  toRoutine: string;
  /** True when the call names no routine (`DO TAG`), so it stays in this one. */
  local: boolean;
  /** True for `TAG+n^RTN`; the key names TAG, the line it lands on is unknown. */
  offset: boolean;
}

export interface DataRef {
  key: string;
  kind: "global" | "fileman_file";
  /** A global's name without its caret or subscripts, or a FileMan file number. */
  name: string;
  line: number;
  fromLabel: string;
  /** Null when reading the line does not make it clear. */
  access: DataAccess | null;
  /** `^[...]NAME` or `^|...|NAME`. Globals only. */
  extended: boolean;
}

export interface Unresolved {
  line: number;
  fromLabel: string;
  reason: UnresolvedReason;
  note: typeof UNRESOLVED_NOTE;
}

export interface LineInfo {
  line: number;
  /** Count of leading dots in the line body (dot-block level). */
  depth: number;
  hasLabel: boolean;
}

export interface RoutineHeader {
  /** Each piece of line 2 (`;;version;package;patches;date;build`), exactly as written. */
  version: string | null;
  packageName: string | null;
  patches: string | null;
  date: string | null;
  build: string | null;
}

export interface FileManCall {
  line: number;
  fromLabel: string;
  label: string | null;
  routine: string;
  /** A literal file number as written (`200`, `52.41`), or null when none was given literally. */
  fileNumber: string | null;
}

/**
 * Comment text the routine carries about itself (M-2c). Comments only: the
 * text after a `;` where a command was expected, never a command, and never a
 * comment that reads as code (commented-out code, a call with arguments, a
 * subscripted global). `;;` lines are data, not comments, and are left out.
 */
export interface RoutineComments {
  /** Comment-only lines after line 1, before the first line with a label or a command. */
  header: string[];
  /** The comment on each line carrying a label, line 1 excepted (that is the description). */
  byLabel: { label: string; line: number; text: string }[];
}

export interface MRoutine {
  status: "m_routine";
  language: "m";
  unit: Unit;
  file: {
    /** The file name as given, without folders. */
    name: string;
    /** The routine name the file name stands for (`_XYZ.m` is `%XYZ`). */
    routineName: string;
    matches: boolean;
  };
  entryPoints: EntryPoint[];
  callEdges: CallEdge[];
  dataRefs: DataRef[];
  unresolved: Unresolved[];
  lines: LineInfo[];
  comments: RoutineComments;
  m: {
    header: RoutineHeader | null;
    /** The first lines say the routine should not be modified. */
    doNotModify: boolean;
    /** The first lines say the routine is generated or compiled output. */
    compiled: boolean;
    /** The routine calls the M-Unit framework. */
    testRoutine: boolean;
    fileManCalls: FileManCall[];
    /** Lines holding a naked reference `^(...)`, whose global cannot be named by reading one line. */
    nakedReferenceLines: number[];
    /** Lines where reading stopped early: a command was expected and something else was found. The rest of the line is not read. */
    stoppedLines: number[];
  };
}

export type ReadResult = MRoutine | NotMRoutine;
