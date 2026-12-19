/**
 * Which packages an M run touches (M-3d). Pure: the database half
 * (`runPackages.ts`) reads the routine index and hands the rows here.
 *
 * - Touched: the packages of the routines in the plan, then of the routines
 *   each candidate actually changed (applied files only).
 * - Calls into: packages the changed routines call (the index's call edges)
 *   and do not change.
 * - Considered: on a run with no code change proposed, the packages of the
 *   plan's routines, or with no planned routine, of the routines the planner
 *   was offered.
 * - Strays: per candidate, packages it changed that the plan did not name.
 *
 * A routine's package is the one the index's package list gave it. A routine
 * the list did not place (or a repository with no list) shows as
 * "No package (by folder)" with its folder. No model, no guess.
 */
import type { PackageSource } from "@workspace/db";
import { mPackageLines, packagesLine, type MPackageList, type MPackageRef, type MRunPackages } from "../../../../../shared/types/mPackages.js";
import { inOwnedScope, type OwnedScope } from "../mIndex/finder.js";
import { packageFor, routineFolder, type PackageEntry } from "../mIndex/packages.js";
import { routineNameFromPath } from "./routineRules.js";

/** How many packages a line names before "and N more". */
export const PACKAGES_SHOWN = 12;

export interface PackageUnit {
  name: string;
  path: string;
  package: string | null;
  packageSource: PackageSource | null;
  /** Names of the routines this one calls, from the index's call edges. */
  callees: string[];
}

export interface PackagesInput {
  indexAvailable: boolean;
  /** Index rows for the routines named below and for their callees. */
  units: PackageUnit[];
  /** The index's package list (empty when the repository has none). */
  packageList: PackageEntry[];
  owned: OwnedScope | null;
  /** Routine file paths in the current plan, in plan order. */
  planPaths: string[];
  /** Routine file paths the planner was offered (the plan's candidates). */
  plannerCandidatePaths: string[];
  /** Per suggestion: the routine file paths it actually changed (applied). */
  candidates: { id: number; paths: string[] }[];
  /** The run ended with no code change proposed. */
  declined: boolean;
}

interface Resolved {
  key: string;
  ref: Omit<MPackageRef, "owned">;
  /** Each routine in the group, for the ownership check. */
  routine: { name: string; package: string | null };
}

const norm = (s: string) => s.trim().toUpperCase();

function hasOwned(owned: OwnedScope | null): owned is OwnedScope {
  return Boolean(owned && (owned.packages.length > 0 || owned.prefixes.length > 0));
}

/** A routine path or name to its package (or folder), from the index first. */
function resolver(input: PackagesInput) {
  const byPath = new Map<string, PackageUnit>();
  const byName = new Map<string, PackageUnit>();
  for (const u of input.units) {
    if (!byPath.has(u.path)) byPath.set(u.path, u);
    if (!byName.has(u.name)) byName.set(u.name, u);
  }
  const fromUnit = (u: PackageUnit): Resolved => {
    if (u.packageSource === "packages_csv" && u.package) {
      return { key: `p:${norm(u.package)}`, ref: { name: u.package, folder: null }, routine: { name: u.name, package: u.package } };
    }
    const folder = routineFolder(u.path);
    return { key: `f:${folder ?? ""}`, ref: { name: null, folder }, routine: { name: u.name, package: u.package } };
  };
  const ofPath = (path: string): Resolved | null => {
    const name = routineNameFromPath(path);
    if (!name) return null;
    const u = byPath.get(path) ?? byName.get(name);
    if (u) return fromUnit(u);
    // A routine the index does not hold (a new one): the package list, by its folder or prefix.
    const placed = packageFor(path, name, input.packageList);
    if (placed.source === "packages_csv" && placed.name) {
      return { key: `p:${norm(placed.name)}`, ref: { name: placed.name, folder: null }, routine: { name, package: placed.name } };
    }
    const folder = routineFolder(path);
    return { key: `f:${folder ?? ""}`, ref: { name: null, folder }, routine: { name, package: folder } };
  };
  const ofName = (name: string): Resolved | null => {
    const u = byName.get(name);
    return u ? fromUnit(u) : null;
  };
  return { ofPath, ofName, byPath, byName };
}

