/**
 * Helpers built on the never-read filter's two questions (M-0). The rules
 * themselves live in ./neverRead.ts and nowhere else; this file only applies
 * them to lists and graphs.
 */
import type { GraphifyGraph } from "./graphifyGraph.js";
import {
  NEVER_READ_KIND_ORDER,
  neverReadContent,
  neverReadPath,
  type NeverReadKind,
} from "./neverRead.js";

/** Both rules: by path first, then by content when content is given. */
export function neverRead(path: string, content?: string): NeverReadKind | null {
  return neverReadPath(path) ?? (content !== undefined ? neverReadContent(content) : null);
}

/** The paths that may be read, in their original order. */
export function readablePaths(paths: readonly string[]): string[] {
  return paths.filter((p) => neverReadPath(p) === null);
}

export interface NeverReadCount {
  kind: NeverReadKind;
  count: number;
}

/** How many paths of each kind are never read, in display order, zero kinds left out. */
export function countNeverRead(paths: readonly string[]): { total: number; kinds: NeverReadCount[] } {
  const counts = new Map<NeverReadKind, number>();
  for (const p of paths) {
    const k = neverReadPath(p);
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const kinds = NEVER_READ_KIND_ORDER.filter((k) => counts.has(k)).map((k) => ({ kind: k, count: counts.get(k)! }));
  return { total: kinds.reduce((n, k) => n + k.count, 0), kinds };
}

/**
 * A stored or freshly built Graphify graph without any node whose source file
 * is never read, and without any edge touching one. Graphs stored before M-0
 * may hold such nodes; every read of `repositories.graph_json` goes through
 * this (`neverReadGraph.guard.test.ts`).
 */
export function readableGraph<G extends GraphifyGraph | null | undefined>(graph: G): G {
  if (!graph || !Array.isArray(graph.nodes)) return graph;
  const dropped = new Set<string>();
  const nodes = graph.nodes.filter((n) => {
    const bad = typeof n?.sourceFile === "string" && neverReadPath(n.sourceFile) !== null;
    if (bad) dropped.add(n.id);
    return !bad;
  });
  if (dropped.size === 0) return graph;
  const edges = Array.isArray(graph.edges)
    ? graph.edges.filter((e) => !dropped.has(e.source) && !dropped.has(e.target))
    : graph.edges;
  return { ...graph, nodes, edges } as G;
}

export interface NeverReadSummary {
  total: number;
  kinds: NeverReadCount[];
}

/**
 * A stored `repositories.never_read_summary` as it may leave the server: known
 * kinds with positive whole counts, in display order, the total recomputed.
 * Null when nothing was counted or the total is zero, so the page shows
 * nothing. Stored jsonb is checked, never trusted.
 */
export function publicNeverReadSummary(stored: unknown): NeverReadSummary | null {
  if (!stored || typeof stored !== "object") return null;
  const raw = (stored as { kinds?: unknown }).kinds;
  if (!Array.isArray(raw)) return null;
  const byKind = new Map<NeverReadKind, number>();
  for (const k of raw) {
    const kind = (k as { kind?: unknown })?.kind;
    const count = (k as { count?: unknown })?.count;
    if (typeof kind !== "string" || !(NEVER_READ_KIND_ORDER as string[]).includes(kind)) continue;
    if (typeof count !== "number" || !Number.isInteger(count) || count <= 0) continue;
    byKind.set(kind as NeverReadKind, count);
  }
  const kinds = NEVER_READ_KIND_ORDER.filter((k) => byKind.has(k)).map((k) => ({ kind: k, count: byKind.get(k)! }));
  const total = kinds.reduce((n, k) => n + k.count, 0);
  return total > 0 ? { total, kinds } : null;
}
