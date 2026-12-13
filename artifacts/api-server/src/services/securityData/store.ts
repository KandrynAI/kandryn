/**
 * The database half of the security data job (SD-1a): the per-source state
 * row and its claim, and the writes for each source.
 *
 * Platform tables (0059): no user id, because nothing here is a customer's.
 * Writes are idempotent: an advisory whose stored `modified_at` is not older
 * than the incoming one is left untouched, and the three small feeds are
 * upserted and then trimmed in one transaction, so running a load twice
 * leaves the same rows.
 */
import { db, securityAdvisoriesTable, securityAdvisoryPackagesTable, securityDataChangeLogTable, securityDataStateTable, securityEpssTable, securityKevTable, securityLifecycleTable } from "@workspace/db";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { EpssRow, KevRow, LifecycleRow } from "./feedParse.js";
import type { SlimAdvisory } from "./osvParse.js";
import { ALL_SOURCES, ecosystemOf, type OsvSource, type SecurityDataSource } from "./sources.js";
import type { FailureCode } from "../failureCopy.js";

/** A claim older than this is presumed dead and can be retaken. Shorter than a tick, like the model check's. */
export const SECURITY_CLAIM_STALE_MINUTES = 4;
/** A source is due again this long after its last success. */
export const SECURITY_DUE_HOURS = 24;

export type StateRow = typeof securityDataStateTable.$inferSelect;

export async function ensureStateRows(): Promise<void> {
  await db
    .insert(securityDataStateTable)
    .values(ALL_SOURCES.map((source) => ({ source })))
    .onConflictDoNothing({ target: securityDataStateTable.source });
}

export async function readStates(): Promise<StateRow[]> {
  return db.select().from(securityDataStateTable);
}

export async function readState(source: SecurityDataSource): Promise<StateRow | null> {
  const [row] = await db.select().from(securityDataStateTable).where(eq(securityDataStateTable.source, source));
  return row ?? null;
}

/**
 * The claim, exported so it can be raced directly. One conditional UPDATE:
 * true for exactly one caller while the source is due and unclaimed (or its
 * claim is stale). npm is never due through here until the seed script has
 * loaded it once: walking 234,000 records one request at a time is the job
 * of the bulk export, not of a five-minute tick.
 */
export async function claimSource(source: SecurityDataSource): Promise<boolean> {
  const claimed = await db.execute(
    sql`UPDATE security_data_state SET claimed_at = now()
        WHERE source = ${source}
          AND (claimed_at IS NULL OR claimed_at < now() - interval '${sql.raw(String(SECURITY_CLAIM_STALE_MINUTES))} minutes')
          AND (last_success_at IS NULL OR last_success_at < now() - interval '${sql.raw(String(SECURITY_DUE_HOURS))} hours')
          AND NOT (source = 'osv:npm' AND cursor IS NULL)
        RETURNING source`,
  );
  return claimed.rows.length > 0;
}

/**
 * The seed script's claim: ignores whether the source is due (an operator
 * asked for it), but never takes a live claim from a running tick.
 */
export async function claimSourceForSeed(source: SecurityDataSource): Promise<boolean> {
  const claimed = await db.execute(
    sql`UPDATE security_data_state SET claimed_at = now()
        WHERE source = ${source}
          AND (claimed_at IS NULL OR claimed_at < now() - interval '${sql.raw(String(SECURITY_CLAIM_STALE_MINUTES))} minutes')
        RETURNING source`,
  );
  return claimed.rows.length > 0;
}

/** Keeps a long-running holder's claim from going stale. */
export async function heartbeat(source: SecurityDataSource): Promise<void> {
  await db.update(securityDataStateTable).set({ claimedAt: new Date() }).where(eq(securityDataStateTable.source, source));
}

export async function releaseSource(source: SecurityDataSource): Promise<void> {
  await db.update(securityDataStateTable).set({ claimedAt: null }).where(eq(securityDataStateTable.source, source));
}

export async function markAttempt(source: SecurityDataSource): Promise<void> {
  await db.update(securityDataStateTable).set({ lastAttemptAt: new Date() }).where(eq(securityDataStateTable.source, source));
}

async function countFor(source: SecurityDataSource): Promise<number> {
  if (source.startsWith("osv:")) {
    const r = await db.execute(
      sql`SELECT count(DISTINCT advisory_id)::int AS n FROM security_advisory_packages WHERE ecosystem = ${ecosystemOf(source as OsvSource)}`,
    );
    return Number((r.rows[0] as { n: number }).n);
  }
  const table = source === "kev" ? securityKevTable : source === "epss" ? securityEpssTable : securityLifecycleTable;
  const r = await db.select({ n: sql<number>`count(*)::int` }).from(table);
  return Number(r[0].n);
}

/** A finished load. Only this moves `last_success_at`, the "data as of" date. */
export async function recordSuccess(source: SecurityDataSource): Promise<void> {
  const recordCount = await countFor(source);
  await db
    .update(securityDataStateTable)
    .set({ lastSuccessAt: new Date(), lastErrorCode: null, consecutiveFailures: 0, alertedAt: null, recordCount })
    .where(eq(securityDataStateTable.source, source));
}

