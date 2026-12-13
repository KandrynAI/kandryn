/**
 * The dependency inventory's shapes (SD-1b).
 *
 * Everything in this folder is PURE and reads customer files as untrusted
 * TEXT: no parser executes, evaluates, imports or resolves anything, nothing
 * makes a network request, and no parser throws on bad input. A guard test
 * holds the first two.
 */

export type Ecosystem = "npm" | "NuGet" | "Maven" | "PyPI" | "Go";

export const ECOSYSTEMS: readonly Ecosystem[] = ["npm", "NuGet", "Maven", "PyPI", "Go"];

/** One dependency as read from one file. */
export interface DepEntry {
  ecosystem: Ecosystem;
  name: string;
  /** An exact version, or the range the manifest declared. Never a guess. */
  version: string;
  /** true only when the file states the version exactly (a lockfile, a pin). */
  exact: boolean;
  line: number | null;
  /** true = declared by the project, false = transitive, null = not known. */
  direct: boolean | null;
}

/** Why a file was not read completely. Codes only, never provider text. */
export type ManifestReason =
  | "not_found"
  | "too_large"
  | "read_failed"
  | "parse_failed"
  | "manifest_unsupported"
  | "unresolved"
  | "over_cap";

export interface RuntimeHint {
  name: "node" | "dotnet" | "go" | "python" | "java";
  version: string;
  /** false when the file states a range or a minimum (engines, requires-python). */
  exact: boolean;
  source: string;
}

export interface FrameworkVersion {
  name: "react" | "angular" | "vue" | "next" | "express" | "aspnetcore" | "spring-boot" | "django" | "flask";
  version: string;
  exact: boolean;
  source: string;
}

/**
 * `stack_profile.versions`: what the latest inventory read found. Optional on
 * every profile; a profile written before SD-1b has none.
 */
export interface StackVersions {
  runtimes: RuntimeHint[];
  frameworks: FrameworkVersion[];
  snapshotId: number;
  readAt: string;
}

/** What one parser returns. `entries` is already deduplicated and capped. */
export interface ParseResult {
  status: "read" | "partial" | "failed";
  reason: ManifestReason | null;
  entries: DepEntry[];
  /** Entries dropped over the per-manifest cap. */
  overCap: number;
  /** Declared dependencies whose version could not be resolved from this file. */
  unresolved: number;
  runtimes: RuntimeHint[];
  /** Directories (relative to the file's own) this lockfile covers, "." for itself. */
  importerDirs?: string[];
  /** Names a manifest declares, for marking a lockfile's entries direct. */
  declared?: string[];
  /** pom.xml: the parent, for reading the Spring Boot version. */
  parent?: { groupId: string; artifactId: string; version: string | null };
  /** csproj: references with no version, which Directory.Packages.props may supply. */
  versionless?: number;
}

/** Caps, all applied before anything is stored. */
export const LIMITS = {
  manifestsPerRepository: 50,
  entriesPerManifest: 20_000,
  /** Across a whole snapshot, so a monorepo cannot write a million rows. */
  entriesPerSnapshot: 100_000,
  nameChars: 214,
  versionChars: 128,
  runtimeHints: 20,
  /** Runtime hint files (.nvmrc and the like) read per repository. */
  hintFiles: 20,
  /** pom.xml property indirection followed before giving up. */
  propertyDepth: 5,
} as const;
