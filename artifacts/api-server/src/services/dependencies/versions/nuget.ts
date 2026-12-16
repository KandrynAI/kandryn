/**
 * NuGet versions (SD-1c), by NuGet's own rules: up to four numeric parts
 * (a missing part is 0, so 1.0 equals 1.0.0.0), then a SemVer 2.0 prerelease
 * compared without regard to case; build metadata is ignored.
 *
 * A bare version in a PackageReference means "this or higher", so a declared
 * `1.2.3` is a range [1.2.3, ) unless the inventory recorded it as exact.
 */
import { parseBracketRanges, type Interval } from "./interval.js";

interface NuGetVersion {
  nums: number[];
  pre: string[];
}

const NUGET = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parse(v: string): NuGetVersion | null {
  const m = NUGET.exec(v.trim());
  if (!m) return null;
  const nums = [m[1], m[2], m[3], m[4]].map((x) => (x == null ? 0 : Number(x)));
  if (nums.some((n) => !Number.isSafeInteger(n))) return null;
  const pre = m[5] ? m[5].split(".") : [];
  if (pre.some((p) => p === "")) return null;
  return { nums, pre };
}

export function nugetValid(v: string): boolean {
  return parse(v) != null;
}

export function nugetCompare(a: string, b: string): number | null {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < 4; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] < y.nums[i] ? -1 : 1;
  return comparePrerelease(x.pre, y.pre);
}

/** SemVer 2.0 prerelease order; NuGet compares the labels case-insensitively. */
export function comparePrerelease(a: string[], b: string[]): number {
  if (!a.length && !b.length) return 0;
  if (!a.length) return 1;
  if (!b.length) return -1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (i >= a.length) return -1;
    if (i >= b.length) return 1;
    const x = a[i];
    const y = b[i];
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d < 0 ? -1 : 1;
    } else if (xn !== yn) {
      return xn ? -1 : 1;
    } else {
      const xl = x.toLowerCase();
      const yl = y.toLowerCase();
      if (xl !== yl) return xl < yl ? -1 : 1;
    }
  }
  return 0;
}

/** `[1.0,2.0)`, `(,1.0]`, `[1.2]`, or a bare minimum `1.2`. Floating (`1.*`) is not read. */
export function nugetDeclared(text: string): Interval[] | null {
  const s = text.trim();
  if (nugetValid(s)) return [{ lo: s, loInc: true, hi: null, hiInc: true }];
  return parseBracketRanges(s, nugetValid, false);
}
