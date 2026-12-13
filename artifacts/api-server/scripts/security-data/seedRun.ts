// The body of the security data seed. Run it through seed.ts, which checks
// its arguments before anything opens a database connection.
import { pool } from "@workspace/db";
import { FeedFormatError } from "../../src/services/securityData/feedParse.js";
import { fetchBytes, SecurityDataFetchError } from "../../src/services/securityData/fetcher.js";
import { runSource } from "../../src/services/securityData/job.js";
import { compareEntries, decodeCursor, encodeCursor, normTs, parseOsvRecordBytes, type SlimAdvisory } from "../../src/services/securityData/osvParse.js";
import {
  FETCH_TIMEOUT_MS,
  MAX_BYTES,
  ecosystemOf,
  osvBulkUrl,
  type OsvSource,
  type SecurityDataSource,
} from "../../src/services/securityData/sources.js";
import {
  claimSourceForSeed,
  ensureStateRows,
  heartbeat,
  markAttempt,
  readState,
  recordFailure,
  recordSuccess,
  releaseSource,
  setCursor,
  writeAdvisories,
} from "../../src/services/securityData/store.js";
import { listZipEntries, readZipEntry, ZipFormatError } from "../../src/services/securityData/zip.js";

const BATCH = 500;
/** Step 11 re-reads changes from this long before the newest record in the export. Re-reading is a no-op. */
const OVERLAP_MS = 6 * 60 * 60 * 1000;
const CLAIM_TRIES = 10;
const CLAIM_WAIT_MS = 30_000;

/** What may be printed about a failure: our own error messages, and only the type of anything else. */
function describe(err: unknown): string {
  if (err instanceof SecurityDataFetchError || err instanceof FeedFormatError || err instanceof ZipFormatError) return err.message;
  return err instanceof Error ? `${err.name} (details withheld; see the code for where it was thrown)` : "unknown error";
}

async function claim(source: SecurityDataSource): Promise<boolean> {
  for (let i = 0; i < CLAIM_TRIES; i++) {
    if (await claimSourceForSeed(source)) return true;
    console.log(`  ${source}: the daily refresh is loading it right now; waiting 30 seconds (${i + 1}/${CLAIM_TRIES})`);
    await new Promise((r) => setTimeout(r, CLAIM_WAIT_MS));
  }
  return false;
}

async function seedOsv(source: OsvSource): Promise<void> {
  const eco = ecosystemOf(source);
  const state = await readState(source);
  const firstLoad = !state?.lastSuccessAt;

  console.log(`  ${source}: downloading the bulk export`);
  const zip = await fetchBytes(osvBulkUrl(eco), { maxBytes: MAX_BYTES.bulk, timeoutMs: FETCH_TIMEOUT_MS.bulk });
  const entries = listZipEntries(zip).filter((e) => e.name.endsWith(".json"));
  console.log(`  ${source}: ${(zip.length / 1e6).toFixed(1)} MB, ${entries.length} records`);

  const skipped: Record<string, number> = {};
  const totals = { added: 0, modified: 0, withdrawn: 0, unchanged: 0 };
  let newest = 0;
  let batch: SlimAdvisory[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    const w = await writeAdvisories(source, batch, { logChanges: !firstLoad });
    totals.added += w.added;
    totals.modified += w.modified;
    totals.withdrawn += w.withdrawn;
    totals.unchanged += w.unchanged;
    batch = [];
    await heartbeat(source);
  };

  for (let i = 0; i < entries.length; i++) {
    let bytes: Buffer;
    try {
      bytes = readZipEntry(zip, entries[i], MAX_BYTES.record);
    } catch {
      skipped.unreadable = (skipped.unreadable ?? 0) + 1;
      continue;
    }
    const parsed = parseOsvRecordBytes(bytes);
    if (!parsed.ok) {
      skipped[parsed.reason] = (skipped[parsed.reason] ?? 0) + 1;
      continue;
    }
    newest = Math.max(newest, parsed.advisory.modifiedAt.getTime());
    batch.push(parsed.advisory);
    if (batch.length >= BATCH) await flush();
    if ((i + 1) % 20_000 === 0) console.log(`  ${source}: ${i + 1} of ${entries.length} read`);
  }
  await flush();
  if (newest === 0) throw new Error(`${source}: the export held no record in scope`);

  // Hand over to the daily refresh: it reads the change list from a little
  // before the newest record in this export. Never move an existing cursor back.
  const ts = normTs(new Date(newest - OVERLAP_MS).toISOString());
  if (!ts) throw new Error(`${source}: could not form a cursor`);
  const next = { ts, id: "" };
  const current = decodeCursor(state?.cursor ?? null);
  if (!current || compareEntries(next, current) > 0) await setCursor(source, encodeCursor(next));

  console.log(`  ${source}: added ${totals.added}, updated ${totals.modified + totals.withdrawn}, already current ${totals.unchanged}, skipped ${JSON.stringify(skipped)}`);
}

async function main(sources: readonly SecurityDataSource[]): Promise<number> {
  await ensureStateRows();
  let failed = 0;
  for (const source of sources) {
    const started = Date.now();
    console.log(`${source}: starting`);
    if (!(await claim(source))) {
      console.log(`${source}: could not take the source from the daily refresh; run this again later`);
      failed++;
      continue;
    }
    try {
      await markAttempt(source);
      if (source.startsWith("osv:")) await seedOsv(source as OsvSource);
      else await runSource(source, Number.POSITIVE_INFINITY, {});
      await recordSuccess(source);
      console.log(`${source}: done in ${((Date.now() - started) / 1000).toFixed(0)} s`);
    } catch (err) {
      failed++;
      await recordFailure(source, "security_data_unavailable");
      console.log(`${source}: FAILED, stored data left as it was. ${describe(err)}`);
    } finally {
      await releaseSource(source);
    }
  }
  console.log(failed === 0 ? "All requested sources loaded." : `${failed} source(s) did not load. Run the same command again to retry them.`);
  return failed === 0 ? 0 : 1;
}

/** Runs the seed for the given sources, closes the pool, and exits. Called by seed.ts once its checks pass. */
export async function runSeed(sources: readonly SecurityDataSource[]): Promise<never> {
  try {
    const code = await main(sources);
    await pool.end();
    process.exit(code);
  } catch (err) {
    console.error(`Stopped: ${describe(err)}`);
    await pool.end().catch(() => undefined);
    process.exit(1);
  }
}
