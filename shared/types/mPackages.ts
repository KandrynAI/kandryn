/**
 * Which VistA packages an M run touches (M-3d). Worked out by the server from
 * the routine index, never by a model, and shared with the run page and the
 * runbook so both say it in the same words.
 *
 * Package and folder names come from a customer repository: they are drawn
 * as plain text only, never as markup.
 */

/** One package as a reviewer reads it. */
export interface MPackageRef {
  /** The package name from the index's package list, as it is there; null when the routine has none. */
  name: string | null;
  /** The routine's folder, when it has no listed package; null at the repository root. */
  folder: string | null;
  /** Inside the project's owned packages (vista_owned). False when none are set. */
  owned: boolean;
}

/** A list capped for display, with how many were left out. */
export interface MPackageList {
  items: MPackageRef[];
  more: number;
}

export interface MRunPackages {
  /** `no_index`: the repository has no usable routine index, so nothing can be said. */
  status: "ready" | "no_index";
  /** The packages of the planned routines and of the routines each candidate changed. */
  touched: MPackageList;
  /** Packages the changed routines call but do not change. */
  callsInto: MPackageList;
  /** On a run that proposed no code change: the packages the planner looked at. Null otherwise. */
  considered: MPackageList | null;
  /** Per suggestion id: packages it changed that the plan did not name. */
  strays: Record<number, MPackageRef[]>;
}

export const PACKAGES_TOUCHED_HEADING = "Packages touched";
export const CALLS_INTO_HEADING = "Calls into";
export const PACKAGES_CONSIDERED_HEADING = "Packages considered";
export const NO_PACKAGE_LABEL = "No package (by folder)";
export const OWNED_LABEL = "owned by this project";
export const NOT_OWNED_LABEL = "not owned";
export const NO_PACKAGES_NAMED = "None named";

/** The package's name as shown: its listed name, or the folder it sits in. */
export function packageName(ref: MPackageRef): string {
  if (ref.name) return ref.name;
  return `${NO_PACKAGE_LABEL}: ${ref.folder ?? "repository root"}`;
}

/** One package with its ownership in words. */
export function packageItemText(ref: MPackageRef): string {
  return `${packageName(ref)} (${ref.owned ? OWNED_LABEL : NOT_OWNED_LABEL})`;
}

/** A whole line, e.g. "Packages touched: Registration (owned by this project), Scheduling (not owned)". */
export function packagesLine(heading: string, list: MPackageList): string {
  const items = list.items.map(packageItemText);
  if (items.length === 0) return `${heading}: ${NO_PACKAGES_NAMED}`;
  return `${heading}: ${items.join(", ")}${list.more > 0 ? `, and ${list.more} more` : ""}`;
}

/** The lines a run carries, in order (the page, the runbook and the manifest all use these). */
export function mPackageLines(p: MRunPackages): { heading: string; list: MPackageList }[] {
  if (p.status !== "ready") return [];
  if (p.considered) return [{ heading: PACKAGES_CONSIDERED_HEADING, list: p.considered }];
  const out: { heading: string; list: MPackageList }[] = [];
  if (p.touched.items.length > 0) out.push({ heading: PACKAGES_TOUCHED_HEADING, list: p.touched });
  if (p.callsInto.items.length > 0) out.push({ heading: CALLS_INTO_HEADING, list: p.callsInto });
  return out;
}
