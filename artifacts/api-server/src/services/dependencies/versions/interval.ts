/**
 * Version intervals over one ecosystem's ordering (SD-1c). Pure.
 *
 * A bound is a version string compared with the ecosystem's own rule; null
 * is unbounded. Nothing here knows any ecosystem: the comparison is passed
 * in, and a comparison that cannot be made (null) is never read as an answer.
 */

/** -1, 0 or 1; null when either side cannot be parsed. */
export type Compare = (a: string, b: string) => number | null;

export interface Interval {
  lo: string | null;
  loInc: boolean;
  hi: string | null;
  hiInc: boolean;
}

export const ANY: Interval = { lo: null, loInc: true, hi: null, hiInc: true };

export function point(v: string): Interval {
  return { lo: v, loInc: true, hi: v, hiInc: true };
}

/** true, false, or null when a needed comparison could not be made. */
export function contains(cmp: Compare, iv: Interval, v: string): boolean | null {
  if (iv.lo != null) {
    const c = cmp(v, iv.lo);
    if (c == null) return null;
    if (c < 0 || (c === 0 && !iv.loInc)) return false;
  }
  if (iv.hi != null) {
    const c = cmp(v, iv.hi);
    if (c == null) return null;
    if (c > 0 || (c === 0 && !iv.hiInc)) return false;
  }
  return true;
}

/** Do two intervals share at least one version? null when it cannot be told. */
export function overlaps(cmp: Compare, a: Interval, b: Interval): boolean | null {
  // The larger of the two lower bounds must sit at or below the smaller upper bound.
  const lo = maxLower(cmp, a, b);
  const hi = minUpper(cmp, a, b);
  if (lo === undefined || hi === undefined) return null;
  if (lo.v == null || hi.v == null) return true;
  const c = cmp(lo.v, hi.v);
  if (c == null) return null;
  return c < 0 || (c === 0 && lo.inc && hi.inc);
}

function maxLower(cmp: Compare, a: Interval, b: Interval): { v: string | null; inc: boolean } | undefined {
  if (a.lo == null) return { v: b.lo, inc: b.loInc };
  if (b.lo == null) return { v: a.lo, inc: a.loInc };
  const c = cmp(a.lo, b.lo);
  if (c == null) return undefined;
  if (c > 0) return { v: a.lo, inc: a.loInc };
  if (c < 0) return { v: b.lo, inc: b.loInc };
  return { v: a.lo, inc: a.loInc && b.loInc };
}

function minUpper(cmp: Compare, a: Interval, b: Interval): { v: string | null; inc: boolean } | undefined {
  if (a.hi == null) return { v: b.hi, inc: b.hiInc };
  if (b.hi == null) return { v: a.hi, inc: a.hiInc };
  const c = cmp(a.hi, b.hi);
  if (c == null) return undefined;
  if (c < 0) return { v: a.hi, inc: a.hiInc };
  if (c > 0) return { v: b.hi, inc: b.hiInc };
  return { v: a.hi, inc: a.hiInc && b.hiInc };
}

/** Intersection of two interval lists (each a union); null when a comparison failed. */
export function intersectAll(cmp: Compare, a: Interval[], b: Interval[]): Interval[] | null {
  const out: Interval[] = [];
  for (const x of a) {
    for (const y of b) {
      const o = overlaps(cmp, x, y);
      if (o == null) return null;
      if (!o) continue;
      const lo = maxLower(cmp, x, y)!;
      const hi = minUpper(cmp, x, y)!;
      out.push({ lo: lo.v, loInc: lo.inc, hi: hi.v, hiInc: hi.inc });
    }
  }
  return out;
}

/**
 * Bracket ranges as NuGet and Maven write them: `[1.0,2.0)`, `(,1.0]`,
 * `[1.2]`, and for Maven a union `[1,2),[3,4)`. `parse` checks each bound is
 * a version this ecosystem can read. null when anything is not understood.
 */
export function parseBracketRanges(text: string, valid: (v: string) => boolean, allowUnion: boolean): Interval[] | null {
  const s = text.replace(/\s+/g, "");
  const parts = s.match(/[[(][^\])]*[\])]/g);
  if (!parts || parts.join(",") !== s) return null;
  if (!allowUnion && parts.length > 1) return null;
  const out: Interval[] = [];
  for (const p of parts) {
    const open = p[0];
    const close = p[p.length - 1];
    const inner = p.slice(1, -1);
    const bits = inner.split(",");
    if (bits.length === 1) {
      if (open !== "[" || close !== "]" || !bits[0] || !valid(bits[0])) return null;
      out.push(point(bits[0]));
      continue;
    }
    if (bits.length !== 2) return null;
    const [lo, hi] = bits;
    if ((lo && !valid(lo)) || (hi && !valid(hi)) || (!lo && !hi)) return null;
    out.push({ lo: lo || null, loInc: open === "[" && !!lo, hi: hi || null, hiInc: close === "]" && !!hi });
  }
  return out;
}
