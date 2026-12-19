/**
 * The package lines of an M run (M-3d), as the page draws them. Pure, so it
 * can be tested (a .tsx cannot be). Every name is a customer's and is drawn
 * as plain text; a package not owned by the project is marked amber.
 */
import {
  mPackageLines,
  packageItemText,
  type MPackageRef,
  type MRunPackages,
} from '../../../../shared/types/mPackages.ts';

export interface PackageItemView {
  text: string;
  /** Amber: not one of the project's owned packages. */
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

const item = (r: MPackageRef): PackageItemView => ({ text: packageItemText(r), amber: !r.owned });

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
    items: l.list.items.map(item),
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
