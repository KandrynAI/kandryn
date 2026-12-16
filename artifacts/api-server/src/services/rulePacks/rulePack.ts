/**
 * The security rule packs (SD-2): THE one place the generators and the Aegis
 * scanner learn the rules. Rule wording lives only in the pack files
 * (./packs/*.json); this module validates them, chooses which apply, and
 * renders them. `rulePack.guard.test.ts` fails the build when rule wording
 * appears anywhere else.
 *
 * A pack is data with a version. The core pack applies to every language;
 * a language pack applies when the project's stack language is its
 * `language` or a changed file ends in one of its `extensions`. An unknown
 * language gets the core pack alone, never an error.
 */
import { z } from "zod/v4";
import type { OwaspCategory } from "../../../../../shared/types/aegisResult.js";
import { readPackFiles, type PackFile } from "./packSource.js";

/** The ten 2021 categories exactly as findings store them. */
const OWASP_2021: readonly Exclude<OwaspCategory, "Other">[] = [
  "A01:Broken Access Control",
  "A02:Cryptographic Failures",
  "A03:Injection",
  "A04:Insecure Design",
  "A05:Security Misconfiguration",
  "A06:Vulnerable Components",
  "A07:Authentication Failures",
  "A08:Data Integrity Failures",
  "A09:Logging Failures",
  "A10:SSRF",
];

const oneLine = (s: string) => !/[\r\n]/.test(s);

const RuleSchema = z
  .object({
    id: z.string().regex(/^[A-Z][A-Z0-9]*-\d{2,}$/),
    title: z.string().min(1).refine(oneLine),
    cwe: z.array(z.string().regex(/^CWE-\d+$/)),
    owasp2021: z.array(z.enum(OWASP_2021 as unknown as [string, ...string[]])).min(1),
    owasp2025: z.array(z.string().min(1)),
    severity: z.string().min(1).refine(oneLine),
    languages: z.array(z.string().min(1)).min(1),
    umbrella: z.boolean().optional(),
    generator: z.string().min(1).refine(oneLine),
    scanner: z.string().min(1).refine(oneLine),
  })
  .strict();

const PackSchema = z
  .object({
    pack: z.string().regex(/^[a-z][a-z0-9_-]*$/),
    version: z.string().regex(/^\d{4}\.\d{1,2}\.\d+$/),
    /** "*" for the core pack; otherwise a stack language name (stack/detector.ts). */
    language: z.string().regex(/^(\*|[a-z][a-z0-9_+-]*)$/),
    extensions: z.array(z.string().regex(/^\.[a-z0-9]+$/)),
    owasp2025Source: z
      .object({ url: z.string(), requestedUrl: z.string(), fetchedOn: z.string(), note: z.string() })
      .strict()
      .optional(),
    owasp2021To2025: z.record(z.string(), z.string()).optional(),
    generatorBlock: z
      .object({ heading: z.string().min(1), intro: z.string().min(1), closing: z.array(z.string().min(1)) })
      .strict()
      .optional(),
    rules: z.array(RuleSchema),
  })
  .strict();

export type SecurityRule = z.infer<typeof RuleSchema>;
export type RulePack = z.infer<typeof PackSchema>;

export interface RuleSet {
  /** The core pack's version, and each language pack's, e.g. "core@2026.12.1". */
  version: string;
  core: RulePack & { owasp2021To2025: Record<string, string>; generatorBlock: NonNullable<RulePack["generatorBlock"]> };
  /** Language packs, ordered by language name. */
  languages: RulePack[];
}

/**
 * Parse and check a set of pack files. Throws on anything malformed, so a bad
 * pack fails the tests and the bundle build rather than reaching a prompt.
 */
