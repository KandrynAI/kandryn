/**
 * Python versions (SD-1c), by PEP 440: an optional epoch, a release of any
 * number of parts (trailing zeros do not count), then a pre-release
 * (a < b < rc), a post-release and a development release, in the spec's
 * order; a local label (+ubuntu1) is ignored for ordering. Spellings the
 * spec normalizes (alpha, beta, c, pre, preview, rev, r, "-1" as a post
 * release, a leading "v") are accepted.
 */
import type { Interval } from "./interval.js";

interface Pep440 {
  epoch: number;
  release: number[];
  pre: [number, number] | null; // [0 a | 1 b | 2 rc, n]
  post: number | null;
  dev: number | null;
}

const RE =
  /^v?(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(a|alpha|b|beta|rc|c|pre|preview)[-_.]?(\d*))?(?:-(\d+)|[-_.]?(post|rev|r)[-_.]?(\d*))?(?:[-_.]?(dev)[-_.]?(\d*))?(?:\+[a-z0-9]+(?:[-_.][a-z0-9]+)*)?$/;

function parse(v: string): Pep440 | null {
  const m = RE.exec(v.trim().toLowerCase());
  if (!m) return null;
  const release = m[2].split(".").map(Number);
  if (release.some((n) => !Number.isSafeInteger(n))) return null;
  while (release.length > 1 && release[release.length - 1] === 0) release.pop();
  const preKind = m[3] == null ? null : m[3].startsWith("a") ? 0 : m[3].startsWith("b") ? 1 : 2;
  return {
    epoch: m[1] ? Number(m[1]) : 0,
    release,
    pre: preKind == null ? null : [preKind, Number(m[4] || 0)],
    post: m[5] != null ? Number(m[5]) : m[6] != null ? Number(m[7] || 0) : null,
    dev: m[8] != null ? Number(m[9] || 0) : null,
  };
}

export function pep440Valid(v: string): boolean {
  return parse(v) != null;
}

function cmpNum(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The spec's sort key, compared field by field. */
function key(p: Pep440): number[] {
  // pre: a dev release with no pre or post sorts before every pre-release.
  const pre = p.pre ? [p.pre[0], p.pre[1]] : p.post == null && p.dev != null ? [-1, 0] : [3, 0];
  const post = p.post == null ? [-1] : [p.post];
  const dev = p.dev == null ? [Number.POSITIVE_INFINITY] : [p.dev];
  return [...pre, ...post, ...dev];
}

export function pep440Compare(a: string, b: string): number | null {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  if (x.epoch !== y.epoch) return cmpNum(x.epoch, y.epoch);
  for (let i = 0; i < Math.max(x.release.length, y.release.length); i++) {
    const c = cmpNum(x.release[i] ?? 0, y.release[i] ?? 0);
    if (c) return c;
  }
  const kx = key(x);
  const ky = key(y);
  for (let i = 0; i < kx.length; i++) {
    const c = cmpNum(kx[i], ky[i]);
    if (c) return c;
  }
  return 0;
}

/**
 * A requirement's version specifiers (`>=1.0,<2.0`, `==1.4.*`, `~=1.4.2`,
 * `!=1.5`). `!=` excludes single versions from a range, which this reader
 * keeps as the surrounding range: a wider range only ever makes a match
 * "possibly affected", never hides one. null when anything is not understood.
 */
export function pep440Declared(text: string): Interval[] | null {
  const parts = text.split(",").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  let iv: Interval = { lo: null, loInc: true, hi: null, hiInc: true };
  for (const part of parts) {
    const m = /^(===|==|!=|~=|>=|<=|>|<)\s*(\S+)$/.exec(part);
    if (!m) return null;
    const [, op, ver] = m;
    if (op === "!=") {
      if (!pep440Valid(ver.replace(/\.\*$/, ""))) return null;
      continue;
    }
    if (op === "==" && ver.endsWith(".*")) {
      const base = ver.slice(0, -2);
      if (!pep440Valid(base)) return null;
      const nums = base.split(".");
      const last = Number(nums[nums.length - 1]);
      if (!Number.isSafeInteger(last)) return null;
      const upper = [...nums.slice(0, -1), String(last + 1)].join(".");
      iv = narrow(iv, { lo: `${base}.dev0`, loInc: true, hi: `${upper}.dev0`, hiInc: false });
      continue;
    }
    if (!pep440Valid(ver)) return null;
    if (op === "==" || op === "===") iv = narrow(iv, { lo: ver, loInc: true, hi: ver, hiInc: true });
    else if (op === ">=") iv = narrow(iv, { lo: ver, loInc: true, hi: null, hiInc: true });
    else if (op === ">") iv = narrow(iv, { lo: ver, loInc: false, hi: null, hiInc: true });
    else if (op === "<=") iv = narrow(iv, { lo: null, loInc: true, hi: ver, hiInc: true });
    else if (op === "<") iv = narrow(iv, { lo: null, loInc: true, hi: ver, hiInc: false });
    else {
      // ~=X.Y.Z means >=X.Y.Z, ==X.Y.*
      const rel = ver.replace(/^v/, "").split(/[^0-9.]/)[0].split(".");
      if (rel.length < 2) return null;
      const prefix = rel.slice(0, -1);
      const bumped = [...prefix.slice(0, -1), String(Number(prefix[prefix.length - 1]) + 1)].join(".");
      iv = narrow(iv, { lo: ver, loInc: true, hi: `${bumped}.dev0`, hiInc: false });
    }
  }
  return [iv];
}

function narrow(a: Interval, b: Interval): Interval {
  const cmp = (x: string, y: string) => pep440Compare(x, y) ?? 0;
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