/** A failed attempt. The data already stored is left exactly as it was. */
export async function recordFailure(source: SecurityDataSource, code: FailureCode): Promise<void> {
  await db
    .update(securityDataStateTable)
    .set({ lastErrorCode: code, consecutiveFailures: sql`${securityDataStateTable.consecutiveFailures} + 1` })
    .where(eq(securityDataStateTable.source, source));
}

export async function markAlerted(sources: readonly SecurityDataSource[]): Promise<void> {
  if (sources.length === 0) return;
  await db.update(securityDataStateTable).set({ alertedAt: new Date() }).where(inArray(securityDataStateTable.source, [...sources]));
}

export async function setCursor(source: SecurityDataSource, cursor: string): Promise<void> {
  await db.update(securityDataStateTable).set({ cursor }).where(eq(securityDataStateTable.source, source));
}

// ── Advisories ───────────────────────────────────────────────────────────────

export interface WriteResult {
  added: number;
  modified: number;
  withdrawn: number;
  unchanged: number;
}

const PACKAGE_INSERT_ROWS = 500;

/**
 * Write one batch of parsed advisories and, in the same transaction, move the
 * source's cursor. New records are inserted in bulk; a record whose stored
 * copy is older is updated in place (its id never changes, so later tables
 * that reference it keep their rows) and its packages replaced. A record whose
 * stored copy is as new or newer is left alone. `logChanges` is false during
 * a source's first load: the change log records what changed after it.
 */
export async function writeAdvisories(
  source: OsvSource,
  batch: readonly SlimAdvisory[],
  opts: { logChanges: boolean; cursor?: string },
): Promise<WriteResult> {
  const result: WriteResult = { added: 0, modified: 0, withdrawn: 0, unchanged: 0 };
  // Newest copy of each id within the batch.
  const byId = new Map<string, SlimAdvisory>();
  for (const a of batch) {
    const prev = byId.get(a.advisoryId);
    if (!prev || prev.modifiedAt < a.modifiedAt) byId.set(a.advisoryId, a);
  }
  const incoming = [...byId.values()];

  await db.transaction(async (tx) => {
    const existing = incoming.length
      ? await tx
          .select({
            id: securityAdvisoriesTable.id,
            advisoryId: securityAdvisoriesTable.advisoryId,
            modifiedAt: securityAdvisoriesTable.modifiedAt,
            withdrawnAt: securityAdvisoriesTable.withdrawnAt,
          })
          .from(securityAdvisoriesTable)
          .where(inArray(securityAdvisoriesTable.advisoryId, incoming.map((a) => a.advisoryId)))
      : [];
    const stored = new Map(existing.map((e) => [e.advisoryId, e]));

    const fresh: SlimAdvisory[] = [];
    const changed: Array<{ id: number; adv: SlimAdvisory; change: "modified" | "withdrawn" }> = [];
    for (const adv of incoming) {
      const ex = stored.get(adv.advisoryId);
      if (!ex) fresh.push(adv);
      else if (ex.modifiedAt.getTime() >= adv.modifiedAt.getTime()) result.unchanged++;
      else changed.push({ id: ex.id, adv, change: adv.withdrawnAt && !ex.withdrawnAt ? "withdrawn" : "modified" });
    }

    const packageRows: Array<typeof securityAdvisoryPackagesTable.$inferInsert> = [];
    const logRows: Array<typeof securityDataChangeLogTable.$inferInsert> = [];

    if (fresh.length) {
      // A concurrent writer may have inserted the same id since the read above
      // (one advisory can sit in two ecosystems' lists). Its content is the
      // same record, so a conflict is skipped, not retried.
      const inserted = await tx
        .insert(securityAdvisoriesTable)
        .values(fresh.map((a) => advisoryValues(a)))
        .onConflictDoNothing({ target: securityAdvisoriesTable.advisoryId })
        .returning({ id: securityAdvisoriesTable.id, advisoryId: securityAdvisoriesTable.advisoryId });
      const idOf = new Map(inserted.map((r) => [r.advisoryId, r.id]));
      for (const a of fresh) {
        const id = idOf.get(a.advisoryId);
        if (id == null) {
          result.unchanged++;
          continue;
        }
        result.added++;
        for (const p of a.packages) packageRows.push(packageValues(id, p));
        logRows.push({ source, change: a.withdrawnAt ? "withdrawn" : "added", recordId: a.advisoryId });
      }
    }

    for (const c of changed) {
      await tx
        .update(securityAdvisoriesTable)
        .set({ ...advisoryValues(c.adv), updatedAt: new Date() })
        .where(eq(securityAdvisoriesTable.id, c.id));
      if (c.change === "withdrawn") result.withdrawn++;
      else result.modified++;
      logRows.push({ source, change: c.change, recordId: c.adv.advisoryId });
      for (const p of c.adv.packages) packageRows.push(packageValues(c.id, p));
    }
    if (changed.length) {
      await tx
        .delete(securityAdvisoryPackagesTable)
        .where(inArray(securityAdvisoryPackagesTable.advisoryId, changed.map((c) => c.id)));
    }

    for (let i = 0; i < packageRows.length; i += PACKAGE_INSERT_ROWS) {
      await tx.insert(securityAdvisoryPackagesTable).values(packageRows.slice(i, i + PACKAGE_INSERT_ROWS));
    }
    if (opts.logChanges && logRows.length) await tx.insert(securityDataChangeLogTable).values(logRows);
    if (opts.cursor) {
      await tx.update(securityDataStateTable).set({ cursor: opts.cursor }).where(eq(securityDataStateTable.source, source));
    }
  });
  return result;
}

