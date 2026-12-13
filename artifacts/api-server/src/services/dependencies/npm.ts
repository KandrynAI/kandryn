import { parseAllDocuments } from "yaml";
import { asObject, EntryCollector, failed, finish, isPlainVersion, parseJsonObject, runtime } from "./common.js";
import type { ParseResult } from "./types.js";

/**
 * npm's three formats: package-lock.json / npm-shrinkwrap.json (v1 to v3),
 * pnpm-lock.yaml (v6 and v9), and package.json on its own.
 *
 * Only registry packages are recorded. A git, file, link, workspace or URL
 * dependency has no registry version to match an advisory against, so it is
 * left out rather than stored with a version that is not one.
 */

const DEP_FIELDS = ["dependencies", "devDependencies", "optionalDependencies"] as const;

/** A resolved location that is not the registry. */
function nonRegistry(resolved: unknown): boolean {
  return typeof resolved === "string" && /^(git|file:|github:|gitlab:|bitbucket:|link:)/i.test(resolved);
}

function declaredNames(obj: Record<string, unknown> | null, withPeer: boolean): Set<string> {
  const names = new Set<string>();
  if (!obj) return names;
  const fields: string[] = [...DEP_FIELDS];
  if (withPeer) fields.push("peerDependencies");
  for (const f of fields) for (const n of Object.keys(asObject(obj[f]) ?? {})) names.add(n);
  return names;
}

/** package-lock.json and npm-shrinkwrap.json, lockfile versions 1, 2 and 3. */
export function parsePackageLock(text: string): ParseResult {
  const obj = parseJsonObject(text);
  if (!obj) return failed();
  const c = new EntryCollector();
  const packages = asObject(obj.packages);

  if (packages) {
    // v2 and v3. "" is the root project; a key with no node_modules segment is
    // a workspace member; everything else is an installed package.
    const declaredBy = new Map<string, Set<string>>();
    for (const [key, raw] of Object.entries(packages)) {
      if (!key.includes("node_modules/")) declaredBy.set(key, declaredNames(asObject(raw), true));
    }
    // Workspace members' dependencies are hoisted to the root node_modules, so
    // at the root a name declared by ANY importer is direct.
    const anyDeclared = new Set<string>();
    for (const names of declaredBy.values()) for (const n of names) anyDeclared.add(n);
    for (const [key, raw] of Object.entries(packages)) {
      const at = key.lastIndexOf("node_modules/");
      if (at === -1) continue;
      const entry = asObject(raw);
      if (!entry || entry.link === true || nonRegistry(entry.resolved)) continue;
      const version = entry.version;
      if (typeof version !== "string" || !isPlainVersion(version)) continue;
      const name = typeof entry.name === "string" ? entry.name : key.slice(at + "node_modules/".length);
      // Top level of the root or of a workspace member: "node_modules/x" or "packages/a/node_modules/x".
      const owner = at === 0 ? "" : key.slice(0, at - 1);
      const ownerDeclared = owner === "" ? anyDeclared : declaredBy.get(owner);
      const topLevel = ownerDeclared !== undefined && key.slice(at + "node_modules/".length) === name;
      c.add({ ecosystem: "npm", name, version, exact: true, direct: topLevel && ownerDeclared.has(name) });
    }
    const importerDirs = [...declaredBy.keys()].map((k) => (k === "" ? "." : k));
    return finish(c, { importerDirs });
  }

  const deps = asObject(obj.dependencies);
  if (!deps && obj.lockfileVersion == null) return failed();
  // v1: nested `dependencies`. The top level is everything hoisted, not only
  // what the project declared, so `direct` is left to the package.json.
  const stack: Array<Record<string, unknown>> = deps ? [deps] : [];
  let visited = 0;
  while (stack.length > 0 && visited < 500_000) {
    const level = stack.pop()!;
    for (const [key, raw] of Object.entries(level)) {
      visited++;
      const entry = asObject(raw);
      if (!entry) continue;
      let name = key;
      let version = entry.version;
      if (typeof version === "string" && version.startsWith("npm:")) {
        const spec = version.slice(4);
        const at = spec.lastIndexOf("@");
        if (at > 0) {
          name = spec.slice(0, at);
          version = spec.slice(at + 1);
        }
      }
      if (typeof version === "string" && isPlainVersion(version) && !nonRegistry(entry.resolved)) {
        c.add({ ecosystem: "npm", name, version, exact: true, direct: null });
      }
      const nested = asObject(entry.dependencies);
      if (nested) stack.push(nested);
    }
  }
  return finish(c, { importerDirs: ["."] });
}

/** Documents in one pnpm-lock.yaml. pnpm 10 and later write two. */
const PNPM_MAX_DOCUMENTS = 4;

