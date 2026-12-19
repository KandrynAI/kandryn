/**
 * What the server decides about an M change after the agent's edits are
 * applied, and before anything is stored (M-3a). Pure, with its lookups
 * injected; `mRunContext.ts` is the database half.
 *
 *  - A compiled routine is never changed or deleted, for anyone.
 *  - A routine marked do not modify is changed or deleted only when its
 *    package is one the project owns; the file then carries
 *    `mRoutine: "do_not_modify_owned"`, which the run page shows as a note.
 *  - Line 2 of an edited routine is set by `enforceLine2`.
 *  - A new routine gets lines 1 and 2 from the settings, must be named inside
 *    an owned prefix (or the ZZ form for a test routine where the project
 *    names test routines that way), and is refused when the index already
 *    has a routine of that name.
 *
 * The flags come from the routine index. A routine the index does not know
 * (an index older than the routine) is read once for its flags, so a missing
 * row is never a reason to allow a change.
 *
 * Strict edit matching is untouched: this runs only on files that already
 * applied, and can only refuse a file or rewrite lines 1 and 2.
 */
import type { SuggestionFile } from "../../../../../shared/types/codeSuggestion.js";
import { computeFileDiff } from "../diffService.js";
import { describeFailure, type FailureCode } from "../failureCopy.js";
import { readRoutine } from "../mIndex/readRoutine.js";
import { inOwnedScope, type OwnedScope } from "../mIndex/finder.js";
import {
  enforceLine2,
  isTestRoutineText,
  packageLine2,
  patchNumberOf,
  routineNameFromPath,
  withNewRoutineHeader,
} from "./routineRules.js";
import type { ReleaseSettings } from "./releaseSettings.js";
import { addsCodeAboveFirstEntry, duplicateLabelsAdded } from "./headerRules.js";

export interface MRoutineInfo {
  name: string;
  path: string;
  package: string | null;
  compiled: boolean;
  doNotModify: boolean;
}

/** What `applyMRules` needs to know about the project and its index. */
export interface MApplyContext {
  release: ReleaseSettings | null;
  owned: OwnedScope | null;
  /** Index rows by routine name, for the names asked. */
  lookup: (names: string[]) => Promise<Map<string, MRoutineInfo>>;
  /** The routine name prefixes of the named packages, from the index's package list. */
  packagePrefixes: (packages: string[]) => Promise<Map<string, string[]>>;
  /** The path of one routine of a package, from the index, to read its line 2. */
  routineOfPackage: (packageName: string) => Promise<string | null>;
  now: () => Date;
  /**
   * The plan's paths (M-3c). When given, an edit or a delete of a routine not
   * in it is refused. Set by the orchestrator from the plan it was handed.
   */
  planned?: ReadonlySet<string> | null;
}

type Reader = (path: string) => Promise<{ content: string; sha: string } | null>;

type RefusalCode = Extract<
  FailureCode,
  | "m_routine_compiled"
  | "m_routine_do_not_modify"
  | "m_build_piece_changed"
  | "m_line2_moved"
  | "m_new_routine_exists"
  | "m_new_routine_not_owned"
  | "m_new_routine_name"
  | "m_new_routine_settings"
  | "m_code_above_first_entry"
  | "m_label_duplicate"
  | "m_routine_not_in_plan"
>;

export function refuse(f: SuggestionFile, code: RefusalCode): SuggestionFile {
  return {
    ...f,
    content: "",
    diff: null,
    resolved: false,
    applyStatus: "failed",
    applyError: describeFailure(code).sentence,
    applyReason: "other",
    applyDetail: { ...(f.applyDetail ?? {}), mRoutine: code },
    linesAdded: 0,
    linesRemoved: 0,
  };
}

function withDetail(f: SuggestionFile, extra: NonNullable<SuggestionFile["applyDetail"]>): SuggestionFile {
  return { ...f, applyDetail: { ...(f.applyDetail ?? {}), ...extra } };
}

const hasOwned = (o: OwnedScope | null): o is OwnedScope => Boolean(o && (o.packages.length > 0 || o.prefixes.length > 0));

