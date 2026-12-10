/**
 * Style changes for the Screens area (change preview, screen mockup step).
 *
 * For each stylesheet the change touches, which declarations were added,
 * removed or changed, compared by selector and property. No model is called:
 * both sides are parsed with postcss, the same static reader the UI style
 * extractor (0042) uses, and nothing in the stylesheet is executed.
 *
 * Rules the reviewer can rely on:
 *  - A `var(--name)` is resolved ONLY against the project's UI style profile.
 *    A token the profile does not have leaves the value unresolved; nothing
 *    is guessed and a `var()` fallback is not used in its place.
 *  - Contrast is computed only inside ONE rule that sets both a text colour
 *    and a background colour, and only when both are plain, opaque colours.
 *    Colours are never paired across rules.
 *  - .scss and .less are read only as far as postcss reads them as plain CSS.
 *    A file it cannot read is listed as failed, not half-read.
 *
 * Pure. Never throws.
 */

import postcss from "postcss";
import type { ChildNode, Container, Root } from "postcss";
import { contrastRatio, isPlainColor } from "../../../../../shared/types/cssColor.js";
import type {
  StyleChange,
  StyleChangeFile,
  StyleChanges,
} from "../../../../../shared/types/changePreview.js";
import { rebuildBefore } from "./sources.js";

export const STYLE_FILE_CAP = 5;
export const STYLE_CHANGE_CAP = 40;
/** Longest value kept per side. A longer one is clipped, never dropped. */
export const STYLE_VALUE_CAP = 200;
/** How deep a token may point at another token before resolution gives up. */
const RESOLVE_DEPTH = 4;

const STYLE_DIFF_EXT = [".css", ".scss", ".less"];

export interface StyleDiffInput {
  path: string;
  op: string;
  /** The file after the change. */
  content: string | null;
  /** The stored structured diff (`suggestion_files.diff`). */
  diff: unknown;
}

/** A profile token as the style profile stores it. Only `--` names resolve. */
export interface ProfileToken {
  name: string;
  value: string;
  scope?: string;
}

export function isStyleDiffFile(path: string): boolean {
  const lower = path.toLowerCase();
  return STYLE_DIFF_EXT.some((ext) => lower.endsWith(ext));
}

/** The light value of each `--` token. A dark-scoped value never wins over it. */
export function tokenMap(tokens: ProfileToken[] | null | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!Array.isArray(tokens)) return map;
  const isDark = (t: ProfileToken) => /dark/i.test(t.scope ?? "");
  for (const t of [...tokens].sort((a, b) => Number(isDark(a)) - Number(isDark(b)))) {
    if (typeof t?.name !== "string" || typeof t.value !== "string") continue;
    if (!t.name.startsWith("--") || map.has(t.name)) continue;
    map.set(t.name, t.value);
  }
  return map;
}

const VAR_REF = /var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,[^()]*(?:\([^()]*\)[^()]*)*)?\)/g;

/**
 * `value` with every var(--name) replaced from the profile, or undefined when
 * the value has no var() or any token in it is not in the profile.
 */
export function resolveTokens(value: string, tokens: Map<string, string>): string | undefined {
  if (!value.includes("var(")) return undefined;
  let current = value;
  for (let depth = 0; depth < RESOLVE_DEPTH && current.includes("var("); depth++) {
    let missing = false;
    current = current.replace(VAR_REF, (_m, name: string) => {
      const v = tokens.get(name);
      if (v === undefined) {
        missing = true;
        return _m;
      }
      return v;
    });
    if (missing) return undefined;
  }
  return current.includes("var(") ? undefined : current;
}

function clean(value: string): string {
  // eslint-disable-next-line no-control-regex
  const v = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return v.length > STYLE_VALUE_CAP ? `${v.slice(0, STYLE_VALUE_CAP)}…` : v;
}

interface Decl {
  selector: string;
  property: string;
  value: string;
}

/**
 * The selector a declaration sits under, outermost first: enclosing at-rules,
 * then the rule, with a nested rule's `&` replaced by its parent's selector.
 */
function selectorOf(node: Container | undefined): string {
  const chain: Array<ChildNode | Container> = [];
  let n: Container | Root | undefined = node;
  while (n && n.type !== "root") {
    chain.push(n);
    n = (n as { parent?: Container | Root }).parent;
  }
  const ats: string[] = [];
  let sel: string | null = null;
  for (const c of chain.reverse()) {
    if (c.type === "rule") {
      const s = clean((c as unknown as { selector: string }).selector);
      sel = sel === null ? s : s.includes("&") ? s.replace(/&/g, sel) : `${sel} ${s}`;
    } else if (c.type === "atrule") {
      const a = c as unknown as { name: string; params: string };
      ats.push(clean(`@${a.name} ${a.params}`));
    }
  }
  return [...ats, sel ?? ""].join(" ").trim();
}

/**
 * Sass and Less syntax postcss does NOT refuse but silently misreads: a `//`
 * line comment is folded into the next selector, and `#{...}` interpolation
 * reaches a selector or value verbatim. Such a file is reported as unreadable
 * rather than shown with invented selectors.
 */
