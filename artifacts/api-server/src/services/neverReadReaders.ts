/**
 * Named readers (M-0): the ONLY way code may open a never-read path.
 *
 * Some future features need a narrow, safe slice of a never-read file (the
 * first planned: the data dictionary lines of one global export). A named
 * reader is how that slice is taken without the rest of the file ever leaving
 * the reader:
 *
 *   - it has a name, the paths it may open, and a line-level keep rule;
 *   - every line it does not keep is dropped inside `readWithNamedReader`,
 *     before anything is returned, so the caller only ever sees kept lines;
 *   - it is OFF unless turned on for the project (`isEnabled`), and every use
 *     writes one audit entry with the reader's name and the file count, never
 *     content;
 *   - it reaches the raw file through `GitService.openNeverReadFile`, which
 *     demands a grant only this module can mint. `neverReadReaders.guard.test.ts`
 *     fails the build if anything else calls it.
 *
 * The registry SHIPS EMPTY. There is also no stored per-project switch yet:
 * `readerEnabledForProject` answers false for every project until the first
 * reader lands with its admin switch (see CLAUDE.md, "Never-read filter").
 */
import { neverReadPath } from "../../../../shared/types/neverRead.js";

const GRANT = Symbol("neverReadReaderGrant");

/** Proof that the caller is this module. Opaque elsewhere. */
export interface ReaderGrant {
  readonly [GRANT]: true;
  readonly reader: string;
}

/** True only for a grant this module minted. */
export function isReaderGrant(grant: unknown): grant is ReaderGrant {
  return typeof grant === "object" && grant !== null && (grant as Record<symbol, unknown>)[GRANT] === true;
}

export interface NamedReader {
  /** Stable name, recorded in the audit entry. */
  readonly name: string;
  /** May this reader open this path? Checked before any read. */
  mayOpen(path: string): boolean;
  /** Keep this line? Everything not kept is dropped inside the reader. */
  keep(line: string, index: number): boolean;
}

/** The registry. Ships empty: no reader is added by M-0. */
export const NAMED_READERS: readonly NamedReader[] = Object.freeze([]);

/** Where a reader's raw bytes come from: `GitService.openNeverReadFile` in production. */
export interface NeverReadSource {
  openNeverReadFile(grant: ReaderGrant, path: string): Promise<string | null>;
}

export interface ReaderAuditEntry {
  action: "never_read.reader_used";
  projectId: number;
  metadata: { reader: string; fileCount: number };
}

export interface ReadWithNamedReaderInput {
  readerName: string;
  projectId: number;
  paths: readonly string[];
  source: NeverReadSource;
  /** Whether a workspace admin turned this reader on for this project. */
  isEnabled: (projectId: number, readerName: string) => Promise<boolean>;
  /** Writes the audit entry (fire-and-forget in production). */
  audit: (entry: ReaderAuditEntry) => void;
  /** Tests pass their own registry; production uses NAMED_READERS. */
  registry?: readonly NamedReader[];
}

export type ReaderResult =
  | { ok: true; files: Array<{ path: string; lines: string[] }> }
  | { ok: false; code: "reader_unknown" | "reader_off" | "reader_path_refused" };

/**
 * Run a registered reader over some never-read paths and return only the
 * lines its keep rule keeps. Refuses (and reads nothing) when the reader is
 * not registered, not on for the project, or not allowed every path.
 */
export async function readWithNamedReader(input: ReadWithNamedReaderInput): Promise<ReaderResult> {
  const registry = input.registry ?? NAMED_READERS;
  const reader = registry.find((r) => r.name === input.readerName);
  if (!reader) return { ok: false, code: "reader_unknown" };
  if (!(await input.isEnabled(input.projectId, reader.name))) return { ok: false, code: "reader_off" };
  // A reader exists for never-read files only; a readable path goes through
  // the ordinary reads, and a path the reader did not declare is refused.
  if (input.paths.some((p) => neverReadPath(p) === null || !reader.mayOpen(p))) {
    return { ok: false, code: "reader_path_refused" };
  }

  const grant: ReaderGrant = Object.freeze({ [GRANT]: true as const, reader: reader.name });
  const files: Array<{ path: string; lines: string[] }> = [];
  for (const path of input.paths) {
    const raw = await input.source.openNeverReadFile(grant, path);
    const lines: string[] = [];
    if (raw) {
      raw.split("\n").forEach((line, i) => {
        const clean = line.replace(/\r$/, "");
        if (reader.keep(clean, i)) lines.push(clean);
      });
    }
    files.push({ path, lines });
  }
  input.audit({
    action: "never_read.reader_used",
    projectId: input.projectId,
    metadata: { reader: reader.name, fileCount: files.length },
  });
  return { ok: true, files };
}

/**
 * Production switch: off for every project. There is no stored switch until
 * the first reader lands; a reader that cannot be turned on is a reader that
 * cannot leak.
 */
export async function readerEnabledForProject(_projectId: number, _readerName: string): Promise<boolean> {
  return false;
}