/**
 * pnpm 10 and later put an environment lock first: pnpm's own binaries under
 * `configDependencies` and `packageManagerDependencies`, in a document of its
 * own. Those are the tool, not the project, so that document is skipped.
 */
function isPnpmEnvDocument(obj: Record<string, unknown>): boolean {
  const importers = asObject(obj.importers);
  if (!importers) return false;
  return Object.values(importers).every((raw) => {
    const imp = asObject(raw);
    return !!imp && DEP_FIELDS.every((f) => imp[f] === undefined);
  });
}

/** pnpm-lock.yaml, lockfile versions 6 and 9. */
export function parsePnpmLock(text: string): ParseResult {
  const docs: Record<string, unknown>[] = [];
  try {
    // failsafe: every scalar is a string, so nothing is coerced; aliases are
    // capped so a billion-laughs document cannot expand. yaml never runs code.
    const parsed = parseAllDocuments(text, { schema: "failsafe", merge: false, uniqueKeys: false, prettyErrors: false });
    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > PNPM_MAX_DOCUMENTS) return failed();
    for (const d of parsed) {
      if (d.errors.length > 0) return failed();
      const obj = asObject(d.toJS({ maxAliasCount: 100 }));
      if (obj && obj.lockfileVersion !== undefined) docs.push(obj);
    }
  } catch {
    return failed();
  }
  const obj = docs.find((d) => !isPnpmEnvDocument(d)) ?? docs[docs.length - 1];
  if (!obj) return failed();
  const major = Number.parseInt(String(obj.lockfileVersion ?? ""), 10);
  if (!Number.isFinite(major)) return failed();
  if (major < 6 || major > 9) return failed("manifest_unsupported");

  // Importers: the workspace members, or the top level for a single project.
  const importers = asObject(obj.importers) ?? { ".": obj };
  const direct = new Set<string>();
  const importerDirs: string[] = [];
  for (const [dir, raw] of Object.entries(importers)) {
    const imp = asObject(raw);
    if (!imp) continue;
    importerDirs.push(dir);
    for (const f of DEP_FIELDS) {
      for (const [name, spec] of Object.entries(asObject(imp[f]) ?? {})) {
        // v6+: { specifier, version }. The version may carry a peer suffix.
        const v = asObject(spec)?.version ?? spec;
        if (typeof v === "string") direct.add(`${name}@${v.split("(")[0]}`);
      }
    }
  }

  const c = new EntryCollector();
  for (const rawKey of Object.keys(asObject(obj.packages) ?? {})) {
    // v6: "/name@1.0.0(peer@2)"; v9: "name@1.0.0". Scoped names keep their "@".
    const key = rawKey.replace(/^\//, "").split("(")[0];
    const at = key.lastIndexOf("@");
    if (at <= 0) continue;
    const name = key.slice(0, at);
    const version = key.slice(at + 1);
    if (!isPlainVersion(version)) continue;
    c.add({ ecosystem: "npm", name, version, exact: true, direct: direct.has(`${name}@${version}`) });
  }
  return finish(c, { importerDirs });
}

/** A dependency spec that does not name a registry version. */
function nonRegistrySpec(spec: string): boolean {
  return (
    /^(file:|link:|workspace:|portal:|patch:|git|github:|gitlab:|bitbucket:|https?:|\.{1,2}\/|~\/|\/)/i.test(spec) ||
    /^[\w.-]+\/[\w.-]+(#.*)?$/.test(spec)
  );
}

/**
 * package.json on its own. Declared specs are stored as written: a range with
 * `exact: false`, a plain pin such as "1.2.3" as exact, because npm installs
 * a pinned top-level dependency at exactly that version.
 */
export function parsePackageJson(text: string, path: string): ParseResult {
  const obj = parseJsonObject(text);
  if (!obj) return failed();
  const c = new EntryCollector();
  const declared: string[] = [];
  for (const f of DEP_FIELDS) {
    for (const [rawName, rawSpec] of Object.entries(asObject(obj[f]) ?? {})) {
      if (typeof rawSpec !== "string") continue;
      let name = rawName;
      let spec = rawSpec.trim();
      if (spec.startsWith("npm:")) {
        const alias = spec.slice(4);
        const at = alias.lastIndexOf("@");
        if (at <= 0) continue;
        name = alias.slice(0, at);
        spec = alias.slice(at + 1);
      }
      if (spec === "" || nonRegistrySpec(spec)) continue;
      declared.push(name);
      const pin = spec.replace(/^=\s*/, "");
      const exact = isPlainVersion(pin) && !pin.startsWith("v");
      c.add({ ecosystem: "npm", name, version: exact ? pin : spec, exact, direct: true });
    }
  }
  const node = runtime("node", asObject(obj.engines)?.node, false, path);
  return finish(c, { declared, runtimes: node ? [{ ...node, exact: isPlainVersion(node.version) }] : [] });
}
