/**
 * Pure parsing for the public advisory database (OSV): its per-ecosystem
 * change list and one advisory record (SD-1a). No database, no network.
 *
 * Everything parsed here is UNTRUSTED feed data. A record keeps only the slim
 * fields Kandryn stores, every string is bounded and stripped of control
 * characters, and an affected package outside ECOSYSTEMS is dropped. A record
 * left with no package in scope is not stored at all.
 */
import { z } from "zod/v4";
import { ADVISORY_ID, isEcosystem, type Ecosystem } from "./sources.js";

// ── Timestamps and the cursor ────────────────────────────────────────────────

const TS = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/;

/**
 * A UTC timestamp with its fraction padded to nine digits, so two of them
 * compare correctly as strings. The change list writes `…04.74705Z` where the
 * record writes `…04.747050Z`; both normalise to the same value.
 */
export function normTs(ts: string): string | null {
  const m = TS.exec(ts.trim());
  if (!m) return null;
  if (Number.isNaN(Date.parse(`${m[1]}Z`))) return null;
  return `${m[1]}.${(m[2] ?? "").padEnd(9, "0")}Z`;
}

export interface ChangeEntry {
  /** Normalised by normTs. */
  ts: string;
  id: string;
}

/** The cursor stored in security_data_state: the last entry consumed. */
export function encodeCursor(e: ChangeEntry): string {
  return `${e.ts}|${e.id}`;
}

export function decodeCursor(cursor: string | null): ChangeEntry | null {
  if (!cursor) return null;
  const bar = cursor.indexOf("|");
  if (bar < 0) return null;
  const ts = normTs(cursor.slice(0, bar));
  if (!ts) return null;
  return { ts, id: cursor.slice(bar + 1) };
}

export function compareEntries(a: ChangeEntry, b: ChangeEntry): number {
  if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The change list: one `timestamp,id` line per record, newest first. Lines
 * that are not exactly that are counted and skipped, never guessed at.
 */
export function parseChangeList(text: string): { entries: ChangeEntry[]; rejected: number } {
  const entries: ChangeEntry[] = [];
  let rejected = 0;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const comma = line.indexOf(",");
    const ts = comma > 0 ? normTs(line.slice(0, comma)) : null;
    const id = comma > 0 ? line.slice(comma + 1) : "";
    if (!ts || !ADVISORY_ID.test(id)) {
      rejected++;
      continue;
    }
    entries.push({ ts, id });
  }
  return { entries, rejected };
}

/** Entries strictly after the cursor, oldest first: the order they are consumed in. */
export function entriesAfter(entries: readonly ChangeEntry[], cursor: ChangeEntry | null): ChangeEntry[] {
  const out = cursor ? entries.filter((e) => compareEntries(e, cursor) > 0) : [...entries];
  return out.sort(compareEntries);
}

// ── One record ───────────────────────────────────────────────────────────────

export const LIMITS = {
  summaryChars: 200,
  aliases: 50,
  cweIds: 20,
  packages: 1_000,
  rangesPerPackage: 50,
  eventsPerRange: 500,
  versionsPerPackage: 10_000,
  nameChars: 300,
  versionChars: 100,
} as const;

export interface SlimRange {
  type: string;
  events: Array<Record<string, string>>;
}

export interface SlimPackage {
  ecosystem: Ecosystem;
  name: string;
  ranges: SlimRange[];
  versions: string[];
  seq: number;
}

export interface SlimAdvisory {
  advisoryId: string;
  isMalicious: boolean;
  aliases: string[];
  summary: string | null;
  severity: string | null;
  cvssVector: string | null;
  cweIds: string[];
  publishedAt: Date | null;
  modifiedAt: Date;
  withdrawnAt: Date | null;
  packages: SlimPackage[];
}

export type RecordSkip = "malformed" | "out_of_scope" | "too_large";
export type ParsedRecord = { ok: true; advisory: SlimAdvisory } | { ok: false; reason: RecordSkip };

const RecordShape = z.object({
  id: z.string(),
  modified: z.string(),
  published: z.string().optional(),
  withdrawn: z.string().optional(),
  aliases: z.array(z.unknown()).optional(),
  summary: z.string().optional(),
  details: z.string().optional(),
  severity: z.array(z.unknown()).optional(),
  database_specific: z.unknown().optional(),
  affected: z.array(z.unknown()).optional(),
});

const AffectedShape = z.object({
  package: z.object({ ecosystem: z.string(), name: z.string() }),
  ranges: z.array(z.unknown()).optional(),
  versions: z.array(z.unknown()).optional(),
});

const RangeShape = z.object({ type: z.string(), events: z.array(z.unknown()) });

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const EVENT_KEYS = new Set(["introduced", "fixed", "last_affected", "limit"]);
const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const CWE = /^CWE-\d{1,6}$/;
const CVSS_VECTOR = /^CVSS:[34]\.\d(\/[A-Za-z]{1,3}:[A-Za-z]{1,3})+$/;

/** Plain text, one line, at most `max` characters. Untrusted feed text goes through this. */
export function cleanText(s: string | undefined | null, max: number): string | null {
  if (s == null) return null;
  const flat = s.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  if (!flat) return null;
  const chars = Array.from(flat);
  return chars.length > max ? chars.slice(0, max).join("") : flat;
}

