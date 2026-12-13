import { LIMITS, type DepEntry, type ManifestReason, type ParseResult, type RuntimeHint } from "./types.js";

/** A plain version with nothing range-like about it: 1, 1.2, 1.2.3, 1.2.3-rc.1+b, v1.2.3. */
const PLAIN_VERSION = /^v?\d+(\.\d+){0,3}([-+][0-9A-Za-z.+_-]*)?$/;

export function isPlainVersion(v: string): boolean {
  return PLAIN_VERSION.test(v);
}

/** Control characters and whitespace have no place in a name or version. */
const SAFE_TEXT = /^[^\s\u0000-\u001f\u007f<>"'`]+$/;

/** A value fit to store: bounded and free of control characters. */
export function cleanName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const n = name.trim();
  if (n.length === 0 || n.length > LIMITS.nameChars || !SAFE_TEXT.test(n)) return null;
  return n;
}

/** A version or a range. Ranges may contain spaces (">=1 <2"), so only control characters are refused. */
export function cleanVersion(version: unknown): string | null {
  if (typeof version !== "string") return null;
  const v = version.trim();
  if (v.length === 0 || v.length > LIMITS.versionChars || /[\u0000-\u001f\u007f`]/.test(v)) return null;
  return v;
}

/** Collects entries for one file, deduplicating and applying the cap. */
export class EntryCollector {
  private readonly seen = new Map<string, DepEntry>();
  overCap = 0;
  invalid = 0;

  add(e: { ecosystem: DepEntry["ecosystem"]; name: unknown; version: unknown; exact: boolean; line?: number | null; direct?: boolean | null }): void {
    const name = cleanName(e.name);
    const version = cleanVersion(e.version);
    if (!name || !version) {
      this.invalid++;
      return;
    }
    const key = `${e.ecosystem}\u0000${name}\u0000${version}`;
    const prior = this.seen.get(key);
    if (prior) {
      // The same package at the same version twice (nested copies): direct wins.
      if (e.direct === true) prior.direct = true;
      return;
    }
    if (this.seen.size >= LIMITS.entriesPerManifest) {
      this.overCap++;
      return;
    }
    this.seen.set(key, { ecosystem: e.ecosystem, name, version, exact: e.exact, line: e.line ?? null, direct: e.direct ?? null });
  }

  get entries(): DepEntry[] {
    return [...this.seen.values()];
  }
}

/** The finished result: partial when anything was over the cap or unresolved. */
export function finish(
  c: EntryCollector,
  extra: Partial<Omit<ParseResult, "entries" | "overCap" | "status" | "reason">> & { unresolved?: number } = {},
): ParseResult {
  const unresolved = (extra.unresolved ?? 0) + c.invalid;
  const status = c.overCap > 0 || unresolved > 0 ? "partial" : "read";
  const reason: ManifestReason | null = c.overCap > 0 ? "over_cap" : unresolved > 0 ? "unresolved" : null;
  return { runtimes: [], ...extra, status, reason, entries: c.entries, overCap: c.overCap, unresolved };
}

export function failed(reason: ManifestReason = "parse_failed"): ParseResult {
  return { status: "failed", reason, entries: [], overCap: 0, unresolved: 0, runtimes: [] };
}

/** JSON.parse that never throws and only returns an object. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function asObject(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export function runtime(name: RuntimeHint["name"], version: unknown, exact: boolean, source: string): RuntimeHint | null {
  const v = cleanVersion(version);
  if (!v || v.length > 40) return null;
  return { name, version: v, exact, source };
}

// ---------------------------------------------------------------------------
// A minimal XML reader for .csproj, Directory.Packages.props and pom.xml.
// Regular expressions over text, never an XML parser with entity expansion:
// a DTD, an external entity or an include is just text here.
// ---------------------------------------------------------------------------

export function stripXmlComments(xml: string): string {
  return xml.replace(/<!--[\s\S]*?-->/g, "");
}

/** Decode the five predefined entities and numeric references; nothing else. */
export function xmlText(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, h: string) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d{1,7});/g, (_, d: string) => safeChar(parseInt(d, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

function safeChar(code: number): string {
  return code > 31 && code < 0x110000 && code !== 127 ? String.fromCodePoint(code) : "";
}

/** The text of the first <tag>…</tag> directly inside `xml`, or null. */
export function childText(xml: string, tag: string): string | null {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*(?:<!\\[CDATA\\[[\\s\\S]*?\\]\\]>[^<]*)*)</${tag}>`).exec(xml);
  return m ? xmlText(m[1]) : null;
}

/** Attributes of an element's opening tag, names case-insensitive. */
export function attributes(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /([A-Za-z_][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag)) !== null) out.set(m[1].toLowerCase(), xmlText(m[3] ?? m[4] ?? ""));
  return out;
}

/** Every element `tag` with its opening tag, body (empty for self-closing) and line. */
export function elements(xml: string, tag: string): Array<{ open: string; body: string; line: number }> {
  const out: Array<{ open: string; body: string; line: number }> = [];
  const re = new RegExp(`<${tag}(\\s[^>]*?)?(/>|>([\\s\\S]*?)</${tag}\\s*>)`, "g");
  const lineOf = lineIndex(xml);
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push({ open: m[1] ?? "", body: m[3] ?? "", line: lineOf(m.index) });
  }
  return out;
}

/** Remove every <tag>…</tag> block (tags that do not nest inside themselves). */
export function removeBlocks(xml: string, tag: string): string {
  return xml.replace(new RegExp(`<${tag}(\\s[^>]*)?>[\\s\\S]*?</${tag}\\s*>`, "g"), (s) => s.replace(/[^\n]/g, " "));
}

/**
 * A lookup from offset to 1-based line, built once per file (a 10 MB file
 * with 20,000 elements cannot afford a scan per element). Removed blocks keep
 * their newlines, so lines stay true.
 */
export function lineIndex(text: string): (offset: number) => number {
  const starts: number[] = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}
