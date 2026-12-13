/**
 * The security rules a change is checked against, in ONE place (SEC-2).
 *
 * Pure: no database, no network. Two readers, one list:
 *
 *  - the Aegis scanner prompt renders `scanner` for each rule. That text was
 *    MOVED here from aegisService.ts word for word and must never be edited:
 *    a reworded checklist changes what the scanner reports, and scans must
 *    stay comparable with older scans and with the baseline scan. A fixture
 *    test pins the whole scanner prompt byte for byte.
 *  - the two generation prompts render `generator`: the same rule, worded for
 *    someone writing code. Every generator line maps to exactly one scanner
 *    line, so the agents are shown the list they will be checked against and
 *    nothing else.
 *
 * `owasp` records which OWASP Top 10 (2021) categories a rule covers, so a
 * test can prove the list and the `OwaspCategory` type agree. The last rule
 * names the whole Top 10 and is marked `umbrella`; the test checks that the
 * specific rules cover every category without it.
 */
import type { OwaspCategory } from "../../../../shared/types/aegisResult.js";

export interface SecurityRule {
  /** The scanner checklist line. Never edit. */
  scanner: string;
  /** The same rule for the generating agents, imperative. */
  generator: string;
  /** Categories this rule covers. */
  owasp: readonly Exclude<OwaspCategory, "Other">[];
  /** True for the rule that names the whole Top 10. */
  umbrella?: true;
}

export const SECURITY_RULES: readonly SecurityRule[] = [
  {
    scanner: "Injection vulnerabilities (SQL, NoSQL, command, LDAP, XPath)",
    generator: "Send input to SQL, NoSQL, shell, LDAP or XPath only as parameters.",
    owasp: ["A03:Injection"],
  },
  {
    scanner: "Authentication and authorisation flaws",
    generator: "Enforce authentication and authorisation on protected paths.",
    owasp: ["A01:Broken Access Control", "A07:Authentication Failures"],
  },
  {
    scanner: "Hardcoded secrets, API keys, or credentials",
    generator: "Load secrets, keys and credentials from configuration.",
    owasp: ["A07:Authentication Failures"],
  },
  {
    scanner: "Insecure data exposure or logging of sensitive values",
    generator: "Do not expose or log sensitive values.",
    owasp: ["A02:Cryptographic Failures", "A09:Logging Failures"],
  },
  {
    scanner: "Cryptographic weaknesses (weak algorithms, improper key handling)",
    generator: "Use strong, standard cryptography and protect keys.",
    owasp: ["A02:Cryptographic Failures"],
  },
  {
    scanner: "Input validation failures",
    generator: "Validate input type, length, format and range.",
    owasp: ["A03:Injection"],
  },
  {
    scanner: "Dependency on vulnerable patterns",
    generator: "Avoid known-unsafe patterns such as eval.",
    owasp: ["A06:Vulnerable Components"],
  },
  {
    scanner: "SSRF, XXE, or deserialization issues",
    generator: "Do not fetch input URLs, allow XML external entities or deserialize untrusted data.",
    owasp: ["A10:SSRF", "A05:Security Misconfiguration", "A08:Data Integrity Failures"],
  },
  {
    scanner: "Missing rate limiting on sensitive endpoints",
    generator: "Rate-limit sensitive endpoints such as login.",
    owasp: ["A04:Insecure Design"],
  },
  {
    scanner: "OWASP Top 10 (2021) categories",
    generator: "Avoid every OWASP Top 10 (2021) category.",
    owasp: [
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
    ],
    umbrella: true,
  },
];

/** The scanner's checklist, one "- " line per rule. */
export function scannerChecklist(): string {
  return SECURITY_RULES.map((r) => `- ${r.scanner}`).join("\n");
}

/** Heading of the generator block; also what the guard test looks for. */
export const SECURITY_RULES_HEADING = "## Security rules";

/**
 * The block both generation prompts carry, after the stack section and
 * before the task. Identical for both agents.
 */
export function buildSecurityRulesBlock(): string {
  return [
    SECURITY_RULES_HEADING,
    "Write code that does not violate these rules; they are the rules this change will be checked against.",
    ...SECURITY_RULES.map((r) => `- ${r.generator}`),
    "- Do not weaken an existing check, validation, escaping or authorization step in the file you are editing unless the work item asks for exactly that.",
    "- Never put a secret, key, token or password in code.",
  ].join("\n");
}
