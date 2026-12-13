import type { FileRead } from "../fileRead.js";
import { cleanVersion } from "./common.js";
import { isUnsupported, type Discovery, type HintKind, type ManifestKind } from "./discover.js";
import { parseGoMod } from "./go.js";
import { parsePom } from "./maven.js";
import { parsePackageJson, parsePackageLock, parsePnpmLock } from "./npm.js";
import { parseNugetLock, parsePackagesProps, parseProjectFile } from "./nuget.js";
import { parsePipfileLock, parseRequirements, requiresPython } from "./python.js";
import {
  LIMITS,
  type DepEntry,
  type Ecosystem,
  type FrameworkVersion,
  type ManifestReason,
  type ParseResult,
  type RuntimeHint,
} from "./types.js";

export type { FrameworkVersion };

/**
 * Turning the files read from one repository into one snapshot (SD-1b). Pure:
 * the caller has already read every file, and passes what came back.
 *
 * Two rules decide everything here:
 *  - A file that could not be read or parsed is recorded as such and makes
 *    the snapshot partial. It is never read as "no dependencies".
 *  - When a lockfile and its manifest are both present, the lockfile gives the
 *    versions and the manifest only marks which are direct.
 */

export type ManifestParsed = "read" | "partial" | "unsupported" | "failed";

export interface ManifestOutcome {
  path: string;
  kind: ManifestKind;
  ecosystem: Ecosystem | null;
  parsed: ManifestParsed;
  /** Rows stored from this file (0 when a lockfile covers it). */
  entries: number;
  reason: ManifestReason | null;
  overCap?: number;
  unresolved?: number;
  /** The lockfile whose versions were used instead of this manifest's. */
  coveredBy?: string;
}

export interface Inventory {
  status: "ready" | "partial";
  manifests: ManifestOutcome[];
  entries: Array<DepEntry & { manifestPath: string }>;
  runtimes: RuntimeHint[];
  frameworks: FrameworkVersion[];
  /** Manifests beyond the per-repository cap, and entries beyond the per-snapshot cap. */
  manifestsOverCap: number;
  entriesOverCap: number;
}

const ECOSYSTEM: Partial<Record<ManifestKind, Ecosystem>> = {
  "package-lock": "npm",
  "pnpm-lock": "npm",
  "package.json": "npm",
  "yarn-lock": "npm",
  "bun-lock": "npm",
  project: "NuGet",
  "packages-props": "NuGet",
  "nuget-lock": "NuGet",
  "packages.config": "NuGet",
  "paket-lock": "NuGet",
  "go.mod": "Go",
  requirements: "PyPI",
  "pipfile-lock": "PyPI",
  pipfile: "PyPI",
  pyproject: "PyPI",
  "poetry-lock": "PyPI",
  "uv-lock": "PyPI",
  "pdm-lock": "PyPI",
  "setup.py": "PyPI",
  pom: "Maven",
  gradle: "Maven",
};

function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "." : path.slice(0, i);
}

/** a/b + ../c → a/c, "." as the root. Never escapes the repository. */
function joinDir(base: string, rel: string): string {
  const parts = base === "." ? [] : base.split("/");
  for (const seg of rel.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.length ? parts.join("/") : ".";
}

function isAncestorOrSelf(dir: string, of: string): boolean {
  return dir === "." || of === dir || of.startsWith(`${dir}/`);
}

/** Does a pyproject.toml declare dependencies (and so need a TOML parser)? Read as lines. */
function pyprojectDeclaresDependencies(text: string): boolean {
  let table = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      table = header[1].trim();
      if (/^(project\.optional-dependencies|dependency-groups|tool\.poetry(\.group\.[^.]+)?\.dependencies)$/.test(table)) return true;
      continue;
    }
    if (table === "project" && /^dependencies\s*=/.test(line)) return true;
  }
  return false;
}

function parseOne(kind: ManifestKind, text: string, path: string): ParseResult {
  try {
    switch (kind) {
      case "package-lock":
        return parsePackageLock(text);
      case "pnpm-lock":
        return parsePnpmLock(text);
      case "package.json":
        return parsePackageJson(text, path);
      case "project":
        return parseProjectFile(text, path);
      case "packages-props":
        return parsePackagesProps(text);
      case "nuget-lock":
        return parseNugetLock(text);
      case "go.mod":
        return parseGoMod(text, path);
      case "requirements":
        return parseRequirements(text);
      case "pipfile-lock":
        return parsePipfileLock(text, path);
      case "pom":
        return parsePom(text, path);
      default:
        return { status: "failed", reason: "manifest_unsupported", entries: [], overCap: 0, unresolved: 0, runtimes: [] };
    }
  } catch {
    // Parsers do not throw by design; this is the backstop that keeps one
    // malformed file from costing the rest of the snapshot.
    return { status: "failed", reason: "parse_failed", entries: [], overCap: 0, unresolved: 0, runtimes: [] };
  }
}

