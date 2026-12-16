/**
 * Maven versions (SD-1c), by the ordering of Maven's own ComparableVersion:
 * the version splits on "." and "-" and on each change between digits and
 * letters; numbers compare as numbers; the known qualifiers order
 * alpha < beta < milestone < rc (= cr) < snapshot < release (= ga, final, "")
 * < sp, and any other qualifier sorts after sp, alphabetically. Trailing
 * zeros and release qualifiers are dropped, so 1.0 = 1 = 1.0.0 = 1-ga.
 *
 * ComparableVersion reads any string. Here a version must be made of
 * letters, digits, ".", "-", "_" and "+": anything else (an unresolved
 * `${property}`, a space, a bracket) cannot be compared.
 */
import { parseBracketRanges, type Interval } from "./interval.js";

type Item = { k: "int"; v: bigint } | { k: "str"; v: string } | { k: "list"; v: Item[] };

const QUALIFIERS = ["alpha", "beta", "milestone", "rc", "snapshot", "", "sp"];
const ALIASES: Record<string, string> = { ga: "", final: "", release: "", cr: "rc" };
const RELEASE_INDEX = String(QUALIFIERS.indexOf(""));

const SHAPE = /^[0-9A-Za-z._+-]+$/;

function strItem(raw: string, followedByDigit: boolean): Item {
  let v = raw;
  if (followedByDigit && v.length === 1) v = v === "a" ? "alpha" : v === "b" ? "beta" : v === "m" ? "milestone" : v;
  v = ALIASES[v] ?? v;
  return { k: "str", v };
}

function parseItem(isDigit: boolean, buf: string): Item {
  return isDigit ? { k: "int", v: BigInt(buf) } : strItem(buf, false);
}

function parse(version: string): Item | null {
  if (!SHAPE.test(version)) return null;
  const s = version.toLowerCase();
  const root: Item[] = [];
  let list = root;
  const stack: Item[][] = [root];
  let isDigit = false;
  let start = 0;
  const push = () => {
    const next: Item[] = [];
    list.push({ k: "list", v: next });
    list = next;
    stack.push(next);
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === ".") {
      list.push(i === start ? { k: "int", v: 0n } : parseItem(isDigit, s.slice(start, i)));
      start = i + 1;
    } else if (c === "-") {
      list.push(i === start ? { k: "int", v: 0n } : parseItem(isDigit, s.slice(start, i)));
      start = i + 1;
      push();
    } else if (c >= "0" && c <= "9") {
      if (!isDigit && i > start) {
        list.push(strItem(s.slice(start, i), true));
        start = i;
        push();
      }
      isDigit = true;
    } else {
      if (isDigit && i > start) {
        list.push(parseItem(true, s.slice(start, i)));
        start = i;
        push();
      }
      isDigit = false;
    }
  }
  if (s.length > start) list.push(parseItem(isDigit, s.slice(start)));
  while (stack.length) normalize(stack.pop()!);
  return { k: "list", v: root };
}

function isNull(it: Item): boolean {
  return it.k === "int" ? it.v === 0n : it.k === "str" ? it.v === "" : it.v.length === 0;
}

function normalize(list: Item[]): void {
  for (let i = list.length - 1; i >= 0; i--) {
    const last = list[i];
    if (isNull(last)) list.splice(i, 1);
    else if (last.k !== "list") break;
  }
}

function qualifier(v: string): string {
  const i = QUALIFIERS.indexOf(v);
  return i === -1 ? `${QUALIFIERS.length}-${v}` : String(i);
}

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareItem(a: Item, b: Item | null): number {
  if (a.k === "int") {
    if (b == null) return a.v === 0n ? 0 : 1;
    if (b.k === "int") return a.v < b.v ? -1 : a.v > b.v ? 1 : 0;
    return 1;
  }
  if (a.k === "str") {
    if (b == null) return cmpStr(qualifier(a.v), RELEASE_INDEX);
    if (b.k === "int") return -1;
    if (b.k === "str") return cmpStr(qualifier(a.v), qualifier(b.v));
    return -1;
  }
  if (b == null) return a.v.length === 0 ? 0 : compareItem(a.v[0], null);
  if (b.k === "int") return -1;
  if (b.k === "str") return 1;
  const n = Math.max(a.v.length, b.v.length);
  for (let i = 0; i < n; i++) {
    const l = a.v[i] ?? null;
    const r = b.v[i] ?? null;
    const res = l == null ? (r == null ? 0 : -compareItem(r, null)) : compareItem(l, r);
    if (res !== 0) return res;
  }
  return 0;
}

export function mavenValid(v: string): boolean {
  return parse(v) != null;
}

export function mavenCompare(a: string, b: string): number | null {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  const c = compareItem(x, y);
  return c < 0 ? -1 : c > 0 ? 1 : 0;
}

/** `[1.0,2.0)`, `(,1.0]`, `[1.2]`, or a union `[1,2),[3,4)`. */
export function mavenDeclared(text: string): Interval[] | null {
  return parseBracketRanges(text.trim(), mavenValid, true);
}
