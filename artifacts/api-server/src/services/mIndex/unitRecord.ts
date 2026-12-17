/**
 * One routine as the code index stores it (M-2a). Pure.
 *
 * Takes what the reader found and keeps names, line numbers and counts, plus
 * ONE line of the file: the description on line 1 (`NAME ;description`),
 * 200 characters at most. Nothing else from the routine's text is kept; the
 * text itself is only read here and dropped.
 *
 * Calls are the OUTGOING ones (to another routine), one per target, calling
 * label and kind, at the first line it happens. A call that stays inside the
 * routine (`DO TAG`) is not kept: nothing outside the routine can reach it.
 * Data references keep globals by name with the kinds of access seen and how
 * often; FileMan files go to `fileNumbers`.
 */
import type { PackageSource, StoredCall, StoredDataRef, StoredEntryPoint } from "@workspace/db";
import type { MRoutine } from "./types.js";

export const DESCRIPTION_MAX = 200;

export interface UnitRecord {
  key: string;
  path: string;
  name: string;
  package: string | null;
  packageSource: PackageSource | null;
  description: string | null;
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
  /** What text search runs over: name, description and entry point labels. */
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
  const searchText = [name, description ?? "", ...routine.entryPoints.map((e) => e.label)].join(" ");

  return {
    key: routine.unit.key,
    path,
    name,
    package: pkg.name,
    packageSource: pkg.source,
    description,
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