function hintRuntime(kind: HintKind, text: string, path: string): RuntimeHint | null {
  const first = text.split(/\r?\n/).map((l) => l.replace(/#.*$/, "").trim()).find((l) => l !== "") ?? "";
  const value = kind === "runtime.txt" ? first.replace(/^python-/i, "") : first.replace(/^v(?=\d)/, "");
  if (!/^\d+(\.\d+)*$/.test(value)) return null; // "lts/hydrogen", "system" and the like are not versions
  const v = cleanVersion(value);
  if (!v) return null;
  const name = kind === "nvmrc" || kind === "node-version" ? "node" : "python";
  return { name, version: v, exact: /^\d+\.\d+\.\d+$/.test(v), source: path };
}

const FRAMEWORKS: Array<{ name: FrameworkVersion["name"]; ecosystem: Ecosystem; match: (n: string) => boolean }> = [
  { name: "react", ecosystem: "npm", match: (n) => n === "react" },
  { name: "angular", ecosystem: "npm", match: (n) => n === "@angular/core" },
  { name: "vue", ecosystem: "npm", match: (n) => n === "vue" },
  { name: "next", ecosystem: "npm", match: (n) => n === "next" },
  { name: "express", ecosystem: "npm", match: (n) => n === "express" },
  { name: "aspnetcore", ecosystem: "NuGet", match: (n) => n.toLowerCase().startsWith("microsoft.aspnetcore.") },
  { name: "spring-boot", ecosystem: "Maven", match: (n) => n.startsWith("org.springframework.boot:") },
  { name: "django", ecosystem: "PyPI", match: (n) => n === "django" },
  { name: "flask", ecosystem: "PyPI", match: (n) => n === "flask" },
];

/** At most this many versions per framework (a monorepo can carry several). */
const VERSIONS_PER_FRAMEWORK = 5;

function frameworks(
  entries: Array<DepEntry & { manifestPath: string }>,
  parents: Array<{ path: string; parent: NonNullable<ParseResult["parent"]> }>,
): FrameworkVersion[] {
  const out: FrameworkVersion[] = [];
  for (const fw of FRAMEWORKS) {
    const found: FrameworkVersion[] = [];
    if (fw.name === "spring-boot") {
      // Spring Boot's version is usually the parent's, and its starters carry none.
      for (const { path, parent } of parents) {
        if (parent.groupId === "org.springframework.boot" && parent.version) {
          found.push({ name: fw.name, version: parent.version, exact: !/[[\](),]/.test(parent.version), source: path });
        }
      }
    }
    // Direct and exact first: what the project itself chose.
    const candidates = entries
      .filter((e) => e.ecosystem === fw.ecosystem && fw.match(e.name))
      .sort((a, b) => Number(b.direct === true) - Number(a.direct === true) || Number(b.exact) - Number(a.exact));
    for (const e of candidates) found.push({ name: fw.name, version: e.version, exact: e.exact, source: e.manifestPath });
    const seen = new Set<string>();
    for (const f of found) {
      const key = `${f.version}\u0000${f.source}`;
      if (seen.has(key) || seen.size >= VERSIONS_PER_FRAMEWORK) continue;
      seen.add(key);
      out.push(f);
    }
  }
  return out;
}

export function buildInventory(
  discovery: Discovery,
  reads: Map<string, FileRead>,
): Inventory {
  const outcomes: ManifestOutcome[] = [];
  const parsed = new Map<string, ParseResult>();
  const runtimes: RuntimeHint[] = [];
  const parents: Array<{ path: string; parent: NonNullable<ParseResult["parent"]> }> = [];

  // 1. Read outcomes and parses, one per manifest.
  for (const { path, kind } of discovery.manifests) {
    const ecosystem = ECOSYSTEM[kind] ?? null;
    const read = reads.get(path);
    if (kind === "pyproject") {
      if (read?.ok) {
        const rp = requiresPython(read.content, path);
        if (rp) runtimes.push(rp);
        // Tool configuration only: not a dependency file at all.
        if (!pyprojectDeclaresDependencies(read.content)) continue;
        outcomes.push({ path, kind, ecosystem, parsed: "unsupported", entries: 0, reason: "manifest_unsupported" });
        continue;
      }
    } else if (isUnsupported(kind)) {
      outcomes.push({ path, kind, ecosystem, parsed: "unsupported", entries: 0, reason: "manifest_unsupported" });
      continue;
    }
    if (!read || !read.ok) {
      outcomes.push({ path, kind, ecosystem, parsed: "failed", entries: 0, reason: read && !read.ok ? read.reason : "read_failed" });
      continue;
    }
    const result = parseOne(kind, read.content, path);
    parsed.set(path, result);
    runtimes.push(...result.runtimes);
    if (result.parent) parents.push({ path, parent: result.parent });
    const outcome: ManifestOutcome = {
      path,
      kind,
      ecosystem,
      parsed: result.status === "failed" ? (result.reason === "manifest_unsupported" ? "unsupported" : "failed") : result.status,
      entries: 0,
      reason: result.reason,
    };
    if (result.overCap) outcome.overCap = result.overCap;
    if (result.unresolved) outcome.unresolved = result.unresolved;
    outcomes.push(outcome);
  }

  // 2. Coverage: which manifests a successfully parsed lockfile stands in for.
  const npmLocks = discovery.manifests.filter(
    (m) => (m.kind === "package-lock" || m.kind === "pnpm-lock") && parsed.get(m.path)?.status !== "failed" && parsed.has(m.path),
  );
  const npmCovered = new Map<string, string>(); // package.json dir → lockfile path
  for (const lock of npmLocks) {
    const base = dirOf(lock.path);
    for (const imp of parsed.get(lock.path)!.importerDirs ?? ["."]) {
      const dir = joinDir(base, imp);
      if (!npmCovered.has(dir)) npmCovered.set(dir, lock.path);
    }
  }
  const nugetLockDirs = new Map<string, string>();
  for (const m of discovery.manifests) {
    if (m.kind === "nuget-lock" && parsed.get(m.path) && parsed.get(m.path)!.status !== "failed") nugetLockDirs.set(dirOf(m.path), m.path);
  }
  const propsDirs = discovery.manifests
    .filter((m) => m.kind === "packages-props" && parsed.get(m.path) && parsed.get(m.path)!.status !== "failed")
    .map((m) => dirOf(m.path));
  const pipfileLockDirs = new Map<string, string>();
  for (const m of discovery.manifests) {
    if (m.kind === "pipfile-lock" && parsed.get(m.path) && parsed.get(m.path)!.status !== "failed") pipfileLockDirs.set(dirOf(m.path), m.path);
  }

  // A package-lock v1 does not say what is direct; its package.json does.
  const declaredByDir = new Map<string, Set<string>>();
  for (const m of discovery.manifests) {
    if (m.kind === "package.json" && parsed.has(m.path)) declaredByDir.set(dirOf(m.path), new Set(parsed.get(m.path)!.declared ?? []));
  }

  // 3. Entries, in manifest order, under the per-snapshot cap.
  const entries: Array<DepEntry & { manifestPath: string }> = [];
  let entriesOverCap = 0;
  for (const outcome of outcomes) {
    const result = parsed.get(outcome.path);
    if (!result || outcome.parsed === "failed" || outcome.parsed === "unsupported") continue;
    const dir = dirOf(outcome.path);

    let coveredBy: string | undefined;
    if (outcome.kind === "package.json") coveredBy = npmCovered.get(dir);
    if (outcome.kind === "project") coveredBy = nugetLockDirs.get(dir);
    if (coveredBy) {
      outcome.coveredBy = coveredBy;
      continue;
    }

    if (outcome.kind === "project" && (result.versionless ?? 0) > 0 && !propsDirs.some((d) => isAncestorOrSelf(d, dir))) {
      // A reference with no version and no central props file to supply one.
      outcome.unresolved = (outcome.unresolved ?? 0) + result.versionless!;
      outcome.parsed = "partial";
      outcome.reason ??= "unresolved";
    }

    const declared = outcome.kind === "package-lock" ? declaredByDir.get(dir) : undefined;
    for (const e of result.entries) {
      if (entries.length >= LIMITS.entriesPerSnapshot) {
        entriesOverCap++;
        outcome.overCap = (outcome.overCap ?? 0) + 1;
        outcome.parsed = "partial";
        outcome.reason = "over_cap";
        continue;
      }
      const direct = e.direct ?? (declared ? declared.has(e.name) : null);
      entries.push({ ...e, direct, manifestPath: outcome.path });
      outcome.entries++;
    }
  }

  // A Pipfile with its lock beside it is covered; alone it is unsupported.
  for (const outcome of outcomes) {
    if (outcome.kind === "pipfile") {
      const lock = pipfileLockDirs.get(dirOf(outcome.path));
      if (lock) {
        outcome.coveredBy = lock;
        outcome.reason = null;
      }
    }
  }

  // 4. Runtime hint files.
  for (const { path, kind } of discovery.hints) {
    const read = reads.get(path);
    if (read?.ok) {
      const r = hintRuntime(kind, read.content, path);
      if (r) runtimes.push(r);
    }
  }
  const runtimeSeen = new Set<string>();
  const runtimesOut = runtimes.filter((r) => {
    const key = `${r.name}\u0000${r.version}\u0000${r.source}`;
    if (runtimeSeen.has(key) || runtimeSeen.size >= LIMITS.runtimeHints) return false;
    runtimeSeen.add(key);
    return true;
  });

  const incomplete =
    discovery.manifestsOverCap > 0 ||
    entriesOverCap > 0 ||
    outcomes.some((o) => o.parsed === "failed" || o.parsed === "partial" || (o.parsed === "unsupported" && !o.coveredBy));

  return {
    status: incomplete ? "partial" : "ready",
    manifests: outcomes,
    entries,
    runtimes: runtimesOut,
    frameworks: frameworks(entries, parents),
    manifestsOverCap: discovery.manifestsOverCap,
    entriesOverCap,
  };
}
