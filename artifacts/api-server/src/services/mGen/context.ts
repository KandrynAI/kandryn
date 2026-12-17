/**
 * The generation context for an M change (M-3a), inside the same budget as
 * every other plan (48,000 characters): each routine to be edited in full;
 * for each routine it calls, the called label and the ten lines under it; for
 * each routine that calls it, the calling line. Pure, with the reader and the
 * relations injected (`mRunContext.ts` reads them from the routine index).
 *
 * When it does not fit: convention examples go first (as for every stack),
 * then caller lines from the end, then called labels from the end, then the
 * largest edited routine is cut at a line, with an M comment marking the cut.
 * Every cut is returned in `truncated`, which the run records on the plan as
 * it does today. The related excerpts are routine text from the repository,
 * so they go to the prompt inside `<untrusted>`, escaped.
 */
import type { ChangePlan } from "../../../../../shared/types/changePlan.js";
import { escapeUntrusted } from "../contextPack.js";

type Reader = (path: string) => Promise<{ content: string; sha: string } | null>;

/** Lines shown under a called label, the label line not counted. */
export const CALLED_LINES = 10;
/** At most this many called labels and this many callers are read. */
export const MAX_CALLEES = 15;
export const MAX_CALLERS = 15;

export interface MCallee {
  /** Null for `^ROUTINE`, which enters at the top. */
  label: string | null;
  routine: string;
  path: string;
}

export interface MCaller {
  routine: string;
  path: string;
  /** 1-based. */
  line: number;
  label: string;
  /** The planned routine it calls. */
  calls: string;
}

export interface MRelated {
  callees: MCallee[];
  callers: MCaller[];
}

export interface MAssembledContext {
  context: string;
  /** The called labels and calling lines, wrapped as untrusted, or null when there are none. */
  related: string | null;
  truncated: string[];
  filesRead: number;
}

/** The M comment that marks a cut in a routine. */
export function cutMarker(chars: number): string {
  return ` ; ... ${chars} characters cut here for the context budget ...`;
}

function eolOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

/** A label's line and the lines under it, or null when the label is not in the text. */
export function labelExcerpt(text: string, label: string | null, routine: string): { from: number; body: string } | null {
  const lines = text.split(/\r?\n/);
  let at = 0;
  const wanted = label ?? routine;
  if (label !== null || !/^%?[A-Z]/.test(lines[0] ?? "")) {
    const re = new RegExp(`^${wanted.replace(/[%]/g, "\\%")}(?=[ \\t(;]|$)`);
    at = lines.findIndex((l) => re.test(l));
    if (at < 0) {
      if (label === null || label === routine) at = 0;
      else return null;
    }
  }
  return { from: at + 1, body: lines.slice(at, at + 1 + CALLED_LINES).join("\n") };
}

interface Item {
  path: string;
  kind: "edit" | "example";
  header: string;
  body: string;
}

interface Excerpt {
  path: string;
  text: string;
}

/**
 * Assemble the context. `tree` and `findSibling` are the same as for every
 * stack, for a created routine's convention example.
 */