/** Calls out of the routine, `LABEL^ROUTINE` (or `^ROUTINE`), to another routine. */
function outCalls(text: string, path: string, self: string): Set<string> {
  const read = readRoutine(text, path.split("/").pop() ?? path);
  const out = new Set<string>();
  if (read.status !== "m_routine") return out;
  for (const e of read.callEdges) {
    if (e.local || e.toRoutine === self) continue;
    out.add(`${e.toLabel ?? ""}^${e.toRoutine}`);
  }
  return out;
}

/**
 * Calls the change adds into routines of another package, with that package.
 * A routine the index does not know counts as another package: most such
 * calls are to a package's documented entry points, which a person checks.
 */
async function otherPackageCalls(
  before: string,
  after: string,
  path: string,
  self: string,
  ownPackage: string | null,
  ctx: MApplyContext,
): Promise<{ call: string; package: string | null }[]> {
  const was = outCalls(before, path, self);
  const added = [...outCalls(after, path, self)].filter((c) => !was.has(c));
  if (added.length === 0) return [];
  const targets = await ctx.lookup([...new Set(added.map((c) => c.split("^")[1]))]);
  const out: { call: string; package: string | null }[] = [];
  for (const call of added.sort()) {
    const pkg = targets.get(call.split("^")[1])?.package ?? null;
    if (pkg !== null && ownPackage !== null && pkg === ownPackage) continue;
    out.push({ call, package: pkg });
  }
  return out.slice(0, 20);
}

/** The flags of a routine: the index row, else read from its own text. */
async function flagsOf(
  name: string,
  path: string,
  info: MRoutineInfo | undefined,
  reader: Reader,
): Promise<{ compiled: boolean; doNotModify: boolean; package: string | null }> {
  if (info) return { compiled: info.compiled, doNotModify: info.doNotModify, package: info.package };
  const src = await reader(path).catch(() => null);
  if (!src) return { compiled: false, doNotModify: false, package: null };
  const read = readRoutine(src.content, path.split("/").pop() ?? path);
  if (read.status !== "m_routine") return { compiled: false, doNotModify: false, package: null };
  return { compiled: read.m.compiled, doNotModify: read.m.doNotModify, package: null };
}

/**
 * Apply the M rules to an agent's resolved change set. Returns the files
 * (refused ones failed, with a failureCopy sentence and `mRoutine` code) and
 * whether every file still applies.
 */
export async function applyMRules(
  files: SuggestionFile[],
  reader: Reader | undefined,
  ctx: MApplyContext,
): Promise<{ files: SuggestionFile[]; valid: boolean }> {
  const routineFiles = files.filter((f) => f.applyStatus === "applied" && /\.m$/i.test(f.filePath));
  const names = routineFiles.map((f) => routineNameFromPath(f.filePath)).filter((n): n is string => n !== null);
  const index = names.length ? await ctx.lookup([...new Set(names)]) : new Map<string, MRoutineInfo>();
  const read: Reader = reader ?? (async () => null);
  const patchNumber = patchNumberOf(ctx.release?.patchId ?? null);

  const out: SuggestionFile[] = [];
  for (const f of files) {
    if (f.applyStatus !== "applied" || !/\.m$/i.test(f.filePath)) {
      out.push(f);
      continue;
    }
    const name = routineNameFromPath(f.filePath);
    if (f.op === "create") {
      out.push(await newRoutine(f, name, index, ctx, read, patchNumber));
      continue;
    }
    if (name === null) {
      out.push(f);
      continue;
    }
    // edit or delete of an existing routine
    // M-3c: only the routines the plan names may be edited or deleted.
    if (ctx.planned && !ctx.planned.has(f.filePath)) {
      out.push(refuse(f, "m_routine_not_in_plan"));
      continue;
    }
    const flags = await flagsOf(name, f.filePath, index.get(name), read);
    if (flags.compiled) {
      out.push(refuse(f, "m_routine_compiled"));
      continue;
    }
    let file = f;
    if (flags.doNotModify) {
      const owned = hasOwned(ctx.owned) && inOwnedScope({ name, package: flags.package }, ctx.owned);
      if (!owned) {
        out.push(refuse(f, "m_routine_do_not_modify"));
        continue;
      }
      file = withDetail(file, { mRoutine: "do_not_modify_owned" });
    }
    file = withDetail(file, { mPackage: flags.package });
    if (file.op === "edit") {
      const src = await read(file.filePath).catch(() => null);
      if (!src) {
        out.push(file);
        continue;
      }
      // M-3c: decided from the reader's view of each line, before line 2 is touched.
      if (addsCodeAboveFirstEntry(src.content, file.content)) {
        out.push(refuse(file, "m_code_above_first_entry"));
        continue;
      }
      if (duplicateLabelsAdded(src.content, file.content).length > 0) {
        out.push(refuse(file, "m_label_duplicate"));
        continue;
      }
      const line2 = enforceLine2(src.content, file.content, patchNumber);
      if (!line2.ok) {
        out.push(refuse(file, line2.code));
        continue;
      }
      if (line2.content !== file.content) {
        const d = computeFileDiff(src.content, line2.content);
        file = { ...file, content: line2.content, diff: d.hunks, linesAdded: d.linesAdded, linesRemoved: d.linesRemoved };
      }
      const calls = await otherPackageCalls(src.content, file.content, file.filePath, name, flags.package, ctx);
      file = withDetail(file, { mLine2: line2.line2, ...(calls.length ? { mOtherPackageCalls: calls } : {}) });
    }
    out.push(file);
  }
  return { files: out, valid: out.every((f) => f.applyStatus === "applied") };
}

