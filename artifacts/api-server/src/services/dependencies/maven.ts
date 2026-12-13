import { childText, elements, EntryCollector, failed, finish, isPlainVersion, removeBlocks, runtime, stripXmlComments } from "./common.js";
import { LIMITS, type ParseResult, type RuntimeHint } from "./types.js";

/**
 * pom.xml, direct dependencies only.
 *
 * A version is taken when it is a literal, a property defined in this same
 * file, or set by this file's own <dependencyManagement>. Anything that needs
 * the parent POM or an imported BOM is counted as unresolved, which makes the
 * manifest partial: nothing is fetched, and no version is guessed. Build
 * plugins' dependencies, profiles and reporting are left out (they are not
 * what the project ships with). The name is "groupId:artifactId", the form
 * advisories use.
 */

/** Plain properties from <properties>, plus the project's own coordinates. */
function properties(xml: string): Map<string, string> {
  const props = new Map<string, string>();
  for (const block of elements(xml, "properties")) {
    const re = /<([A-Za-z_][\w.-]*)(?:\s[^>]*)?>([^<]*)<\/\1\s*>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(block.body)) !== null) if (!props.has(m[1])) props.set(m[1], m[2].trim());
  }
  // The project's own version and groupId: what is left once every nested
  // block that also carries a <version> or <groupId> is removed.
  let top = xml;
  for (const tag of ["parent", "dependencyManagement", "dependencies", "build", "profiles", "reporting", "properties", "plugins"]) {
    top = removeBlocks(top, tag);
  }
  const version = childText(top, "version");
  const groupId = childText(top, "groupId");
  if (version) props.set("project.version", version);
  if (groupId) props.set("project.groupId", groupId);
  return props;
}

/** Substitute ${name} from this file only, a few levels deep; null when anything is left. */
function resolve(value: string | null, props: Map<string, string>): string | null {
  if (value == null) return null;
  let v = value;
  for (let depth = 0; depth < LIMITS.propertyDepth && v.includes("${"); depth++) {
    v = v.replace(/\$\{([\w.-]+)\}/g, (whole, n: string) => props.get(n) ?? props.get(n.replace(/^pom\./, "project.")) ?? whole);
  }
  return v.includes("${") || v === "" ? null : v;
}

export function parsePom(text: string, path: string): ParseResult {
  const raw = stripXmlComments(text);
  if (!/<project[\s>]/.test(raw)) return failed();
  const props = properties(raw);

  const parentBlock = elements(raw, "parent")[0];
  const parent = parentBlock
    ? {
        groupId: childText(parentBlock.body, "groupId") ?? "",
        artifactId: childText(parentBlock.body, "artifactId") ?? "",
        version: resolve(childText(parentBlock.body, "version"), props),
      }
    : undefined;

  // Versions this file manages itself. An imported BOM manages more, but
  // what it manages is in another file.
  const managed = new Map<string, string | null>();
  for (const dm of elements(raw, "dependencyManagement")) {
    for (const d of elements(dm.body, "dependency")) {
      const g = resolve(childText(d.body, "groupId"), props);
      const a = resolve(childText(d.body, "artifactId"), props);
      if (g && a) managed.set(`${g}:${a}`, resolve(childText(d.body, "version"), props));
    }
  }

  let body = raw;
  for (const tag of ["dependencyManagement", "build", "profiles", "reporting", "parent"]) body = removeBlocks(body, tag);

  const c = new EntryCollector();
  let unresolved = 0;
  const declared: string[] = [];
  for (const found of elements(body, "dependency")) {
    // An exclusion carries its own groupId and artifactId; they are not this dependency's.
    const d = { ...found, body: removeBlocks(found.body, "exclusions") };
    const scope = childText(d.body, "scope");
    if (scope === "system" || scope === "import") continue;
    const g = resolve(childText(d.body, "groupId"), props);
    const a = resolve(childText(d.body, "artifactId"), props);
    if (!g || !a) {
      unresolved++;
      continue;
    }
    const name = `${g}:${a}`;
    declared.push(name);
    const declaredVersion = childText(d.body, "version");
    const version = declaredVersion != null ? resolve(declaredVersion, props) : managed.get(name) ?? null;
    if (version == null) {
      unresolved++; // from a parent POM or an imported BOM
      continue;
    }
    // A bare version is the one Maven uses for a direct dependency; a range is not.
    const exact = isPlainVersion(version);
    c.add({ ecosystem: "Maven", name, version, exact, line: d.line, direct: true });
  }

  const runtimes: RuntimeHint[] = [];
  for (const key of ["java.version", "maven.compiler.release", "maven.compiler.source", "maven.compiler.target"]) {
    const v = resolve(props.get(key) ?? null, props);
    const r = v ? runtime("java", v, true, path) : null;
    if (r) {
      runtimes.push(r);
      break;
    }
  }
  return finish(c, { unresolved, declared, runtimes, parent });
}
