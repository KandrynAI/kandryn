/**
 * The daily security data refresh: dispatcher step 11 (SD-1a).
 *
 * For each source, in ALL_SOURCES order: one conditional claim (the model
 * check's pattern, stale after 4 minutes), due when never loaded or last
 * loaded over 24 hours ago. Advisories are read from each ecosystem's change
 * list and fetched by advisory id, oldest change first, in batches whose
 * write moves the cursor in the same transaction; work is done in chunks of
 * at most 30 seconds and nothing starts after the tick's deadline, so a short
 * tick carries the rest to the next one. The three small feeds load whole.
 *
 * Nothing here sends anything from a customer: every URL comes from
 * sources.ts, and the only ids in a path are advisory ids from the source's
 * own change list. A failed source keeps its stored data, records a
 * failureCopy code and logs the raw error with the source name.
 */
import { logger } from "../../lib/logger.js";
import { sendPlatformAlert } from "../emailService.js";
import { alertMessage, sourcesToAlert } from "./alerts.js";
import { freshness, type Freshness } from "./freshness.js";
import { parseEpss, parseKev, parseLifecycle, type LifecycleRow } from "./feedParse.js";
import { fetchBytes, SecurityDataFetchError, type FetchImpl } from "./fetcher.js";
import { LIFECYCLE_PRODUCTS } from "./lifecycleProducts.js";
import { decodeCursor, encodeCursor, entriesAfter, parseChangeList, parseOsvRecordBytes, type SlimAdvisory } from "./osvParse.js";
import {
  EPSS_URL,
  FETCH_TIMEOUT_MS,
  KEV_URL,
  MAX_BYTES,
  ALL_SOURCES,
  ecosystemOf,
  lifecycleUrl,
  osvChangeListUrl,
  osvRecordUrl,
  type Ecosystem,
  type OsvSource,
  type SecurityDataSource,
} from "./sources.js";
import {
  claimSource,
  ensureStateRows,
  heartbeat,
  knownCveIds,
  markAlerted,
  markAttempt,
  readState,
  readStates,
  recordFailure,
  recordSuccess,
  releaseSource,
  replaceEpss,
  replaceKev,
  replaceLifecycle,
  writeAdvisories,
  SECURITY_CLAIM_STALE_MINUTES,
} from "./store.js";

/** Records fetched per write. With CONCURRENCY and the 8 s per-record timeout, a batch is at most 16 s. */
export const OSV_BATCH = 32;
const CONCURRENCY = 16;
/** A chunk is at most 30 s: no batch starts after 14 s, and a batch takes at most 16 s. */
export const CHUNK_MS = 30_000;
const BATCH_START_LIMIT_MS = 14_000;

export interface SecurityDataDeps {
  fetchImpl?: FetchImpl;
  sendAlert?: (subject: string, text: string) => Promise<boolean>;
}

export interface SecurityDataSummary {
  loaded: SecurityDataSource[];
  carried: SecurityDataSource[];
  failed: SecurityDataSource[];
  alerted: boolean;
}

/** A change list with no entries is a broken file, never "nothing exists". */
class EmptyChangeListError extends Error {}

export async function runSecurityDataStep(deadlineAt: number, deps: SecurityDataDeps = {}): Promise<SecurityDataSummary> {
  const summary: SecurityDataSummary = { loaded: [], carried: [], failed: [], alerted: false };
  await ensureStateRows();

  for (const source of ALL_SOURCES) {
    if (Date.now() >= deadlineAt) break;
    if (!(await claimSource(source))) continue;
    try {
      await markAttempt(source);
      const outcome = await runSource(source, deadlineAt, deps);
      if (outcome === "done") {
        await recordSuccess(source);
        summary.loaded.push(source);
      } else {
        summary.carried.push(source);
      }
    } catch (err) {
      logger.warn({ source, err }, "Security data: the source did not load; stored data left as it was");
      await recordFailure(source, "security_data_unavailable");
      summary.failed.push(source);
    } finally {
      await releaseSource(source);
    }
  }

  const states = await readStates();
  const alerts = sourcesToAlert(states, new Date());
  if (alerts.length > 0) {
    const { subject, text } = alertMessage(alerts, states);
    // Marked either way: with no alert address the message is logged, and
    // logging it again every five minutes would be noise, not news.
    await (deps.sendAlert ?? sendPlatformAlert)(subject, text);
    logger.warn({ alerts }, "Security data alert");
    await markAlerted(alerts.map((a) => a.source));
    summary.alerted = true;
  }
  return summary;
}

