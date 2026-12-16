/**
 * npm and Go versions (SD-1c): Semantic Versioning 2.0, through the `semver`
 * package. Go writes a leading "v" (v1.2.3, v0.0.0-20200101-abcdef) that the
 * vulnerability data leaves off; it is removed before comparing.
 */
import semver from "semver";
import type { Interval } from "./interval.js";

const loose = false;

function clean(v: string, go: boolean): string | null {
  const s = go ? v.replace(/^v/, "") : v;
  return semver.valid(s, { loose }) ? s : null;
}

export function semverCompare(go: boolean) {
  return (a: string, b: string): number | null => {
    const x = clean(a, go);
    const y = clean(b, go);
    if (x == null || y == null) return null;
    return semver.compare(x, y, { loose });
  };
}

export function semverValid(go: boolean) {
  return (v: string): boolean => clean(v, go) != null;
}

/**
 * An npm range as package.json declares it (^1.2.0, ~1.2, >=1 <2, 1.x,
 * 1.0.0 - 2.0.0, a || b, *). Anything that is not a semver range (a tag such
 * as "latest", a git or file reference, workspace:) is null.
 */
export function npmDeclared(text: string): Interval[] | null {
  let range: semver.Range;
  try {
    range = new semver.Range(text.trim(), { loose });
  } catch {
    return null;
  }
  const out: Interval[] = [];
  for (const set of range.set) {
    let iv: Interval = { lo: null, loInc: true, hi: null, hiInc: true };
    for (const c of set) {
      // The "any version" comparator (from "*" or "x") has an empty value.
      if (c.value === "") continue;
      const v = c.semver.version;
      switch (c.operator) {
        case "":
          iv = tighten(iv, { lo: v, loInc: true, hi: v, hiInc: true });
          break;
        case ">=":
          iv = tighten(iv, { lo: v, loInc: true, hi: null, hiInc: true });
          break;
        case ">":
          iv = tighten(iv, { lo: v, loInc: false, hi: null, hiInc: true });
          break;
        case "<=":
          iv = tighten(iv, { lo: null, loInc: true, hi: v, hiInc: true });
          break;
        case "<":
          iv = tighten(iv, { lo: null, loInc: true, hi: v, hiInc: false });
          break;
        default:
          return null;
      }
    }
    out.push(iv);
  }
  return out;
}

function tighten(a: Interval, b: Interval): Interval {
  const cmp = (x: string, y: string) => semver.compare(x, y);
  let { lo, loInc, hi, hiInc } = a;
  if (b.lo != null && (lo == null || cmp(b.lo, lo) > 0 || (cmp(b.lo, lo) === 0 && !b.loInc))) {
    lo = b.lo;
    loInc = b.loInc;
  }
  if (b.hi != null && (hi == null || cmp(b.hi, hi) < 0 || (cmp(b.hi, hi) === 0 && !b.hiInc))) {
    hi = b.hi;
    hiInc = b.hiInc;
  }
  return { lo, loInc, hi, hiInc };
}
