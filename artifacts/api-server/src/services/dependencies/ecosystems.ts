/**
 * The ONE list of ecosystems Kandryn checks for known vulnerabilities (SD-1c).
 *
 * Matching, the screen and the tests all read this list. Adding an
 * ecosystem is an entry here plus its file reader (SD-1b, `discover.ts`) and
 * its comparison rule (`versions/`), and nothing else. `ecosystems.test.ts`
 * fails when the inventory can produce an ecosystem that is missing here.
 */
import type { Ecosystem } from "./types.js";
import { ANY, type Compare, type Interval } from "./versions/interval.js";
import { mavenCompare, mavenDeclared, mavenValid } from "./versions/maven.js";
import { nugetCompare, nugetDeclared, nugetValid } from "./versions/nuget.js";
import { pep440Compare, pep440Declared, pep440Valid } from "./versions/pep440.js";
import { npmDeclared, semverCompare, semverValid } from "./versions/semver.js";

export interface EcosystemSpec {
  /** As the inventory stores it. */
  ecosystem: Ecosystem;
  /** As the vulnerability data names it (OSV's `affected[].package.ecosystem`). */
  dataName: string;
  /** What we call it on screen. */
  label: string;
  /** The files the inventory reads for it, as shown to a reader. */
  files: readonly string[];
  /** The OSV range types written in this ecosystem's own ordering. */
  rangeTypes: readonly string[];
  /** The version rule. null when either side cannot be read. */
  compare: Compare;
  valid: (version: string) => boolean;
  /** A declared range (not an exact version) as intervals; null when not understood. */
  declared: (text: string) => Interval[] | null;
  /** How the version rule is implemented, for the report and the claim ledger. */
  rule: string;
  /**
   * How a package name is compared. exact (npm, Maven, Go); lower (NuGet,
   * whose ids ignore case); pep503 (PyPI: lower case, runs of "-", "_" and
   * "." are one "-"). The match service's SQL uses the same rule,
   * through an index 0069 creates for each non-exact one.
   */
  nameKey: NameKey;
}

export type NameKey = "exact" | "lower" | "pep503";

export function normalizeName(key: NameKey, name: string): string {
  if (key === "exact") return name;
  if (key === "lower") return name.toLowerCase();
  return name.replace(/[-_.]+/g, "-").toLowerCase();
}

/** "*" (or nothing written) means any version, in every ecosystem. */
function withAny(read: (t: string) => Interval[] | null) {
  return (text: string): Interval[] | null => {
    const t = text.trim();
    return t === "*" || t === "" ? [ANY] : read(t);
  };
}

export const ECOSYSTEM_SPECS: readonly EcosystemSpec[] = [
  {
    ecosystem: "npm",
    nameKey: "exact",
    dataName: "npm",
    label: "npm",
    files: ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "package.json"],
    rangeTypes: ["SEMVER", "ECOSYSTEM"],
    compare: semverCompare(false),
    valid: semverValid(false),
    declared: withAny(npmDeclared),
    rule: "Semantic Versioning 2.0 (the semver package)",
  },
  {
    ecosystem: "NuGet",
    nameKey: "lower",
    dataName: "NuGet",
    label: "NuGet",
    files: ["packages.lock.json", "*.csproj", "*.fsproj", "*.vbproj", "Directory.Packages.props"],
    rangeTypes: ["ECOSYSTEM", "SEMVER"],
    compare: nugetCompare,
    valid: nugetValid,
    declared: withAny(nugetDeclared),
    rule: "NuGet: four numeric parts, then a case-insensitive prerelease",
  },
  {
    ecosystem: "Maven",
    nameKey: "exact",
    dataName: "Maven",
    label: "Maven",
    files: ["pom.xml"],
    rangeTypes: ["ECOSYSTEM"],
    compare: mavenCompare,
    valid: mavenValid,
    declared: withAny(mavenDeclared),
    rule: "Maven ComparableVersion ordering",
  },
  {
    ecosystem: "PyPI",
    nameKey: "pep503",
    dataName: "PyPI",
    label: "PyPI",
    files: ["requirements*.txt", "Pipfile.lock", "pyproject.toml"],
    rangeTypes: ["ECOSYSTEM"],
    compare: pep440Compare,
    valid: pep440Valid,
    declared: withAny(pep440Declared),
    rule: "PEP 440",
  },
  {
    ecosystem: "Go",
    nameKey: "exact",
    dataName: "Go",
    label: "Go",
    files: ["go.mod"],
    rangeTypes: ["SEMVER", "ECOSYSTEM"],
    compare: semverCompare(true),
    valid: semverValid(true),
    // go.mod states exact versions only; a range is never written there.
    declared: withAny(() => null),
    rule: "Semantic Versioning 2.0 with Go's leading v (the semver package)",
  },
];

const BY_NAME = new Map<string, EcosystemSpec>(ECOSYSTEM_SPECS.map((s) => [s.ecosystem, s]));

/** The spec for an inventory ecosystem, or null: such packages are "Not checked". */
export function ecosystemSpec(ecosystem: string): EcosystemSpec | null {
  return BY_NAME.get(ecosystem) ?? null;
}

export const CHECKED_ECOSYSTEMS: readonly string[] = ECOSYSTEM_SPECS.map((s) => s.ecosystem);