/** One source's work. "carried" means the deadline came first and the cursor holds the place. */
export async function runSource(
  source: SecurityDataSource,
  deadlineAt: number,
  deps: SecurityDataDeps,
): Promise<"done" | "carried"> {
  if (source.startsWith("osv:")) return loadOsv(source as OsvSource, deadlineAt, deps);
  if (source === "kev") await loadKev(deps);
  else if (source === "epss") await loadEpss(deps);
  else await loadLifecycle(deps);
  return "done";
}

// ── Advisories ───────────────────────────────────────────────────────────────

type FetchedRecord = { ok: true; advisory: SlimAdvisory } | { ok: false; reason: string; id: string };

async function fetchRecord(eco: Ecosystem, id: string, deps: SecurityDataDeps): Promise<FetchedRecord> {
  let bytes: Buffer;
  try {
    bytes = await fetchBytes(osvRecordUrl(eco, id), {
      maxBytes: MAX_BYTES.record,
      timeoutMs: FETCH_TIMEOUT_MS.record,
      fetchImpl: deps.fetchImpl,
    });
  } catch (err) {
    // A record the change list names but the store no longer serves, or one
    // over the size cap, is skipped and logged; anything else fails the batch
    // so the cursor does not move past it.
    if (err instanceof SecurityDataFetchError && (err.kind === "not_found" || err.kind === "too_large")) {
      return { ok: false, reason: err.kind, id };
    }
    throw err;
  }
  const parsed = parseOsvRecordBytes(bytes);
  return parsed.ok ? parsed : { ok: false, reason: parsed.reason, id };
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

async function loadOsv(source: OsvSource, deadlineAt: number, deps: SecurityDataDeps): Promise<"done" | "carried"> {
  const eco = ecosystemOf(source);
  const state = await readState(source);
  const firstLoad = !state?.lastSuccessAt;

  const list = await fetchBytes(osvChangeListUrl(eco), {
    maxBytes: MAX_BYTES.changeList,
    timeoutMs: FETCH_TIMEOUT_MS.file,
    fetchImpl: deps.fetchImpl,
  });
  const { entries, rejected } = parseChangeList(list.toString("utf8"));
  if (entries.length === 0) throw new EmptyChangeListError(`${source}: the change list had no entries`);
  const pending = entriesAfter(entries, decodeCursor(state?.cursor ?? null));

  const totals = { added: 0, modified: 0, withdrawn: 0, unchanged: 0, skipped: 0 };
  let i = 0;
  while (i < pending.length) {
    if (Date.now() >= deadlineAt) {
      logger.info({ source, done: i, remaining: pending.length - i, ...totals }, "Security data: tick deadline; the rest carries to the next tick");
      return "carried";
    }
    const chunkStarted = Date.now();
    await heartbeat(source);
    while (i < pending.length && Date.now() - chunkStarted < BATCH_START_LIMIT_MS && Date.now() < deadlineAt) {
      const slice = pending.slice(i, i + OSV_BATCH);
      const fetched = await mapLimit(slice, CONCURRENCY, (e) => fetchRecord(eco, e.id, deps));
      const advisories: SlimAdvisory[] = [];
      for (const f of fetched) {
        if (f.ok) advisories.push(f.advisory);
        else {
          totals.skipped++;
          logger.info({ source, advisoryId: f.id, reason: f.reason }, "Security data: advisory record skipped");
        }
      }
      const w = await writeAdvisories(source, advisories, { logChanges: !firstLoad, cursor: encodeCursor(slice[slice.length - 1]) });
      totals.added += w.added;
      totals.modified += w.modified;
      totals.withdrawn += w.withdrawn;
      totals.unchanged += w.unchanged;
      i += slice.length;
    }
  }
  logger.info({ source, processed: pending.length, rejectedLines: rejected, firstLoad, ...totals }, "Security data: advisories loaded");
  return "done";
}

// ── The small feeds ──────────────────────────────────────────────────────────

async function loadKev(deps: SecurityDataDeps): Promise<void> {
  const bytes = await fetchBytes(KEV_URL, { maxBytes: MAX_BYTES.kev, timeoutMs: FETCH_TIMEOUT_MS.file, fetchImpl: deps.fetchImpl });
  const { catalogVersion, rows, rejected } = parseKev(bytes);
  await replaceKev(catalogVersion, rows);
  logger.info({ source: "kev", catalogVersion, rows: rows.length, rejected }, "Security data: exploited list loaded");
}

async function loadEpss(deps: SecurityDataDeps): Promise<void> {
  const keep = await knownCveIds();
  const gz = await fetchBytes(EPSS_URL, { maxBytes: MAX_BYTES.epssCompressed, timeoutMs: FETCH_TIMEOUT_MS.file, fetchImpl: deps.fetchImpl });
  const { asOf, rows, totalRows, rejected } = parseEpss(gz, keep);
  await replaceEpss(asOf, rows);
  logger.info({ source: "epss", asOf, kept: rows.length, known: keep.size, totalRows, rejected }, "Security data: exploit scores loaded");
}

async function loadLifecycle(deps: SecurityDataDeps): Promise<void> {
  const rows: LifecycleRow[] = [];
  for (const product of LIFECYCLE_PRODUCTS) {
    const bytes = await fetchBytes(lifecycleUrl(product), {
      maxBytes: MAX_BYTES.lifecycle,
      timeoutMs: FETCH_TIMEOUT_MS.file,
      fetchImpl: deps.fetchImpl,
    });
    rows.push(...parseLifecycle(product, bytes));
  }
  await replaceLifecycle(LIFECYCLE_PRODUCTS, rows);
  logger.info({ source: "eol", products: LIFECYCLE_PRODUCTS.length, rows: rows.length }, "Security data: lifecycles loaded");
}

// ── The operator view ────────────────────────────────────────────────────────

export interface SourceReport {
  source: SecurityDataSource;
  recordCount: number;
  lastSuccessAt: Date | null;
  lastAttemptAt: Date | null;
  state: Freshness;
  /** A failureCopy code, never raw text. */
  errorCode: string | null;
  consecutiveFailures: number;
  claimed: boolean;
}

/** Every source's state, for GET /internal/security-data. No raw errors are stored, so none can leak here. */
export async function readSecurityDataReport(now: Date = new Date()): Promise<{ sources: SourceReport[] }> {
  await ensureStateRows();
  const states = new Map((await readStates()).map((s) => [s.source, s]));
  return {
    sources: ALL_SOURCES.map((source) => {
      const s = states.get(source);
      return {
        source,
        recordCount: s?.recordCount ?? 0,
        lastSuccessAt: s?.lastSuccessAt ?? null,
        lastAttemptAt: s?.lastAttemptAt ?? null,
        state: freshness(source, s?.lastSuccessAt ?? null, now),
        errorCode: s?.lastErrorCode ?? null,
        consecutiveFailures: s?.consecutiveFailures ?? 0,
        claimed: !!s?.claimedAt && now.getTime() - s.claimedAt.getTime() < SECURITY_CLAIM_STALE_MINUTES * 60_000,
      };
    }),
  };
}
