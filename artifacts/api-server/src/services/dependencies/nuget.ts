import {
  asObject,
  attributes,
  childText,
  elements,
  EntryCollector,
  failed,
  finish,
  isPlainVersion,
  parseJsonObject,
  runtime,
  stripXmlComments,
} from "./common.js";
import type { ParseResult, RuntimeHint } from "./types.js";

/**
 * NuGet: .csproj (and .fsproj, .vbproj) PackageReference, Directory.Packages.props
 * and packages.lock.json.
 *
 * A NuGet version in a project file is a MINIMUM ("1.2.3" means >= 1.2.3), so
 * it is stored as written with `exact: false`. Only the exact-match form
 * "[1.2.3]" and the lockfile's resolved version are exact. Nothing in MSBuild
 * is evaluated: a `$(Property)` is looked up in the same file's
 * PropertyGroups and is otherwise unresolved.
 */

/** Simple properties from every PropertyGroup in the file. */
function properties(xml: string): Map<string, string> {
  const props = new Map<string, string>();
  for (const group of elements(xml, "PropertyGroup")) {
    const re = /<([A-Za-z_][\w.-]*)(?:\s[^>]*)?>([^<]*)<\/\1\s*>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(group.body)) !== null) {
      if (!props.has(m[1].toLowerCase())) props.set(m[1].toLowerCase(), m[2].trim());
    }
  }
  return props;
}

/** "$(Name)" from the same file, one level only; null when not resolvable. */
function resolveProperty(value: string, props: Map<string, string>): string | null {
  if (!value.includes("$(")) return value;
  const out = value.replace(/\$\(([\w.-]+)\)/g, (_, n: string) => props.get(n.toLowerCase()) ?? "\u0000");
  return out.includes("\u0000") || out.includes("$(") ? null : out;
}

/** Exact only for "[1.2.3]"; anything else is a minimum or a range, kept as written. */
function nugetVersion(v: string): { version: string; exact: boolean } {
  const m = /^\[\s*([^,\]\s]+)\s*\]$/.exec(v);
  if (m && isPlainVersion(m[1])) return { version: m[1], exact: true };
  return { version: v, exact: false };
}

function targetFrameworks(props: Map<string, string>, path: string): RuntimeHint[] {
  const raw = props.get("targetframework") ?? props.get("targetframeworks") ?? "";
  const out: RuntimeHint[] = [];
  for (const tfm of raw.split(";").map((s) => s.trim()).filter(Boolean)) {
    if (tfm.includes("$(")) continue;
    const r = runtime("dotnet", tfm, true, path);
    if (r) out.push(r);
  }
  return out;
}

/** A project file's PackageReference items. */
export function parseProjectFile(text: string, path: string): ParseResult {
  const xml = stripXmlComments(text);
  if (!/<Project[\s>]/.test(xml)) return failed();
  const props = properties(xml);
  const c = new EntryCollector();
  let unresolved = 0;
  let versionless = 0;
  const declared: string[] = [];
  for (const el of elements(xml, "PackageReference")) {
    const attrs = attributes(el.open);
    const name = attrs.get("include");
    if (!name) continue; // an Update item changes another item; it declares nothing
    declared.push(name);
    const raw = attrs.get("versionoverride") ?? attrs.get("version") ?? childText(el.body, "Version") ?? childText(el.body, "VersionOverride");
    if (raw == null || raw === "") {
      versionless++;
      continue;
    }
    const resolved = resolveProperty(raw, props);
    if (resolved == null) {
      unresolved++;
      continue;
    }
    c.add({ ecosystem: "NuGet", name, ...nugetVersion(resolved), line: el.line, direct: true });
  }
  return finish(c, { unresolved, versionless, declared, runtimes: targetFrameworks(props, path) });
}

/** Directory.Packages.props: central package versions. */
export function parsePackagesProps(text: string): ParseResult {
  const xml = stripXmlComments(text);
  if (!/<Project[\s>]/.test(xml)) return failed();
  const props = properties(xml);
  const c = new EntryCollector();
  let unresolved = 0;
  for (const tag of ["PackageVersion", "GlobalPackageReference"]) {
    for (const el of elements(xml, tag)) {
      const attrs = attributes(el.open);
      const name = attrs.get("include");
      const raw = attrs.get("version") ?? childText(el.body, "Version");
      if (!name) continue;
      const resolved = raw ? resolveProperty(raw, props) : null;
      if (resolved == null) {
        unresolved++;
        continue;
      }
      c.add({ ecosystem: "NuGet", name, ...nugetVersion(resolved), line: el.line, direct: true });
    }
  }
  return finish(c, { unresolved });
}

/** packages.lock.json: resolved versions per target framework. */
export function parseNugetLock(text: string): ParseResult {
  const obj = parseJsonObject(text);
  const byTfm = asObject(obj?.dependencies);
  if (!obj || !byTfm) return failed();
  const c = new EntryCollector();
  for (const tfm of Object.values(byTfm)) {
    for (const [name, raw] of Object.entries(asObject(tfm) ?? {})) {
      const e = asObject(raw);
      if (!e || e.type === "Project") continue;
      if (typeof e.resolved !== "string" || !isPlainVersion(e.resolved)) continue;
      c.add({ ecosystem: "NuGet", name, version: e.resolved, exact: true, direct: e.type === "Direct" });
    }
  }
  return finish(c);
}