function plainToken(v: unknown, max: number): string | null {
  if (typeof v !== "string" || v.length === 0 || v.length > max) return null;
  if (CONTROL.test(v)) {
    CONTROL.lastIndex = 0;
    return null;
  }
  CONTROL.lastIndex = 0;
  return v;
}

function toDate(v: string | undefined): Date | null {
  if (!v) return null;
  const n = normTs(v);
  return n ? new Date(n) : null;
}

function readRange(raw: unknown): SlimRange | null {
  const r = RangeShape.safeParse(raw);
  if (!r.success || !/^[A-Z0-9_]{1,20}$/.test(r.data.type)) return null;
  const events: Array<Record<string, string>> = [];
  for (const ev of r.data.events) {
    if (!ev || typeof ev !== "object" || Array.isArray(ev)) continue;
    const keys = Object.keys(ev);
    if (keys.length !== 1 || !EVENT_KEYS.has(keys[0])) continue;
    const value = plainToken((ev as Record<string, unknown>)[keys[0]], LIMITS.versionChars);
    if (value == null) continue;
    events.push({ [keys[0]]: value });
  }
  return { type: r.data.type, events };
}

/**
 * One advisory record. Malformed (missing id or modified date, or the wrong
 * shape) and oversized (more versions or packages than any real record has)
 * records are refused rather than trimmed, because a trimmed affected list
 * would answer "not affected" for a version that is.
 */
export function parseOsvRecord(json: unknown): ParsedRecord {
  const parsed = RecordShape.safeParse(json);
  if (!parsed.success) return { ok: false, reason: "malformed" };
  const r = parsed.data;
  if (!ADVISORY_ID.test(r.id)) return { ok: false, reason: "malformed" };
  const modifiedAt = toDate(r.modified);
  if (!modifiedAt) return { ok: false, reason: "malformed" };

  const packages: SlimPackage[] = [];
  for (const raw of r.affected ?? []) {
    const a = AffectedShape.safeParse(raw);
    if (!a.success || !isEcosystem(a.data.package.ecosystem)) continue;
    const name = plainToken(a.data.package.name, LIMITS.nameChars);
    if (name == null) continue;
    const rawRanges = a.data.ranges ?? [];
    const rawVersions = a.data.versions ?? [];
    if (rawRanges.length > LIMITS.rangesPerPackage || rawVersions.length > LIMITS.versionsPerPackage) {
      return { ok: false, reason: "too_large" };
    }
    const ranges: SlimRange[] = [];
    for (const rr of rawRanges) {
      const range = readRange(rr);
      if (!range) continue;
      if (range.events.length > LIMITS.eventsPerRange) return { ok: false, reason: "too_large" };
      ranges.push(range);
    }
    const versions = rawVersions
      .map((v) => plainToken(v, LIMITS.versionChars))
      .filter((v): v is string => v != null);
    packages.push({ ecosystem: a.data.package.ecosystem, name, ranges, versions, seq: packages.length });
    if (packages.length > LIMITS.packages) return { ok: false, reason: "too_large" };
  }
  if (packages.length === 0) return { ok: false, reason: "out_of_scope" };

  const aliases = [...new Set((r.aliases ?? []).filter((v): v is string => typeof v === "string" && ALIAS.test(v)))].slice(
    0,
    LIMITS.aliases,
  );
  const db = r.database_specific && typeof r.database_specific === "object" ? (r.database_specific as Record<string, unknown>) : {};
  const severity = typeof db.severity === "string" && /^[A-Za-z]{1,16}$/.test(db.severity) ? db.severity.toUpperCase() : null;
  const cweIds = Array.isArray(db.cwe_ids)
    ? [...new Set(db.cwe_ids.filter((v): v is string => typeof v === "string" && CWE.test(v)))].slice(0, LIMITS.cweIds)
    : [];

  let cvssVector: string | null = null;
  for (const type of ["CVSS_V3", "CVSS_V4"]) {
    const hit = (r.severity ?? []).find(
      (s): s is { type: string; score: string } =>
        !!s && typeof s === "object" && (s as { type?: unknown }).type === type && typeof (s as { score?: unknown }).score === "string",
    );
    if (hit && hit.score.length <= 200 && CVSS_VECTOR.test(hit.score)) {
      cvssVector = hit.score;
      break;
    }
  }

  const summary = cleanText(r.summary ?? r.details?.split("\n").find((l) => l.trim()) ?? null, LIMITS.summaryChars);
  const isMalicious = r.id.startsWith("MAL-") || aliases.some((a) => a.startsWith("MAL-"));

  return {
    ok: true,
    advisory: {
      advisoryId: r.id,
      isMalicious,
      aliases,
      summary,
      severity,
      cvssVector,
      cweIds,
      publishedAt: toDate(r.published),
      modifiedAt,
      withdrawnAt: toDate(r.withdrawn),
      packages,
    },
  };
}

/** Parse a record from raw bytes; anything that is not JSON is malformed. */
export function parseOsvRecordBytes(bytes: Buffer): ParsedRecord {
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  return parseOsvRecord(json);
}