function advisoryValues(a: SlimAdvisory): typeof securityAdvisoriesTable.$inferInsert {
  return {
    advisoryId: a.advisoryId,
    source: "osv",
    isMalicious: a.isMalicious,
    aliases: a.aliases,
    summary: a.summary,
    severity: a.severity,
    cvssVector: a.cvssVector,
    cweIds: a.cweIds,
    publishedAt: a.publishedAt,
    modifiedAt: a.modifiedAt,
    withdrawnAt: a.withdrawnAt,
  };
}

function packageValues(advisoryId: number, p: SlimAdvisory["packages"][number]): typeof securityAdvisoryPackagesTable.$inferInsert {
  return { advisoryId, ecosystem: p.ecosystem, name: p.name, ranges: p.ranges, versions: p.versions, seq: p.seq };
}

// ── The three small feeds ────────────────────────────────────────────────────

const ROWS_PER_INSERT = 1000;

/** Replace the exploited list in one transaction: upsert the catalog, then drop what it no longer lists. */
export async function replaceKev(catalogVersion: string, rows: readonly KevRow[]): Promise<void> {
  await db.transaction(async (tx) => {
    for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
      await tx
        .insert(securityKevTable)
        .values(rows.slice(i, i + ROWS_PER_INSERT).map((r) => ({ ...r, catalogVersion })))
        .onConflictDoUpdate({
          target: securityKevTable.cveId,
          set: {
            dateAdded: sql`excluded.date_added`,
            dueDate: sql`excluded.due_date`,
            ransomwareUse: sql`excluded.ransomware_use`,
            cweIds: sql`excluded.cwe_ids`,
            catalogVersion: sql`excluded.catalog_version`,
          },
        });
    }
    await tx.delete(securityKevTable).where(ne(securityKevTable.catalogVersion, catalogVersion));
  });
}

/** CVE ids the scores are kept for: those our advisories alias, and those on the exploited list. */
export async function knownCveIds(): Promise<Set<string>> {
  const r = await db.execute(
    sql`SELECT DISTINCT a AS cve FROM security_advisories, unnest(aliases) AS a WHERE a LIKE 'CVE-%'
        UNION SELECT cve_id AS cve FROM security_kev`,
  );
  return new Set((r.rows as Array<{ cve: string }>).map((x) => x.cve));
}

/** Replace the scores in one transaction: upsert today's, then drop rows from any other day. */
export async function replaceEpss(asOf: string, rows: readonly EpssRow[]): Promise<void> {
  await db.transaction(async (tx) => {
    for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
      await tx
        .insert(securityEpssTable)
        .values(rows.slice(i, i + ROWS_PER_INSERT).map((r) => ({ ...r, asOf })))
        .onConflictDoUpdate({
          target: securityEpssTable.cveId,
          set: { score: sql`excluded.score`, percentile: sql`excluded.percentile`, asOf: sql`excluded.as_of` },
        });
    }
    await tx.delete(securityEpssTable).where(ne(securityEpssTable.asOf, asOf));
  });
}

/** Replace every loaded product's cycles in one transaction. */
export async function replaceLifecycle(products: readonly string[], rows: readonly LifecycleRow[]): Promise<void> {
  const loadedAt = new Date();
  await db.transaction(async (tx) => {
    for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
      await tx
        .insert(securityLifecycleTable)
        .values(rows.slice(i, i + ROWS_PER_INSERT).map((r) => ({ ...r, updatedAt: loadedAt })))
        .onConflictDoUpdate({
          target: [securityLifecycleTable.product, securityLifecycleTable.cycle],
          set: {
            releaseDate: sql`excluded.release_date`,
            supportUntil: sql`excluded.support_until`,
            eolDate: sql`excluded.eol_date`,
            eolFlag: sql`excluded.eol_flag`,
            latest: sql`excluded.latest`,
            lts: sql`excluded.lts`,
            updatedAt: sql`excluded.updated_at`,
          },
        });
    }
    // Cycles a loaded product no longer lists, and products no longer in the mapping.
    await tx
      .delete(securityLifecycleTable)
      .where(and(inArray(securityLifecycleTable.product, [...products]), ne(securityLifecycleTable.updatedAt, loadedAt)));
    await tx.delete(securityLifecycleTable).where(sql`${securityLifecycleTable.product} <> ALL(${`{${products.join(",")}}`}::text[])`);
  });
}