export function loadRulePacks(files: PackFile[]): RuleSet {
  const packs = files.map((f) => {
    const parsed = PackSchema.safeParse(JSON.parse(f.text));
    if (!parsed.success) throw new Error(`rule pack ${f.name} is not valid: ${parsed.error.message}`);
    return parsed.data;
  });
  const cores = packs.filter((p) => p.language === "*");
  if (cores.length !== 1) throw new Error(`expected exactly one core pack, found ${cores.length}`);
  const core = cores[0];
  if (!core.owasp2021To2025 || !core.generatorBlock || !core.owasp2025Source) {
    throw new Error("the core pack must carry owasp2021To2025, owasp2025Source and generatorBlock");
  }
  const table = core.owasp2021To2025;
  for (const k of Object.keys(table)) {
    if (!OWASP_2021.includes(k as (typeof OWASP_2021)[number])) throw new Error(`unknown 2021 category ${k}`);
  }
  const known2025 = new Set(Object.values(table));
  const ids = new Set<string>();
  const langs = new Set<string>();
  for (const p of packs) {
    if (p !== core) {
      if (p.owasp2021To2025 || p.generatorBlock || p.owasp2025Source) {
        throw new Error(`language pack ${p.pack} may not carry core-only fields`);
      }
      if (langs.has(p.language)) throw new Error(`two packs for language ${p.language}`);
      langs.add(p.language);
    }
    for (const r of p.rules) {
      if (ids.has(r.id)) throw new Error(`rule id ${r.id} appears twice`);
      ids.add(r.id);
      for (const c of r.owasp2025) {
        if (known2025.size > 0 && !known2025.has(c)) throw new Error(`rule ${r.id}: unknown 2025 category ${c}`);
      }
      const want = p === core ? "*" : p.language;
      if (!r.languages.every((l) => l === want)) {
        throw new Error(`rule ${r.id}: languages must be ["${want}"] in pack ${p.pack}`);
      }
    }
  }
  const languages = packs.filter((p) => p !== core).sort((a, b) => a.language.localeCompare(b.language));
  return {
    version: [core, ...languages].map((p) => `${p.pack}@${p.version}`).join(" "),
    core: core as RuleSet["core"],
    languages,
  };
}

let active: RuleSet | null = null;

/** The shipped packs, read once per instance. */
export function activeRuleSet(): RuleSet {
  if (!active) active = loadRulePacks(readPackFiles());
  return active;
}

/** What decides which language packs apply. Both parts are optional. */
export interface RuleSelection {
  /** The project's detected stack language (`stack_profile.language`). */
  stackLanguage?: string | null;
  /** Paths of the files involved: the planned files, or the file being scanned. */
  paths?: readonly string[];
}

function extensionOf(path: string): string {
  const name = path.split("/").pop() ?? path;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

/** The language packs that apply. Anything unrecognised selects none. */
export function selectLanguagePacks(set: RuleSet, sel: RuleSelection = {}): RulePack[] {
  const lang = sel.stackLanguage?.trim().toLowerCase() ?? "";
  const exts = new Set((sel.paths ?? []).map(extensionOf).filter(Boolean));
  return set.languages.filter((p) => p.language === lang || p.extensions.some((e) => exts.has(e)));
}

/** Core rules first, in file order, then each applying language pack's. */
export function selectRules(set: RuleSet, sel: RuleSelection = {}): SecurityRule[] {
  return [...set.core.rules, ...selectLanguagePacks(set, sel).flatMap((p) => p.rules)];
}

/** The ids a scanner reply may cite for this selection. */
export function ruleIdsFor(set: RuleSet, sel: RuleSelection = {}): ReadonlySet<string> {
  return new Set(selectRules(set, sel).map((r) => r.id));
}

/**
 * The scanner's checklist: one line per rule, each with its id in brackets so
 * a finding can cite it. The text after the id is the rule's scanner line,
 * unchanged.
 */
export function scannerChecklist(set: RuleSet = activeRuleSet(), sel: RuleSelection = {}): string {
  return selectRules(set, sel)
    .map((r) => `- [${r.id}] ${r.scanner}`)
    .join("\n");
}

/** The heading the generation prompts carry the block under. */
export function securityRulesHeading(set: RuleSet = activeRuleSet()): string {
  return set.core.generatorBlock.heading;
}

/**
 * The generation prompts' block: heading, one framing line, each rule's
 * generator line, then the core pack's closing lines. With the core pack alone
 * it is byte-for-byte the SEC-2 block.
 */
export function buildSecurityRulesBlock(set: RuleSet = activeRuleSet(), sel: RuleSelection = {}): string {
  const b = set.core.generatorBlock;
  return [
    b.heading,
    b.intro,
    ...selectRules(set, sel).map((r) => `- ${r.generator}`),
    ...b.closing.map((l) => `- ${l}`),
  ].join("\n");
}

/** A finding's 2025 category, read from its 2021 one. Undefined for "Other" or anything unknown. */
export function owasp2025For(owasp2021: string, set: RuleSet = activeRuleSet()): string | undefined {
  return Object.prototype.hasOwnProperty.call(set.core.owasp2021To2025, owasp2021)
    ? set.core.owasp2021To2025[owasp2021]
    : undefined;
}

/**
 * The id a scanner reply cited, if it names a rule that was in its checklist.
 * Anything else (missing, not a string, unknown, a rule it was not shown)
 * gives no id. The finding itself is always kept, at its own severity.
 */
export function citedRuleId(raw: unknown, allowed: ReadonlySet<string>): string | undefined {
  if (typeof raw !== "string") return undefined;
  const id = raw.trim().replace(/^\[|\]$/g, "").toUpperCase();
  return allowed.has(id) ? id : undefined;
}
