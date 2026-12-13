/**
 * Pure parsing for the three small feeds (SD-1a): the known-exploited list,
 * the daily exploit scores and product lifecycles. No database, no network.
 *
 * A feed that does not look like itself is refused WHOLE, never loaded in
 * part: the exploited list and the scores are replaced in one transaction, so
 * a half-empty file accepted here would delete good rows.
 */
import { gunzipSync } from "node:zlib";
import { z } from "zod/v4";
import { cleanText } from "./osvParse.js";
import { MAX_BYTES } from "./sources.js";

export class FeedFormatError extends Error {
  constructor(readonly feed: "kev" | "epss" | "eol", why: string) {
    super(`${feed} feed refused: ${why}`);
    this.name = "FeedFormatError";
  }
}

const CVE = /^CVE-\d{4}-\d{4,7}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CWE = /^CWE-\d{1,6}$/;

function day(v: unknown): string | null {
  return typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? v : null;
}

// ── Known-exploited list ─────────────────────────────────────────────────────

/** The real catalog had 1,826 entries; far fewer means a broken file, not a shorter list. */
export const MIN_KEV_ENTRIES = 500;

export interface KevRow {
  cveId: string;
  dateAdded: string;
  dueDate: string | null;
  ransomwareUse: string | null;
  cweIds: string[];
}

const KevShape = z.object({
  catalogVersion: z.string(),
  vulnerabilities: z.array(z.unknown()),
});

export function parseKev(bytes: Buffer): { catalogVersion: string; rows: KevRow[]; rejected: number } {
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new FeedFormatError("kev", "not JSON");
  }
  const parsed = KevShape.safeParse(json);
  if (!parsed.success) throw new FeedFormatError("kev", "unexpected shape");
  const catalogVersion = parsed.data.catalogVersion;
  if (!/^[0-9][0-9.]{0,19}$/.test(catalogVersion)) throw new FeedFormatError("kev", "bad catalog version");

  const byCve = new Map<string, KevRow>();
  let rejected = 0;
  for (const raw of parsed.data.vulnerabilities) {
    const v = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const cveId = typeof v.cveID === "string" && CVE.test(v.cveID) ? v.cveID : null;
    const dateAdded = day(v.dateAdded);
    if (!cveId || !dateAdded) {
      rejected++;
      continue;
    }
    byCve.set(cveId, {
      cveId,
      dateAdded,
      dueDate: day(v.dueDate),
      ransomwareUse: cleanText(typeof v.knownRansomwareCampaignUse === "string" ? v.knownRansomwareCampaignUse : null, 20),
      cweIds: Array.isArray(v.cwes) ? [...new Set(v.cwes.filter((c): c is string => typeof c === "string" && CWE.test(c)))].slice(0, 20) : [],
    });
  }
  if (byCve.size < MIN_KEV_ENTRIES) throw new FeedFormatError("kev", "too few entries");
  return { catalogVersion, rows: [...byCve.values()], rejected };
}

// ── Exploit scores ───────────────────────────────────────────────────────────

/** The real file had about 426,000 rows. */
export const MIN_EPSS_ROWS = 10_000;

export interface EpssRow {
  cveId: string;
  score: string;
  percentile: string;
}

const SCORE = /^(0(\.\d{1,9})?|1(\.0{1,9})?)$/;

/** Five decimals, which is what numeric(6,5) holds. */
function fiveDp(s: string): string {
  return Number(s).toFixed(5);
}

/**
 * The gzipped daily file: a `#model_version:…,score_date:<iso>` line, a
 * `cve,epss,percentile` header, then one row per CVE. Only rows whose CVE id
 * is in `keep` are returned; the rest of the file is never stored.
 */
export function parseEpss(
  gz: Buffer,
  keep: ReadonlySet<string>,
): { asOf: string; rows: EpssRow[]; totalRows: number; rejected: number } {
  let text: string;
  try {
    text = gunzipSync(gz, { maxOutputLength: MAX_BYTES.epssUncompressed }).toString("utf8");
  } catch {
    throw new FeedFormatError("epss", "not a readable gzip file within the size cap");
  }
  const lines = text.split("\n");
  const meta = /score_date:(\d{4}-\d{2}-\d{2})T/.exec(lines[0] ?? "");
  const asOf = meta ? day(meta[1]) : null;
  if (!asOf) throw new FeedFormatError("epss", "no score date");
  if ((lines[1] ?? "").trim() !== "cve,epss,percentile") throw new FeedFormatError("epss", "unexpected header");

  const rows: EpssRow[] = [];
  let totalRows = 0;
  let rejected = 0;
  for (let i = 2; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const [cve, epss, pct] = line.split(",");
    if (!cve || !CVE.test(cve) || !SCORE.test(epss ?? "") || !SCORE.test(pct ?? "")) {
      rejected++;
      continue;
    }
    totalRows++;
    if (keep.has(cve)) rows.push({ cveId: cve, score: fiveDp(epss), percentile: fiveDp(pct) });
  }
  if (totalRows < MIN_EPSS_ROWS) throw new FeedFormatError("epss", "too few rows");
  return { asOf, rows, totalRows, rejected };
}

// ── Product lifecycles ───────────────────────────────────────────────────────

export interface LifecycleRow {
  product: string;
  cycle: string;
  releaseDate: string | null;
  supportUntil: string | null;
  eolDate: string | null;
  eolFlag: boolean | null;
  latest: string | null;
  lts: boolean | null;
}

const ProductShape = z.object({
  result: z.object({ name: z.string(), releases: z.array(z.unknown()) }),
});

const CYCLE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,39}$/;

/** One product from the lifecycle API (v1). Refused when its name is not the product asked for. */
export function parseLifecycle(product: string, bytes: Buffer): LifecycleRow[] {
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new FeedFormatError("eol", "not JSON");
  }
  const parsed = ProductShape.safeParse(json);
  if (!parsed.success) throw new FeedFormatError("eol", "unexpected shape");
  if (parsed.data.result.name !== product) throw new FeedFormatError("eol", "a different product");

  const rows = new Map<string, LifecycleRow>();
  for (const raw of parsed.data.result.releases.slice(0, 500)) {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const cycle = typeof r.name === "string" && CYCLE.test(r.name) ? r.name : null;
    if (!cycle) continue;
    const latest = r.latest && typeof r.latest === "object" ? (r.latest as Record<string, unknown>).name : null;
    rows.set(cycle, {
      product,
      cycle,
      releaseDate: day(r.releaseDate),
      supportUntil: day(r.eoasFrom),
      eolDate: day(r.eolFrom),
      eolFlag: typeof r.isEol === "boolean" ? r.isEol : null,
      latest: typeof latest === "string" ? cleanText(latest, 60) : null,
      lts: typeof r.isLts === "boolean" ? r.isLts : null,
    });
  }
  if (rows.size === 0) throw new FeedFormatError("eol", "no releases");
  return [...rows.values()];
}
