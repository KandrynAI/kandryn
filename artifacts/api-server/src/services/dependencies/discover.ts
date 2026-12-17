import { EXCLUDED_PATH } from "../baselineScanCore.js";
import { neverReadPath } from "../../../../../shared/types/neverRead.js";
import { LIMITS } from "./types.js";

/**
 * Which files in a repository's tree the inventory reads (SD-1b).
 *
 * Only known manifest and lockfile names, matched on the basename, and never a
 * file whose name starts with ".env": the allowlist below cannot match one,
 * and `isForbidden` is checked again before every read. Paths come from the
 * tree already fetched; the baseline scan's excluded folders (node_modules,
 * vendor, dist, build and the like) are skipped.
 */

export type SupportedKind =
  | "package-lock"
  | "pnpm-lock"
  | "package.json"
  | "project"
  | "packages-props"
  | "nuget-lock"
  | "go.mod"
  | "requirements"
  | "pipfile-lock"
  | "pom";

/** In an ecosystem we read, in a format this PR does not parse. Recorded, never read. */
export type UnsupportedKind =
  | "yarn-lock"
  | "bun-lock"
  | "poetry-lock"
  | "uv-lock"
  | "pdm-lock"
  | "pipfile"
  | "setup.py"
  | "gradle"
  | "gemfile-lock"
  | "composer-lock"
  | "packages.config"
  | "paket-lock";

/** pyproject.toml is read for requires-python, and is a manifest only when it declares dependencies. */
export type ManifestKind = SupportedKind | UnsupportedKind | "pyproject";

export type HintKind = "nvmrc" | "node-version" | "python-version" | "runtime.txt";

const BY_NAME: Record<string, ManifestKind> = {
  "package-lock.json": "package-lock",
  "npm-shrinkwrap.json": "package-lock",
  "pnpm-lock.yaml": "pnpm-lock",
  "package.json": "package.json",
  "directory.packages.props": "packages-props",
  "packages.lock.json": "nuget-lock",
  "go.mod": "go.mod",
  "pipfile.lock": "pipfile-lock",
  "pom.xml": "pom",
  "pyproject.toml": "pyproject",
  "yarn.lock": "yarn-lock",
  "bun.lockb": "bun-lock",
  "bun.lock": "bun-lock",
  "poetry.lock": "poetry-lock",
  "uv.lock": "uv-lock",
  "pdm.lock": "pdm-lock",
  pipfile: "pipfile",
  "setup.py": "setup.py",
  "build.gradle": "gradle",
  "build.gradle.kts": "gradle",
  "gradle.lockfile": "gradle",
  "gemfile.lock": "gemfile-lock",
  "composer.lock": "composer-lock",
  "packages.config": "packages.config",
  "paket.lock": "paket-lock",
};

const HINTS: Record<string, HintKind> = {
  ".nvmrc": "nvmrc",
  ".node-version": "node-version",
  ".python-version": "python-version",
  "runtime.txt": "runtime.txt",
};

const UNSUPPORTED = new Set<ManifestKind>([
  "yarn-lock",
  "bun-lock",
  "poetry-lock",
  "uv-lock",
  "pdm-lock",
  "pipfile",
  "setup.py",
  "gradle",
  "gemfile-lock",
  "composer-lock",
  "packages.config",
  "paket-lock",
]);

export function isUnsupported(kind: ManifestKind): kind is UnsupportedKind {
  return UNSUPPORTED.has(kind);
}

function basename(path: string): string {
  return (path.split("/").pop() ?? path).toLowerCase();
}

/** A file the inventory must never request, whatever asked for it: the one never-read rule (M-0). */
export function isForbidden(path: string): boolean {
  return neverReadPath(path) !== null;
}

export function manifestKind(path: string): ManifestKind | null {
  if (isForbidden(path)) return null;
  const base = basename(path);
  if (BY_NAME[base]) return BY_NAME[base];
  if (/\.(cs|fs|vb)proj$/.test(base)) return "project";
  if (/^requirements([.-].+)?\.txt$/.test(base)) return "requirements";
  return null;
}

export function hintKind(path: string): HintKind | null {
  if (isForbidden(path)) return null;
  return HINTS[basename(path)] ?? null;
}

const depth = (p: string) => p.split("/").length;
const byDepthThenPath = (a: string, b: string) => depth(a) - depth(b) || (a < b ? -1 : a > b ? 1 : 0);

export interface Discovery {
  manifests: Array<{ path: string; kind: ManifestKind }>;
  hints: Array<{ path: string; kind: HintKind }>;
  /** Manifests found beyond LIMITS.manifestsPerRepository. */
  manifestsOverCap: number;
}

/** The files to read, shallowest first, capped. */
export function discover(treePaths: string[]): Discovery {
  const manifests: Array<{ path: string; kind: ManifestKind }> = [];
  const hints: Array<{ path: string; kind: HintKind }> = [];
  for (const path of [...treePaths].sort(byDepthThenPath)) {
    if (EXCLUDED_PATH.test(path) || isForbidden(path)) continue;
    const kind = manifestKind(path);
    if (kind) {
      manifests.push({ path, kind });
      continue;
    }
    const hint = hintKind(path);
    if (hint && hints.length < LIMITS.hintFiles) hints.push({ path, kind: hint });
  }
  const kept = manifests.slice(0, LIMITS.manifestsPerRepository);
  return { manifests: kept, hints, manifestsOverCap: manifests.length - kept.length };
}
