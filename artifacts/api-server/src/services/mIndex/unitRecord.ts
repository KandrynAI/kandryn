/**
 * One routine as the code index stores it (M-2a). Pure.
 *
 * Takes what the reader found and keeps names, line numbers and counts, the
 * description on line 1 (`NAME ;description`, 200 characters at most), and
 * (M-2c) COMMENT TEXT ONLY: the header comment block and the comment on each
 * label's line, as the reader returned them, together at most
 * `COMMENT_TEXT_MAX` characters in their stored form. Never a line of code;
 * the text itself is only read here and dropped.
 *
 * Calls are the OUTGOING ones (to another routine), one per target, calling
 * label and kind, at the first line it happens. A call that stays inside the
 * routine (`DO TAG`) is not kept: nothing outside the routine can reach it.
 * Data references keep globals by name with the kinds of access seen and how
 * often; FileMan files go to `fileNumbers`.
 */
import type { PackageSource, StoredCall, StoredDataRef, StoredEntryPoint, StoredLabelComment } from "@workspace/db";
import type { MRoutine } from "./types.js";

export const DESCRIPTION_MAX = 200;
/**
 * Comment text kept per routine, counted as Postgres stores it: the header
 * comment's characters plus the label comments' jsonb text form. The same
 * sum is a CHECK on code_units (0073).
 */
export const COMMENT_TEXT_MAX = 1500;
/** The header comment's share before label comments are taken. */
const HEADER_FIRST_SHARE = 600;

/** [label, comment] */
export type { StoredLabelComment };

/** The length of `pairs` as Postgres prints a jsonb array of [string, string]: `[["A", "x"], ["B", "y"]]`. */
export function storedLabelCommentsLength(pairs: StoredLabelComment[]): number {
  if (pairs.length === 0) return 2;
  let n = 2 + (pairs.length - 1) * 2; // [ ] and ", " between pairs
  for (const [l, t] of pairs) n += 6 + JSON.stringify(l).length - 2 + JSON.stringify(t).length - 2 + 2; // ["l", "t"]
  return n;
}

/**
 * Header comment and label comments within the cap: the header's first lines
 * up to its share, then label comments in file order while they fit, then
 * the rest of the header while it fits. A comment that does not fit whole is
 * left out, never cut into a fragment.
 */
export function capComments(header: string[], byLabel: { label: string; text: string }[]): {
  headerComment: string | null;
  labelComments: StoredLabelComment[];
} {
  const head: string[] = [];
  let headLen = 0;
  const lenWith = (line: string) => headLen + (head.length > 0 ? 1 : 0) + line.length;
  let h = 0;
  for (; h < header.length && lenWith(header[h]) <= HEADER_FIRST_SHARE; h++) {
    headLen = lenWith(header[h]);
    head.push(header[h]);
  }
  const pairs: StoredLabelComment[] = [];
  for (const c of byLabel) {
    const next: StoredLabelComment[] = [...pairs, [c.label, c.text]];
    if (headLen + storedLabelCommentsLength(next) <= COMMENT_TEXT_MAX) pairs.push([c.label, c.text]);
  }
  const used = storedLabelCommentsLength(pairs);
  for (; h < header.length; h++) {
    if (lenWith(header[h]) + used > COMMENT_TEXT_MAX) break;
    headLen = lenWith(header[h]);
    head.push(header[h]);
  }
  return { headerComment: head.length > 0 ? head.join("\n") : null, labelComments: pairs };
}

export interface UnitRecord {
  key: string;
  path: string;
  name: string;
  package: string | null;
  packageSource: PackageSource | null;
  description: string | null;
  /** Header comment lines, joined by newlines (M-2c). */
  headerComment: string | null;
  /** The comment on each label's line (M-2c). */
  labelComments: StoredLabelComment[];
  entryPoints: StoredEntryPoint[];
  calls: StoredCall[];
  calleeKeys: string[];
  dataRefs: StoredDataRef[];
  fileNumbers: string[];
  doNotModify: boolean;
  compiled: boolean;
  testUnit: boolean;
  unresolvedLines: number;
  lineCount: number;
  /** What text search runs over: name, description, entry point labels and the kept comments. */
  searchText: string;
}

/** The comment on line 1 after its first `;`, control characters removed, cut to 200. */
export function descriptionFromText(text: string): string | null {
  const first = text.split(/\r\n|\n|\r/, 1)[0] ?? "";
  const semi = first.indexOf(";");
  if (semi === -1) return null;
  const cleaned = first
    .slice(semi + 1)
    .replace(/[\u0000-\u001f\u007f\ufffd]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.length > DESCRIPTION_MAX ? cleaned.slice(0, DESCRIPTION_MAX) : cleaned;
}

const KIND_LETTER: Record<string, StoredCall[2]> = { do: "d", goto: "g", job: "j", extrinsic: "x" };
const ACCESS_LETTER: Record<string, string> = { set: "s", kill: "k", read: "r", lock: "l" };

export function unitRecord(
  routine: MRoutine,
  text: string,
  path: string,
  pkg: { name: string | null; source: PackageSource | null },
): UnitRecord {
  const name = routine.unit.name;
  const entryPoints: StoredEntryPoint[] = routine.entryPoints.map((e) => [e.label, e.line, e.params]);

  const calls: StoredCall[] = [];
  const seenCall = new Set<string>();
  const calleeKeys = new Set<string>();
  for (const c of routine.callEdges) {
    if (c.local || c.toRoutine === name) continue;
    const kind = KIND_LETTER[c.kind];
    const id = `${c.toKey}|${c.fromLabel}|${kind}`;
    calleeKeys.add(c.toKey);
    calleeKeys.add(`m:routine:${c.toRoutine}`);
    if (seenCall.has(id)) continue;
    seenCall.add(id);
    calls.push([c.toKey, c.fromLabel, kind, c.line]);
  }

  const globals = new Map<string, { access: Set<string>; count: number }>();
  const fileNumbers = new Set<string>();
  for (const d of routine.dataRefs) {
    if (d.kind === "fileman_file") {
      fileNumbers.add(d.name);
      continue;
    }
    const g = globals.get(d.name) ?? { access: new Set<string>(), count: 0 };
    g.access.add(d.access ? ACCESS_LETTER[d.access] : "u");
    g.count++;
    globals.set(d.name, g);
  }
  for (const f of routine.m.fileManCalls) if (f.fileNumber) fileNumbers.add(f.fileNumber);
  const dataRefs: StoredDataRef[] = [...globals.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([n, g]) => [n, [...g.access].sort().join(""), g.count]);

  const description = descriptionFromText(text);
  const unresolvedLines = new Set(routine.unresolved.map((u) => u.line)).size;
  const { headerComment, labelComments } = capComments(routine.comments.header, routine.comments.byLabel);
  const searchText = [
    name,
    description ?? "",
    ...routine.entryPoints.map((e) => e.label),
    headerComment ?? "",
    ...labelComments.map((c) => c[1]),
  ].join(" ");

  return {
    key: routine.unit.key,
    path,
    name,
    package: pkg.name,
    packageSource: pkg.source,
    description,
    headerComment,
    labelComments,
    entryPoints,
    calls,
    calleeKeys: [...calleeKeys].sort(),
    dataRefs,
    fileNumbers: [...fileNumbers].sort(),
    doNotModify: routine.m.doNotModify,
    compiled: routine.m.compiled,
    testUnit: routine.m.testRoutine,
    unresolvedLines,
    lineCount: routine.lines.length,
    searchText,
  };
}
