// A repository's stack profile: THE one list of the values each field may hold.
//
// The detector (artifacts/api-server/src/stack/detector.ts), the API spec
// (lib/api-spec/openapi.yaml, with the validators and client generated from
// it) and the repository form (artifacts/dev-copilot/src/pages/repositories.tsx)
// all use exactly these values. services/stackValues.test.ts (api-server)
// fails the build when the spec and this file disagree.
//
// "unknown" is in every list so that a stored value this code does not know
// (written by an older or newer version) is shown as unknown instead of
// failing a route: `normalizeStackProfile` maps it there.

export const STACK_VALUES = {
  frontend: ["react", "angular", "vue", "none", "unknown"],
  backend: ["nodejs", "dotnet", "java-spring", "python", "go", "vista", "m", "unknown"],
  database: ["postgresql", "sqlserver", "oracle", "mysql", "sqlite", "unknown"],
  language: ["typescript", "javascript", "csharp", "java", "python", "go", "m", "unknown"],
  testFramework: ["jest", "jasmine", "xunit", "nunit", "mstest", "junit", "pytest", "m-unit", "none", "unknown"],
  packageManager: ["npm", "yarn", "maven", "gradle", "nuget", "pip", "go", "none", "unknown"],
} as const;

export type StackField = keyof typeof STACK_VALUES;
export const STACK_FIELDS = Object.keys(STACK_VALUES) as StackField[];

export type StackProfile = { [K in StackField]: (typeof STACK_VALUES)[K][number] };

/** What the form and the repository page call each value. */
export const STACK_LABELS: Record<string, string> = {
  react: "React",
  angular: "Angular",
  vue: "Vue",
  none: "None",
  unknown: "Unknown",
  nodejs: "Node.js",
  dotnet: ".NET",
  "java-spring": "Java Spring",
  python: "Python",
  go: "Go",
  vista: "VistA",
  m: "M (MUMPS)",
  postgresql: "PostgreSQL",
  sqlserver: "SQL Server",
  oracle: "Oracle",
  mysql: "MySQL",
  sqlite: "SQLite",
  typescript: "TypeScript",
  javascript: "JavaScript",
  csharp: "C#",
  java: "Java",
  jest: "Jest",
  jasmine: "Jasmine",
  xunit: "xUnit",
  nunit: "NUnit",
  mstest: "MSTest",
  junit: "JUnit",
  pytest: "pytest",
  "m-unit": "M-Unit",
  npm: "npm",
  yarn: "yarn",
  maven: "maven",
  gradle: "gradle",
  nuget: "nuget",
  pip: "pip",
};

export function stackLabel(value: string | null | undefined): string {
  if (!value) return "Unknown";
  return STACK_LABELS[value] ?? "Unknown";
}

export function isStackValue<K extends StackField>(field: K, value: unknown): value is StackProfile[K] {
  return typeof value === "string" && (STACK_VALUES[field] as readonly string[]).includes(value);
}

/**
 * A stored profile in the shape the API sends: every known value kept, a
 * value this code does not know (or a missing one) read as "unknown", other
 * keys (such as the dependency inventory's `versions`) left as they are.
 * Anything that is not an object reads as null. Never throws.
 */
export function normalizeStackProfile(raw: unknown): (StackProfile & Record<string, unknown>) | null {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = { ...src };
  for (const field of STACK_FIELDS) {
    out[field] = isStackValue(field, src[field]) ? src[field] : "unknown";
  }
  return out as StackProfile & Record<string, unknown>;
}

/** Is this an M (MUMPS) repository? Read from the stored profile's language. */
export function isMProfile(profile: unknown): boolean {
  return (profile as { language?: unknown } | null | undefined)?.language === "m";
}

/**
 * The stack line shown for an M repository (M-3e): "VistA · M" for a VistA
 * layout, else "M". Never the detector's "unknown" fields.
 */
export function mStackLabel(profile: unknown): string {
  return (profile as { backend?: unknown } | null | undefined)?.backend === "vista" ? "VistA · M" : "M";
}

/**
 * A test framework's name, or null when there is none to name. "none",
 * "unknown", an empty string and anything that is not a string all mean no
 * framework: a prompt must never be told to write tests "using none".
 */
export function testFrameworkName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (v === "" || v.toLowerCase() === "none" || v.toLowerCase() === "unknown") return null;
  return v;
}
