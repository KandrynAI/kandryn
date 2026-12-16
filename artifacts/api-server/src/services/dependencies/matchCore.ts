/**
 * Matching an inventory against the vulnerability data (SD-1c). Pure: no
 * database, no network, no model. The service feeds it rows; this decides.
 *
 * States, for one package against one advisory:
 *   affected           an exact version inside the advisory's affected versions
 *   possibly_affected  only a range is declared, and part of it is affected
 *   not_comparable     the version, or the advisory's range, could not be read
 * and no state at all when the package is outside every affected range.
 *
 * A version that cannot be read is never treated as safe and never as
 * affected: it is `not_comparable`, against every advisory for its name.
 */
import type { EcosystemSpec } from "./ecosystems.js";
import { contains, overlaps, point, type Interval } from "./versions/interval.js";
import type { FrameworkVersion, RuntimeHint, StackVersions } from "./types.js";
import { STACK_LIFECYCLE_PRODUCTS } from "../securityData/lifecycleProducts.js";

export type MatchState = "affected" | "possibly_affected" | "not_comparable";

export const MATCH_STATES: readonly MatchState[] = ["affected", "possibly_affected", "not_comparable"];

export interface PackageRow {
  version: string;
  exact: boolean;
}

/** One advisory's entry for a package name, as SD-1a stored it. */
export interface AdvisoryPackage {
  ranges: unknown;
  versions: unknown;
}

export interface Match {
  state: MatchState;
  /** The lowest fixed version the data gives for the affected part, when it gives one. */
  fixedVersion: string | null;
}

type Bounded = Interval & { fixed: string | null };

const EVENT_KEYS = ["introduced", "fixed", "last_affected", "limit"] as const;

/**
 * One OSV range as intervals in this ecosystem's order. "ignored" for a range
 * type this ecosystem's rule does not cover (GIT commits); null when an event
 * is malformed or a version in it cannot be read.
 */
export function rangeIntervals(spec: EcosystemSpec, raw: unknown): Bounded[] | "ignored" | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { type?: unknown; events?: unknown };
  if (typeof r.type !== "string" || !Array.isArray(r.events)) return null;
  if (!spec.rangeTypes.includes(r.type)) return "ignored";
  const events: Array<{ key: (typeof EVENT_KEYS)[number]; v: string }> = [];
  for (const e of r.events) {
    if (!e || typeof e !== "object") return null;
    const keys = Object.keys(e).filter((k) => (EVENT_KEYS as readonly string[]).includes(k));
    if (keys.length !== 1) return null;
    const key = keys[0] as (typeof EVENT_KEYS)[number];
    const v = (e as Record<string, unknown>)[key];
    if (typeof v !== "string" || !v) return null;
    if (!(key === "introduced" && v === "0") && !spec.valid(v)) return null;
    events.push({ key, v });
  }
  // OSV does not promise the events are in order; "introduced: 0" is the start.
  events.sort((a, b) => {
    if (a.v === "0" && a.key === "introduced") return -1;
    if (b.v === "0" && b.key === "introduced") return 1;
    return spec.compare(a.v, b.v) ?? 0;
  });
  const out: Bounded[] = [];
  let open: { lo: string | null } | null = null;
  for (const e of events) {
    if (e.key === "introduced") {
      if (!open) open = { lo: e.v === "0" ? null : e.v };
    } else if (e.key === "fixed") {
      if (open) out.push({ lo: open.lo, loInc: true, hi: e.v, hiInc: false, fixed: e.v });
      open = null;
    } else if (e.key === "last_affected") {
      if (open) out.push({ lo: open.lo, loInc: true, hi: e.v, hiInc: true, fixed: null });
      open = null;
    }
    // "limit" bounds a GIT range's search; it is never an affected version.
  }
  if (open) out.push({ lo: open.lo, loInc: true, hi: null, hiInc: true, fixed: null });
  return out;
}

function lowest(spec: EcosystemSpec, versions: Array<string | null>): string | null {
  let best: string | null = null;
  for (const v of versions) {
    if (v == null) continue;
    if (best == null) best = v;
    else {
      const c = spec.compare(v, best);
      if (c == null) return null;
      if (c < 0) best = v;
    }
  }
  return best;
}

