/**
 * The secrets check (SD-2): a pattern check, with no model call, over the
 * lines a change ADDS. Pure, so it can be tested without a database.
 *
 * What it never does, by construction:
 * - read a never-read file (M-0), ".env*" among them: the caller drops those
 *   paths before any content is loaded, and shared/types/neverRead.ts is the
 *   one rule;
 * - look at a whole file: only added lines, from the stored diff (a created
 *   file's lines are all added);
 * - keep, return or log what it matched. A result is the file, the line and
 *   the kind of secret. The matched text, any part of it and any hash of it
 *   go out of scope inside `scanLine`.
 *
 * It decides nothing: results sit beside the security scan, never in its gate,
 * counts or Scan again (dependencyGate.guard.test.ts holds that).
 *
 * The patterns are Kandryn's own, written for well-known formats only. A
 * pattern match is "possible", never proof: the screen says so.
 */
import type { DiffHunk } from "../../../../shared/types/codeSuggestion.js";
import { neverReadPath } from "../../../../shared/types/neverRead.js";

export type SecretKind =
  | "private_key"
  | "cloud_access_key"
  | "source_host_token"
  | "payment_key"
  | "messaging_key"
  | "connection_string";

export interface SecretResult {
  kind: "secret";
  secretKind: SecretKind;
  filePath: string;
  /** 1-based line number in the committed file. */
  line: number;
}

export type NotCheckedReason = "env_file" | "never_read" | "no_diff";

export interface SecretsCheck {
  results: SecretResult[];
  /** Files with content the check covered. */
  filesChecked: number;
  /** Files it did not look at, and why. Paths only. */
  notChecked: Array<{ filePath: string; reason: NotCheckedReason }>;
}

/** A file the check must never read: an environment file, by the one rule (M-0). */
export function isEnvFile(path: string): boolean {
  return neverReadPath(path) === "environment";
}

/** Any never-read file (M-0), environment files included. */
export function isNeverReadFile(path: string): boolean {
  return neverReadPath(path) !== null;
}

interface Pattern {
  kind: SecretKind;
  re: RegExp;
  /** Which capture group holds the secret value; 0 is the whole match. */
  group: number;
}

// Kandryn's own patterns, one per well-known format. Each needs enough fixed
// structure that ordinary code rarely matches it.
const PATTERNS: readonly Pattern[] = [
  // PEM and PGP private key blocks of any algorithm.
  { kind: "private_key", re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g, group: 0 },
  // Cloud provider access keys: an access key id, a browser key, a storage account key.
  { kind: "cloud_access_key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, group: 0 },
  { kind: "cloud_access_key", re: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g, group: 0 },
  { kind: "cloud_access_key", re: /AccountKey=([A-Za-z0-9+/]{80,}={0,2})/g, group: 1 },
  // Source host tokens: personal, OAuth, app and refresh tokens, fine-grained tokens.
  { kind: "source_host_token", re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, group: 0 },
  { kind: "source_host_token", re: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/g, group: 0 },
  { kind: "source_host_token", re: /\bglpat-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g, group: 0 },
  // Payment provider secret and restricted keys.
  { kind: "payment_key", re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}\b/g, group: 0 },
  // Messaging providers: chat bot and user tokens, incoming webhooks, SMS and email API keys.
  { kind: "messaging_key", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, group: 0 },
  { kind: "messaging_key", re: /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]{20,}/g, group: 0 },
  { kind: "messaging_key", re: /\bSK[0-9a-f]{32}\b/g, group: 0 },
  { kind: "messaging_key", re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g, group: 0 },
  // Connection strings with the password written inline: URI form, then key=value form.
  {
    kind: "connection_string",
    re: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver|oracle|cockroachdb):\/\/[^\s:/@'"`]+:([^\s@'"`]+)@/gi,
    group: 1,
  },
  {
    kind: "connection_string",
    re: /(?:Server|Host|Data Source|Address)\s*=[^;'"`]+;[^'"`]*?\b(?:Password|Pwd)\s*=\s*([^;'"`\s]+)/gi,
    group: 1,
  },
];

/**
 * True for a value that is obviously not a real secret: a placeholder, a
 * template, or a reference to the environment. Read on the matched value only,
 * never on the rest of the line, so a hardcoded fallback beside an
 * environment read is still reported.
 */
function isPlaceholder(value: string): boolean {
  const v = value.toLowerCase();
  if (/x{4,}|\*{3,}|0{8,}/.test(v)) return true;
  if (/your[_-]|example|changeme|change_me|placeholder|dummy|sample|redacted|replace[_-]?me|<|>|\$\{|\{\{|%s|\$[a-z_]/.test(v)) return true;
  if (/process\.env|os\.environ|getenv|env\[|environment\.getenvironmentvariable/.test(v)) return true;
  // One character repeated at length: "ghp_aaaaaaaa…", "SK0000…".
  if (/([a-z0-9])\1{15,}/.test(v)) return true;
  return false;
}

/** The kinds found on one line. The matched text never leaves this function. */
function scanLine(text: string): SecretKind[] {
  const kinds = new Set<SecretKind>();
  for (const p of PATTERNS) {
    p.re.lastIndex = 0;
    for (let m = p.re.exec(text); m; m = p.re.exec(text)) {
      const value = m[p.group] ?? "";
      if (value && !isPlaceholder(value)) {
        kinds.add(p.kind);
        break;
      }
    }
  }
  return [...kinds];
}

export interface CheckedFile {
  filePath: string;
  op: "create" | "edit" | "delete";
  content: string | null;
  diff: DiffHunk[] | null;
}

/** The lines a change adds, as [line number, text]. Null when it cannot be told. */
function addedLines(f: CheckedFile): Array<[number, string]> | null {
  if (f.op === "create") return (f.content ?? "").split("\n").map((t, i) => [i + 1, t]);
  if (!f.diff) return null;
  const out: Array<[number, string]> = [];
  for (const h of f.diff) for (const l of h.lines) if (l.type === "add" && l.newNumber != null) out.push([l.newNumber, l.content]);
  return out;
}

/**
 * Check a change set's added lines. A delete has nothing added. An edit with
 * no stored diff is reported as not checked rather than read whole.
 */
export function checkAddedLines(files: readonly CheckedFile[]): SecretsCheck {
  const results: SecretResult[] = [];
  const notChecked: SecretsCheck["notChecked"] = [];
  let filesChecked = 0;
  for (const f of files) {
    if (isNeverReadFile(f.filePath)) {
      notChecked.push({ filePath: f.filePath, reason: isEnvFile(f.filePath) ? "env_file" : "never_read" });
      continue;
    }
    if (f.op === "delete") continue;
    const lines = addedLines(f);
    if (!lines) {
      notChecked.push({ filePath: f.filePath, reason: "no_diff" });
      continue;
    }
    filesChecked++;
    for (const [line, text] of lines) {
      for (const secretKind of scanLine(text)) results.push({ kind: "secret", secretKind, filePath: f.filePath, line });
    }
  }
  return { results, filesChecked, notChecked };
}