const PREPROCESSOR_ONLY = [/(^|[\s;{}])\/\//m, /#\{/];

/** Every declaration, keyed by selector and property. The last one in a rule wins, as in the cascade. */
function readDecls(text: string, path: string): Map<string, Decl> | null {
  if (!/\.css$/i.test(path) && PREPROCESSOR_ONLY.some((re) => re.test(text))) return null;
  let root: Root;
  try {
    root = postcss.parse(text, { from: path });
  } catch {
    return null;
  }
  const map = new Map<string, Decl>();
  try {
    root.walkDecls((decl) => {
      const selector = selectorOf(decl.parent as Container | undefined);
      const property = clean(decl.prop);
      const value = clean(`${decl.value}${decl.important ? " !important" : ""}`);
      const key = `${selector}\u0000${property}`;
      map.delete(key);
      map.set(key, { selector, property, value });
    });
  } catch {
    return null;
  }
  return map;
}

const BACKGROUNDS = ["background-color", "background"];

function ruleColors(
  decls: Map<string, Decl>,
  selector: string,
  tokens: Map<string, string>,
): { fg: string | null; bg: string | null } {
  const plain = (v: string | undefined): string | null => {
    if (v === undefined) return null;
    const resolved = resolveTokens(v, tokens) ?? v;
    return isPlainColor(resolved) ? resolved : null;
  };
  const fg = plain(decls.get(`${selector}\u0000color`)?.value);
  let bg: string | null = null;
  for (const p of BACKGROUNDS) {
    const v = decls.get(`${selector}\u0000${p}`)?.value;
    if (v !== undefined) {
      bg = plain(v);
      break;
    }
  }
  return { fg, bg };
}

/** The changes in one stylesheet. Exported for its test. */
export function diffStylesheet(
  path: string,
  before: string,
  after: string,
  tokens: Map<string, string>,
): StyleChangeFile {
  const a = readDecls(before, path);
  const b = readDecls(after, path);
  if (!a || !b) return { path, changes: [], failed: true };

  const changes: StyleChange[] = [];
  const keys = [...b.keys(), ...[...a.keys()].filter((k) => !b.has(k))];
  for (const key of keys) {
    const was = a.get(key);
    const now = b.get(key);
    if (was && now && was.value === now.value) continue;
    const ref = (now ?? was)!;
    const change: StyleChange = {
      selector: ref.selector,
      property: ref.property,
      before: was?.value ?? null,
      after: now?.value ?? null,
    };
    const br = was ? resolveTokens(was.value, tokens) : undefined;
    const ar = now ? resolveTokens(now.value, tokens) : undefined;
    if (br !== undefined) change.beforeResolved = clean(br);
    if (ar !== undefined) change.afterResolved = clean(ar);
    changes.push(change);
  }

  // Contrast, one rule at a time. Attached to the rule's `color` change when
  // there is one, else to its background change.
  const touched = new Set(
    changes.filter((c) => c.property === "color" || BACKGROUNDS.includes(c.property)).map((c) => c.selector),
  );
  for (const selector of touched) {
    const pre = ruleColors(a, selector, tokens);
    const post = ruleColors(b, selector, tokens);
    const beforeRatio = pre.fg && pre.bg ? contrastRatio(pre.fg, pre.bg) : null;
    const afterRatio = post.fg && post.bg ? contrastRatio(post.fg, post.bg) : null;
    if (beforeRatio === null && afterRatio === null) continue;
    const host =
      changes.find((c) => c.selector === selector && c.property === "color") ??
      changes.find((c) => c.selector === selector && BACKGROUNDS.includes(c.property));
    if (host) host.contrast = { before: beforeRatio, after: afterRatio };
  }

  if (changes.length > STYLE_CHANGE_CAP) {
    return { path, changes: changes.slice(0, STYLE_CHANGE_CAP), truncated: true };
  }
  return { path, changes };
}

/**
 * Style changes for the stylesheets in a change set.
 *
 * `files` are the suggestion's files the Screens area claimed with the
 * `ui.styles` rule. A deleted stylesheet is skipped: its text is not stored,
 * and reading it back would need a Git call this step does not make.
 */
export function buildStyleChanges(files: StyleDiffInput[], profileTokens: ProfileToken[] | null): StyleChanges {
  try {
    const candidates = (Array.isArray(files) ? files : []).filter(
      (f) => f && typeof f.path === "string" && f.op !== "delete" && isStyleDiffFile(f.path),
    );
    if (candidates.length === 0) return { status: "none", files: [] };

    const tokens = tokenMap(profileTokens);
    const read = candidates.slice(0, STYLE_FILE_CAP).map((f): StyleChangeFile => {
      const before = rebuildBefore(f.op, f.diff);
      if (before === null || typeof f.content !== "string") return { path: f.path, changes: [], failed: true };
      try {
        return diffStylesheet(f.path, before, f.content, tokens);
      } catch {
        return { path: f.path, changes: [], failed: true };
      }
    });

    const shown = read.filter((f) => f.failed || f.changes.length > 0);
    const status: StyleChanges["status"] = read.some((f) => !f.failed && f.changes.length > 0)
      ? "ready"
      : read.some((f) => f.failed)
        ? "failed"
        : "none";
    const result: StyleChanges = { status, files: shown };
    if (candidates.length > STYLE_FILE_CAP) result.truncated = true;
    return result;
  } catch {
    return { status: "failed", files: [] };
  }
}