export function matchPackage(spec: EcosystemSpec, pkg: PackageRow, adv: AdvisoryPackage): Match | null {
  const ranges: Bounded[] = [];
  let unreadable = false;
  let usable = false;
  for (const raw of Array.isArray(adv.ranges) ? adv.ranges : []) {
    const res = rangeIntervals(spec, raw);
    if (res === "ignored") continue;
    if (res == null) {
      unreadable = true;
      continue;
    }
    usable = true;
    ranges.push(...res);
  }
  const listed = (Array.isArray(adv.versions) ? adv.versions : []).filter((v): v is string => typeof v === "string" && !!v);
  const listedReadable = listed.filter((v) => spec.valid(v));
  if (listedReadable.length !== listed.length) unreadable = true;
  // Nothing in the data says which versions are affected, by any rule we read.
  const nothingToCompare = !usable && listedReadable.length === 0;

  if (pkg.exact) {
    if (!spec.valid(pkg.version)) return { state: "not_comparable", fixedVersion: null };
    for (const iv of ranges) {
      const c = contains(spec.compare, iv, pkg.version);
      if (c == null) unreadable = true;
      else if (c) return { state: "affected", fixedVersion: iv.fixed };
    }
    for (const v of listedReadable) {
      if (spec.compare(v, pkg.version) === 0) {
        return { state: "affected", fixedVersion: lowestFixedAbove(spec, ranges, pkg.version) };
      }
    }
    if (unreadable || nothingToCompare) return { state: "not_comparable", fixedVersion: null };
    return null;
  }

  const declared = spec.declared(pkg.version);
  if (!declared) return { state: "not_comparable", fixedVersion: null };
  const affected: Bounded[] = [...ranges, ...listedReadable.map((v) => ({ ...point(v), fixed: null }))];
  const hit: Bounded[] = [];
  for (const a of affected) {
    for (const d of declared) {
      const o = overlaps(spec.compare, a, d);
      if (o == null) unreadable = true;
      else if (o) hit.push(a);
    }
  }
  if (hit.length) return { state: "possibly_affected", fixedVersion: lowest(spec, hit.map((h) => h.fixed)) };
  if (unreadable || nothingToCompare) return { state: "not_comparable", fixedVersion: null };
  return null;
}

/** For a version found in the enumerated list: the fixed bound just above it, if any. */
function lowestFixedAbove(spec: EcosystemSpec, ranges: Bounded[], version: string): string | null {
  return lowest(
    spec,
    ranges.map((r) => (r.fixed != null && (spec.compare(r.fixed, version) ?? -1) > 0 ? r.fixed : null)),
  );
}

// ---------------------------------------------------------------------------
// Ordering of the list: malicious, then known exploited, then severity, then
// exploit likelihood. Severity is the data's own word; nothing is invented.

const SEVERITY_RANK: Record<string, number> = { CRITICAL: 4, HIGH: 3, MODERATE: 2, MEDIUM: 2, LOW: 1 };

export function severityRank(severity: string | null): number {
  return severity ? SEVERITY_RANK[severity.toUpperCase()] ?? 0 : 0;
}

export interface Sortable {
  malicious: boolean;
  exploited: boolean;
  severity: string | null;
  epss: number | null;
  name: string;
  advisoryId: string;
}

export function compareFindings(a: Sortable, b: Sortable): number {
  return (
    Number(b.malicious) - Number(a.malicious) ||
    Number(b.exploited) - Number(a.exploited) ||
    severityRank(b.severity) - severityRank(a.severity) ||
    (b.epss ?? -1) - (a.epss ?? -1) ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
    (a.advisoryId < b.advisoryId ? -1 : a.advisoryId > b.advisoryId ? 1 : 0)
  );
}

// ---------------------------------------------------------------------------
// Runtimes and frameworks against the end-of-life data.

export type LifecycleState = "past" | "soon" | "supported" | "not_compared" | "not_checked";

export interface LifecycleRow {
  product: string;
  cycle: string;
  eolDate: string | null;
  eolFlag: boolean | null;
}