export async function assembleMPlanContext(
  plan: ChangePlan,
  reader: Reader,
  tree: string[],
  related: MRelated,
  findSibling: (tree: string[], path: string) => string | null,
  budget: number,
): Promise<MAssembledContext> {
  const items: Item[] = [];
  let filesRead = 0;
  for (const f of plan.files) {
    if (f.op === "edit" || f.op === "delete") {
      const src = await reader(f.path).catch(() => null);
      if (src?.content) filesRead++;
      items.push({ path: f.path, kind: "edit", header: `--- ${f.op} ${f.path} ---`, body: src?.content ?? "" });
    } else {
      const sibling = findSibling(tree, f.path);
      const src = sibling ? await reader(sibling).catch(() => null) : null;
      if (src?.content) filesRead++;
      items.push({
        path: f.path,
        kind: "example",
        header: `--- create ${f.path}${sibling ? ` (convention example: ${sibling})` : ""} ---`,
        body: src?.content ?? "",
      });
    }
  }

  const planned = new Set(plan.files.map((f) => f.path));
  const cache = new Map<string, string | null>();
  const readText = async (path: string) => {
    if (!cache.has(path)) {
      const src = await reader(path).catch(() => null);
      if (src?.content) filesRead++;
      cache.set(path, src?.content ?? null);
    }
    return cache.get(path) ?? null;
  };

  let dropped = 0;
  const callees: Excerpt[] = [];
  for (const c of related.callees.slice(0, MAX_CALLEES)) {
    if (planned.has(c.path)) continue;
    const text = await readText(c.path);
    const ex = text ? labelExcerpt(text, c.label, c.routine) : null;
    if (!ex) continue;
    const lines = ex.body.split("\n").length;
    callees.push({
      path: c.path,
      text: `--- called: ${c.label ?? ""}^${c.routine} (${c.path}, lines ${ex.from} to ${ex.from + lines - 1}) ---\n${ex.body}`,
    });
  }
  const callers: Excerpt[] = [];
  for (const c of related.callers.slice(0, MAX_CALLERS)) {
    if (planned.has(c.path)) continue;
    const text = await readText(c.path);
    const line = text?.split(/\r?\n/)[c.line - 1];
    if (line === undefined) continue;
    callers.push({ path: c.path, text: `--- caller of ${c.calls}: ${c.path} line ${c.line} (under ${c.label}) ---\n${line}` });
  }

  const size = (it: Item) => it.header.length + it.body.length + 2;
  // The untrusted wrapper and the "left out" line count against the budget too.
  const relatedSize = () => {
    const all = [...callees, ...callers];
    return all.length || dropped ? all.reduce((n, e) => n + e.text.length + 2, 0) + 120 : 0;
  };
  const total = () => items.reduce((n, it) => n + size(it), 0) + relatedSize();
  const truncated: string[] = [];

  // 1) Convention examples first, as for every stack.
  for (const it of items) {
    if (total() <= budget) break;
    if (it.kind === "example" && it.body) {
      it.body = " ; (convention example left out for the context budget: follow the routines shown)";
    }
  }
  // 2) Caller lines, then called labels, from the end.
  for (const list of [callers, callees]) {
    while (total() > budget && list.length > 0) {
      const gone = list.pop()!;
      dropped++;
      if (!truncated.includes(gone.path)) truncated.push(gone.path);
    }
  }
  // 3) The largest edited routine, cut at a line with an M comment.
  while (total() > budget) {
    const largest = items.filter((it) => it.kind === "edit" && it.body.length > 500).sort((a, b) => b.body.length - a.body.length)[0];
    if (!largest) break;
    const over = total() - budget;
    const eol = eolOf(largest.body);
    const lines = largest.body.split(eol);
    let keepChars = Math.max(500, largest.body.length - over - 200);
    const kept: string[] = [];
    let n = 0;
    for (const l of lines) {
      if (n + l.length + eol.length > keepChars) break;
      kept.push(l);
      n += l.length + eol.length;
    }
    if (kept.length === lines.length || kept.length === 0) break;
    const cut = largest.body.length - n;
    largest.body = `${kept.join(eol)}${eol}${cutMarker(cut)}`;
    if (!truncated.includes(largest.path)) truncated.push(largest.path);
    keepChars = 0;
  }

  const excerpts = [...callees, ...callers].map((e) => e.text);
  if (dropped > 0) excerpts.push(` ; ${dropped} more related ${dropped === 1 ? "excerpt was" : "excerpts were"} left out for the context budget`);
  const relatedText = excerpts.length ? `<untrusted>\n${escapeUntrusted(excerpts.join("\n\n"))}\n</untrusted>` : null;
  return {
    context: items.map((it) => `${it.header}\n${it.body}`).join("\n\n"),
    related: relatedText,
    truncated,
    filesRead,
  };
}