/** The package a new routine belongs to: the owned package whose prefix its name starts with (longest prefix wins). */
function packageFor(name: string, prefixes: Map<string, string[]>): string | null {
  let best: { pkg: string; len: number } | null = null;
  for (const [pkg, list] of prefixes) {
    for (const p of list) {
      if (p && name.startsWith(p) && (!best || p.length > best.len)) best = { pkg, len: p.length };
    }
  }
  return best?.pkg ?? null;
}

async function newRoutine(
  f: SuggestionFile,
  name: string | null,
  index: Map<string, MRoutineInfo>,
  ctx: MApplyContext,
  read: Reader,
  patchNumber: string | null,
): Promise<SuggestionFile> {
  if (name === null) return refuse(f, "m_new_routine_name");
  if (index.has(name)) return refuse(f, "m_new_routine_exists");
  const owned = ctx.owned;
  if (!hasOwned(owned)) return refuse(f, "m_new_routine_not_owned");
  const prefixes = await ctx.packagePrefixes(owned.packages);
  const ownedPrefixes = [...owned.prefixes, ...[...prefixes.values()].flat()].filter(Boolean);
  const test = isTestRoutineText(f.content);
  const zzTest = test && ctx.release?.testNaming === "zz" && name.startsWith("ZZ");
  if (!zzTest && !ownedPrefixes.some((p) => name.startsWith(p))) return refuse(f, "m_new_routine_not_owned");

  const release = ctx.release;
  if (!release?.packageVersion || !release.siteProgrammer) return refuse(f, "m_new_routine_settings");
  // The package's version date and its name as line 2 writes it come from a
  // routine of that package at the same version.
  const pkg = zzTest ? (owned.packages[0] ?? packageFor(owned.prefixes[0] ?? "", prefixes)) : packageFor(name, prefixes);
  const siblingPath = pkg ? await ctx.routineOfPackage(pkg) : null;
  const sibling = siblingPath ? await read(siblingPath).catch(() => null) : null;
  const l2 = sibling ? packageLine2(sibling.content) : null;
  if (!l2 || l2.version !== release.packageVersion) return refuse(f, "m_new_routine_settings");

  const content = withNewRoutineHeader(f.content, {
    name,
    siteProgrammer: release.siteProgrammer,
    date: ctx.now(),
    lineStart: l2.lineStart,
    version: l2.version,
    packageName: l2.packageName,
    versionDate: l2.date,
    patchNumber,
  });
  const d = computeFileDiff("", content);
  const calls = await otherPackageCalls("", content, f.filePath, name, pkg, ctx);
  return withDetail(
    { ...f, content, diff: d.hunks, linesAdded: d.linesAdded, linesRemoved: d.linesRemoved },
    { mLine2: "written", mPackage: pkg, ...(calls.length ? { mOtherPackageCalls: calls } : {}) },
  );
}
