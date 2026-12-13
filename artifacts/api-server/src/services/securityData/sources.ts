/**
 * The four public sources Kandryn copies (SD-1a), in one place: their names,
 * the ONLY hosts any request may go to, where each file lives, and the limits
 * every download is held to.
 *
 * Pure: no database, no network. Nothing here is ever built from customer
 * data: every URL is a constant, or a constant plus an ecosystem name from
 * ECOSYSTEMS and an advisory id that came from the source's own change list.
 */

/** The ecosystems Kandryn stores. A record for any other is never written. */
export const ECOSYSTEMS = ["npm", "NuGet", "Maven", "PyPI", "Go"] as const;
export type Ecosystem = (typeof ECOSYSTEMS)[number];

export function isEcosystem(v: unknown): v is Ecosystem {
  return typeof v === "string" && (ECOSYSTEMS as readonly string[]).includes(v);
}

export type OsvSource = `osv:${Ecosystem}`;
export type SecurityDataSource = OsvSource | "kev" | "epss" | "eol";

export const OSV_SOURCES: readonly OsvSource[] = ECOSYSTEMS.map((e) => `osv:${e}` as OsvSource);

/**
 * Every source, in the order a tick works through them. The exploited list
 * and the lifecycles take a second each, so they go first: on a database that
 * is seeding itself, the advisory backlog fills a whole tick, and anything
 * behind it would wait. The exploit scores come last because they keep only
 * CVE ids the advisories and the exploited list already hold.
 */
export const ALL_SOURCES: readonly SecurityDataSource[] = ["kev", "eol", ...OSV_SOURCES, "epss"];

export function ecosystemOf(source: OsvSource): Ecosystem {
  return source.slice(4) as Ecosystem;
}

/**
 * The only hosts a request may reach. The fetcher refuses anything else,
 * redirects included.
 */
export const ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  "storage.googleapis.com",
  "www.cisa.gov",
  "epss.empiricalsecurity.com",
  "endoflife.date",
]);

const OSV_BASE = "https://storage.googleapis.com/osv-vulnerabilities";

/** An advisory id as it may appear in a URL path: letters, digits, dot, dash, underscore. */
export const ADVISORY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export function osvChangeListUrl(eco: Ecosystem): string {
  return `${OSV_BASE}/${eco}/modified_id.csv`;
}

export function osvRecordUrl(eco: Ecosystem, id: string): string {
  if (!ADVISORY_ID.test(id)) throw new Error("Refused an advisory id that is not a plain identifier");
  return `${OSV_BASE}/${eco}/${encodeURIComponent(id)}.json`;
}

/** The bulk export. Used ONLY by the seed script, never inside a function. */
export function osvBulkUrl(eco: Ecosystem): string {
  return `${OSV_BASE}/${eco}/all.zip`;
}

export const KEV_URL = "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json";
/** Redirects to that day's dated file on the same host. */
export const EPSS_URL = "https://epss.empiricalsecurity.com/epss_scores-current.csv.gz";

/** A lifecycle product slug, as it may appear in a URL path. */
export const PRODUCT_SLUG = /^[a-z0-9][a-z0-9.-]{0,63}$/;

export function lifecycleUrl(product: string): string {
  if (!PRODUCT_SLUG.test(product)) throw new Error("Refused a lifecycle product that is not a plain slug");
  return `https://endoflife.date/api/v1/products/${product}`;
}

/** Response size caps. Measured 2026-12-13; each is several times the real size. */
export const MAX_BYTES = {
  /** npm's change list was 8.9 MB. */
  changeList: 32 * 1024 * 1024,
  /** The largest record measured was 177 KB. */
  record: 2 * 1024 * 1024,
  /** 1.9 MB. */
  kev: 16 * 1024 * 1024,
  /** 3.0 MB compressed. */
  epssCompressed: 24 * 1024 * 1024,
  /** About 13 MB uncompressed. */
  epssUncompressed: 96 * 1024 * 1024,
  /** Under 11 KB per product. */
  lifecycle: 1024 * 1024,
  /** npm's bulk export was 224 MB. Seed script only. */
  bulk: 512 * 1024 * 1024,
} as const;

export const FETCH_TIMEOUT_MS = {
  record: 8_000,
  file: 25_000,
  bulk: 10 * 60_000,
} as const;