export interface LifecycleResult {
  kind: "runtime" | "framework";
  name: string;
  version: string;
  source: string;
  product: string | null;
  cycle: string | null;
  eolDate: string | null;
  state: LifecycleState;
}

/**
 * Which lifecycle product a runtime or framework reads, from the same map
 * SD-1a loads by. Java has no entry on purpose: a JDK's end of life depends
 * on whose build it is, and the inventory does not say. Frameworks whose
 * product is not loaded (next, express, django, flask) are not checked.
 */
const PRODUCT_OF: Record<string, string | null> = {
  "runtime:node": STACK_LIFECYCLE_PRODUCTS["backend:nodejs"][0],
  "runtime:dotnet": STACK_LIFECYCLE_PRODUCTS["backend:dotnet"][0],
  "runtime:python": STACK_LIFECYCLE_PRODUCTS["backend:python"][0],
  "runtime:go": STACK_LIFECYCLE_PRODUCTS["backend:go"][0],
  "runtime:java": null,
  "framework:react": "react",
  "framework:angular": "angular",
  "framework:vue": "vue",
  "framework:spring-boot": "spring-boot",
  // ASP.NET Core ships in .NET and shares its support dates.
  "framework:aspnetcore": "dotnet",
};

/** Six calendar months: "ending within 6 months". */
export const SOON_MONTHS = 6;

function addMonths(d: Date, n: number): Date {
  const out = new Date(d.getTime());
  out.setUTCMonth(out.getUTCMonth() + n);
  return out;
}

/** The release cycle a version belongs to: the longest cycle that is a whole-part prefix of it. */
export function cycleFor(version: string, cycles: readonly string[]): string | null {
  const v = version.trim().replace(/^v/, "");
  if (!/^\d+(\.\d+)*$/.test(v.split(/[-+]/)[0])) return null;
  const parts = v.split(/[-+]/)[0].split(".");
  let best: string | null = null;
  for (const c of cycles) {
    const cp = c.split(".");
    if (cp.length > parts.length) continue;
    if (cp.every((x, i) => Number(x) === Number(parts[i]) && /^\d+$/.test(x))) {
      if (best == null || cp.length > best.split(".").length) best = c;
    }
  }
  return best;
}

export function lifecycleCheck(
  versions: Pick<StackVersions, "runtimes" | "frameworks"> | null,
  rows: readonly LifecycleRow[],
  now: Date,
): LifecycleResult[] {
  if (!versions) return [];
  const byProduct = new Map<string, LifecycleRow[]>();
  for (const r of rows) byProduct.set(r.product, [...(byProduct.get(r.product) ?? []), r]);
  const soon = addMonths(now, SOON_MONTHS);
  const today = now.toISOString().slice(0, 10);
  const out: LifecycleResult[] = [];
  const items: Array<{ kind: "runtime" | "framework"; it: RuntimeHint | FrameworkVersion }> = [
    ...(versions.runtimes ?? []).map((it) => ({ kind: "runtime" as const, it })),
    ...(versions.frameworks ?? []).map((it) => ({ kind: "framework" as const, it })),
  ];
  for (const { kind, it } of items) {
    const product = PRODUCT_OF[`${kind}:${it.name}`] ?? null;
    const base = { kind, name: it.name, version: it.version, source: it.source, product, cycle: null, eolDate: null };
    if (!product || !byProduct.has(product)) {
      out.push({ ...base, state: "not_checked" });
      continue;
    }
    // A range or minimum is never read as a version.
    if (!it.exact) {
      out.push({ ...base, state: "not_compared" });
      continue;
    }
    const productRows = byProduct.get(product)!;
    const cycle = cycleFor(it.version, productRows.map((r) => r.cycle));
    const row = cycle == null ? null : productRows.find((r) => r.cycle === cycle) ?? null;
    if (!row) {
      out.push({ ...base, state: "not_compared" });
      continue;
    }
    const eol = row.eolDate;
    let state: LifecycleState;
    if (eol != null) state = eol <= today ? "past" : eol <= soon.toISOString().slice(0, 10) ? "soon" : "supported";
    else state = row.eolFlag === true ? "past" : "supported";
    out.push({ ...base, cycle, eolDate: eol, state });
  }
  return out;
}