/** Groups in first-seen order; a group is owned only when every routine in it is. */
class Groups {
  private order: string[] = [];
  private refs = new Map<string, Omit<MPackageRef, "owned">>();
  private owned = new Map<string, boolean>();
  constructor(private scope: OwnedScope | null) {}
  add(r: Resolved | null): void {
    if (!r) return;
    const own = hasOwned(this.scope) && inOwnedScope(r.routine, this.scope);
    if (!this.refs.has(r.key)) {
      this.order.push(r.key);
      this.refs.set(r.key, r.ref);
      this.owned.set(r.key, own);
    } else if (!own) this.owned.set(r.key, false);
  }
  has(key: string): boolean {
    return this.refs.has(key);
  }
  keys(): string[] {
    return [...this.order];
  }
  all(): MPackageRef[] {
    return this.order.map((k) => ({ ...this.refs.get(k)!, owned: this.owned.get(k)! }));
  }
  list(): MPackageList {
    const all = this.all();
    return { items: all.slice(0, PACKAGES_SHOWN), more: Math.max(0, all.length - PACKAGES_SHOWN) };
  }
}

const EMPTY: MPackageList = { items: [], more: 0 };

export function summarizePackages(input: PackagesInput): MRunPackages {
  if (!input.indexAvailable) return { status: "no_index", touched: EMPTY, callsInto: EMPTY, considered: null, strays: {} };
  const r = resolver(input);

  if (input.declined) {
    const considered = new Groups(input.owned);
    const paths = input.planPaths.length > 0 ? input.planPaths : input.plannerCandidatePaths;
    for (const p of paths) considered.add(r.ofPath(p));
    return { status: "ready", touched: EMPTY, callsInto: EMPTY, considered: considered.list(), strays: {} };
  }

  const touched = new Groups(input.owned);
  const planGroups = new Groups(input.owned);
  for (const p of input.planPaths) {
    touched.add(r.ofPath(p));
    planGroups.add(r.ofPath(p));
  }
  const strays: Record<number, MPackageRef[]> = {};
  const changed = new Set<string>();
  for (const c of input.candidates) {
    const mine = new Groups(input.owned);
    for (const p of c.paths) {
      const res = r.ofPath(p);
      touched.add(res);
      mine.add(res);
      const name = routineNameFromPath(p);
      if (name) changed.add(name);
    }
    if (input.planPaths.length > 0) {
      const off = mine.all().filter((_, i) => !planGroups.has(mine.keys()[i]));
      if (off.length > 0) strays[c.id] = off;
    }
  }
  // The routines whose calls count: what the candidates changed, else what the plan names.
  if (changed.size === 0) {
    for (const p of input.planPaths) {
      const name = routineNameFromPath(p);
      if (name) changed.add(name);
    }
  }
  const callsInto = new Groups(input.owned);
  for (const name of changed) {
    const u = r.byName.get(name);
    if (!u) continue;
    for (const callee of u.callees) {
      if (changed.has(callee)) continue;
      const res = r.ofName(callee);
      if (!res || touched.has(res.key)) continue;
      callsInto.add(res);
    }
  }
  return { status: "ready", touched: touched.list(), callsInto: callsInto.list(), considered: null, strays };
}

/** `m:entry:LABEL^ROUTINE` or `m:routine:ROUTINE` as the routine name. */
export function calleeRoutine(key: string): string | null {
  const e = /^m:entry:[^^]*\^(.+)$/.exec(key);
  if (e) return e[1];
  const r = /^m:routine:(.+)$/.exec(key);
  return r ? r[1] : null;
}

/** The runbook's lines (M-3d), near the top: one per heading, plain text. */
export function mPackageRunbookLines(p: MRunPackages): string[] {
  return mPackageLines(p).map((l) => packagesLine(l.heading, l.list));
}
