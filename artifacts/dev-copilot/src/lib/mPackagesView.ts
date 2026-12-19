/**
 * The package lines of an M run (M-3d), as the page draws them. Pure, so it
 * can be tested (a .tsx cannot be). Every name is a customer's and is drawn
 * as plain text. Amber marks only a package the change touches that the
 * project does not own (M-3f): a package it only calls into, or only
 * considered, is drawn in the normal colour, with "(not owned)" in its text.
 */
import {
  PACKAGES_TOUCHED_HEADING,
  mPackageLines,
  packageItemText,
  type MPackageRef,
  type MRunPackages,
} from '../../../../shared/types/mPackages.ts';

export interface PackageItemView {
  text: string;
  /** Amber: changed by this run and not one of the project's owned packages. */
  amber: boolean;
}

export interface PackageLineView {
  key: string;
  heading: string;
  items: PackageItemView[];
  /** "and N more", or null. */
  more: string | null;
}

export type ServedPackages = MRunPackages & { unavailable?: { sentence: string; action: string } | null };

const item = (r: MPackageRef, touched: boolean): PackageItemView => ({ text: packageItemText(r), amber: touched && !r.owned });

/**
 * The lines to draw, in order: "Packages touched" and "Calls into", or
 * "Packages considered" on a run with no code change proposed. Empty for any
 * other language, and when M generation is off (the server sends null).
 */
export function packageLinesView(p: ServedPackages | null | undefined): PackageLineView[] {
  if (!p || p.status !== 'ready') return [];
  return mPackageLines(p).map((l) => ({
    key: l.heading,
    heading: l.heading,
    items: l.list.items.map((r) => item(r, l.heading === PACKAGES_TOUCHED_HEADING)),
    more: l.list.more > 0 ? `and ${l.list.more} more` : null,
  }));
}

/** The one amber sentence when the index could not be read, else null. */
export function packagesUnavailable(p: ServedPackages | null | undefined): { sentence: string; action: string } | null {
  return p && p.status === 'no_index' ? (p.unavailable ?? null) : null;
}

/**
 * The amber sentence on a candidate that changed a routine in a package the
 * plan did not name, with those packages; null when it stayed in the plan.
 */
export function strayView(
  strays: MPackageRef[] | null | undefined,
  copy: { sentence: string; action: string } | null | undefined,
): { sentence: string; packages: string; action: string } | null {
  if (!strays || strays.length === 0 || !copy) return null;
  return { sentence: copy.sentence, packages: strays.map(packageItemText).join(', '), action: copy.action };
}
