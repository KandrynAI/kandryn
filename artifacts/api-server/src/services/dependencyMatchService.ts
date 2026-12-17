import { and, desc, eq, sql } from "drizzle-orm";
import { db, dependencyFindingsTable, dependencySnapshotsTable, repositoriesTable } from "@workspace/db";
import { logger } from "../lib/logger.js";
import { NOT_BEING_DELETED_SQL } from "./projectDelete.js";
import { describeFailure, type FailureCopy } from "./failureCopy.js";
import { ECOSYSTEM_SPECS, ecosystemSpec, normalizeName, type EcosystemSpec } from "./dependencies/ecosystems.js";
import {
  compareFindings,
  lifecycleCheck,
  matchPackage,
  type LifecycleResult,
  type LifecycleRow,
  type Match,
  type MatchState,
} from "./dependencies/matchCore.js";
import type { StackVersions } from "./dependencies/types.js";
import { inventorySummary, type CheckedRepo, type InventorySummary } from "./dependencyInventoryService.js";
import { advisoryLink } from "./dependencies/advisoryLink.js";

/**
 * Matching dependency inventories against the vulnerability data, db half
 * (SD-1c). The decisions are in `dependencies/matchCore.ts` (pure); this
 * reads the rows, writes the findings and keeps the claim.
 *
 * Local only: SQL over SD-1a's copy of the public data and SD-1b's
 * inventory, and code. No model is called and nothing derived from a
 * customer repository leaves Kandryn.
 *
 * Runs in the dispatcher (step 12), never inside a request: after a new
 * inventory read (a snapshot with no match yet), and after a data refresh
 * (the snapshot's `match_cursor` is behind the change log), when only the
 * packages named by the changed advisories are matched again. One claim per
 * repository (`repositories.dependencies_match_claimed_at`, 0069), taken by
 * a single conditional UPDATE that also requires the repository to still be
 * due, so two ticks never match one repository at once. Never for a project
 * being deleted (TA-8).
 */

/** A claim older than this belongs to a match that died. */
export const MATCH_CLAIM_STALE_MINUTES = 10;
/** A failed match is tried again after this long. */
export const MATCH_RETRY_MINUTES = 60;
/** Repositories looked at per tick. */
const BATCH = 10;
/** Names per lookup statement. */
const NAME_CHUNK = 500;
/** Rows per insert statement. */
const INSERT_CHUNK = 1_000;
/** Rows a reader is sent; the rest are counted. */
export const FINDINGS_SHOWN = 2_000;
/** Vulnerability data older than this, for any source a result used, gets an amber line. */
export const DATA_STALE_DAYS = 3;

/** Strongest first: two entries of one advisory for one package keep the stronger. */
const STATE_RANK: Record<MatchState, number> = { affected: 3, possibly_affected: 2, not_comparable: 1 };

/** The latest snapshot that can be matched: read completely or partly. */
const LATEST_MATCHABLE = (repoAlias: string) =>
  sql.raw(`(SELECT s.id FROM dependency_snapshots s
     WHERE s.repository_id = ${repoAlias}.id AND s.user_id = ${repoAlias}.user_id
       AND s.status IN ('ready','partial')
     ORDER BY s.created_at DESC, s.id DESC LIMIT 1)`);

/** Whether a repository's latest matchable snapshot needs a match, written over alias `r`. */
const DUE_SQL = sql`EXISTS (
  SELECT 1 FROM dependency_snapshots m
   WHERE m.id = ${LATEST_MATCHABLE("r")}
     AND (m.matched_at IS NULL
          OR (m.match_error_code IS NOT NULL
              AND m.matched_at < now() - make_interval(mins => ${MATCH_RETRY_MINUTES}))
          OR (m.match_error_code IS NULL
              AND COALESCE(m.match_cursor, 0) < (SELECT COALESCE(max(id), 0) FROM security_data_change_log))))`;

const NOT_DELETING = sql`NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = r.project_id AND NOT ${NOT_BEING_DELETED_SQL})`;

export async function dueMatchRepositories(limit: number = BATCH): Promise<number[]> {
  const rows = await db.execute<{ id: number }>(sql`
    SELECT r.id FROM repositories r
     WHERE ${NOT_DELETING}
       AND (r.dependencies_match_claimed_at IS NULL
            OR r.dependencies_match_claimed_at < now() - make_interval(mins => ${MATCH_CLAIM_STALE_MINUTES}))
       AND ${DUE_SQL}
     ORDER BY r.id
     LIMIT ${limit}`);
  return rows.rows.map((r) => r.id);
}

export type MatchClaim = { id: number; userId: string };

/** One conditional UPDATE: a fresh claim, a project not being deleted, and still due. */
export async function claimMatch(repoId: number): Promise<MatchClaim | null> {
  const rows = await db.execute<{ id: number; user_id: string }>(sql`
    UPDATE repositories r
       SET dependencies_match_claimed_at = now()
     WHERE r.id = ${repoId}
       AND (r.dependencies_match_claimed_at IS NULL
            OR r.dependencies_match_claimed_at < now() - make_interval(mins => ${MATCH_CLAIM_STALE_MINUTES}))
       AND ${NOT_DELETING}
       AND ${DUE_SQL}
     RETURNING r.id, r.user_id`);
  const row = rows.rows[0];
  return row ? { id: row.id, userId: row.user_id } : null;
}

async function releaseMatch(repoId: number): Promise<void> {
  await db.update(repositoriesTable).set({ dependenciesMatchClaimedAt: null }).where(eq(repositoriesTable.id, repoId));
}

async function maxChangeId(): Promise<number> {
  const r = await db.execute<{ m: number }>(sql`SELECT COALESCE(max(id), 0)::int AS m FROM security_data_change_log`);
  return Number(r.rows[0]?.m ?? 0);
}

interface InvRow {
  id: number;
  ecosystem: string;
  name: string;
  version: string;
  exact: boolean;
}

async function loadInventory(snapshotId: number, userId: string): Promise<InvRow[]> {
  const r = await db.execute<{ id: number; ecosystem: string; name: string; version: string; version_exact: boolean }>(sql`
    SELECT id, ecosystem, name, version, version_exact FROM repository_dependencies
     WHERE snapshot_id = ${snapshotId} AND user_id = ${userId}`);
  return r.rows.map((x) => ({ id: x.id, ecosystem: x.ecosystem, name: x.name, version: x.version, exact: x.version_exact }));
}

interface AdvisoryEntry {
  advisoryId: number;
  key: string;
  ranges: unknown;
  versions: unknown;
}

function nameExpr(spec: EcosystemSpec) {
  if (spec.nameKey === "lower") return sql`lower(ap.name)`;
  if (spec.nameKey === "pep503") return sql`lower(regexp_replace(ap.name, '[-_.]+', '-', 'g'))`;
  return sql`ap.name`;
}

/** Text values as one parameter, never spliced: `IN (SELECT jsonb_array_elements_text(...))`. */
function textSet(values: readonly string[]) {
  return sql`(SELECT jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;
}

/**
 * The current, not withdrawn, advisory entries for these names in one
 * ecosystem, through the name index for that ecosystem's rule. Optionally
 * only for some advisories (an incremental match).
 */
async function advisoryEntries(spec: EcosystemSpec, keys: string[], onlyAdvisories?: number[]): Promise<AdvisoryEntry[]> {
  const out: AdvisoryEntry[] = [];
  const expr = nameExpr(spec);
  const only = onlyAdvisories
    ? sql`AND ap.advisory_id IN (SELECT (jsonb_array_elements_text(${JSON.stringify(onlyAdvisories.map(String))}::jsonb))::int)`
    : sql``;
  for (let i = 0; i < keys.length; i += NAME_CHUNK) {
    const chunk = keys.slice(i, i + NAME_CHUNK);
    const r = await db.execute<{ advisory_id: number; k: string; ranges: unknown; versions: unknown }>(sql`
      SELECT ap.advisory_id, ${expr} AS k, ap.ranges, ap.versions
        FROM security_advisory_packages ap
        JOIN security_advisories a ON a.id = ap.advisory_id AND a.withdrawn_at IS NULL
       WHERE ap.ecosystem = ${spec.dataName}
         AND ${expr} IN ${textSet(chunk)}
         ${only}`);
    for (const x of r.rows) out.push({ advisoryId: x.advisory_id, key: x.k, ranges: x.ranges, versions: x.versions });
  }
  return out;
}

type FindingRow = { dependencyId: number; advisoryId: number; state: MatchState; fixedVersion: string | null };

/** Match these inventory rows against the advisories found for their names. */
async function computeFindings(
  inv: InvRow[],
  onlyAdvisories?: number[],
): Promise<{ findings: FindingRow[]; packagesMatched: number }> {
  const merged = new Map<string, FindingRow>();
  const touched = new Set<number>();
  for (const spec of ECOSYSTEM_SPECS) {
    const byKey = new Map<string, InvRow[]>();
    for (const row of inv) {
      if (row.ecosystem !== spec.ecosystem) continue;
      const k = normalizeName(spec.nameKey, row.name);
      byKey.set(k, [...(byKey.get(k) ?? []), row]);
    }
    if (!byKey.size) continue;
    const entries = await advisoryEntries(spec, [...byKey.keys()], onlyAdvisories);
    for (const e of entries) {
      for (const row of byKey.get(e.key) ?? []) {
        touched.add(row.id);
        const m: Match | null = matchPackage(spec, { version: row.version, exact: row.exact }, e);
        if (!m) continue;
        const id = `${row.id}:${e.advisoryId}`;
        const prev = merged.get(id);
        if (!prev || STATE_RANK[m.state] > STATE_RANK[prev.state]) {
          merged.set(id, { dependencyId: row.id, advisoryId: e.advisoryId, state: m.state, fixedVersion: m.fixedVersion });
        }
      }
    }
  }
  return { findings: [...merged.values()], packagesMatched: touched.size };
}

async function insertFindings(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  repoId: number,
  userId: string,
  snapshotId: number,
  rows: FindingRow[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    await tx.insert(dependencyFindingsTable).values(
      rows.slice(i, i + INSERT_CHUNK).map((f) => ({
        userId,
        repositoryId: repoId,
        snapshotId,
        dependencyId: f.dependencyId,
        advisoryId: f.advisoryId,
        state: f.state,
        fixedVersion: f.fixedVersion,
      })),
    );
  }
}

export interface MatchOutcome {
  repoId: number;
  snapshotId: number;
  mode: "full" | "incremental";
  packagesMatched: number;
  findings: number;
  advisoriesChanged: number;
  ms: number;
  failed?: boolean;
}

/**
 * Match one claimed repository's latest matchable snapshot. A first match
 * (or one after a failure) is full; otherwise only the advisories the
 * change log names since the snapshot's cursor are matched again. Never
 * throws: a failure lands on the snapshot as a code, logged with the
 * reference the reader is shown.
 */
export async function matchClaimedRepository(claim: MatchClaim): Promise<MatchOutcome | null> {
  const started = Date.now();
  const [snap] = await db
    .select({
      id: dependencySnapshotsTable.id,
      matchedAt: dependencySnapshotsTable.matchedAt,
      matchCursor: dependencySnapshotsTable.matchCursor,
      matchErrorCode: dependencySnapshotsTable.matchErrorCode,
    })
    .from(dependencySnapshotsTable)
    .where(
      and(
        eq(dependencySnapshotsTable.repositoryId, claim.id),
        eq(dependencySnapshotsTable.userId, claim.userId),
        sql`${dependencySnapshotsTable.status} IN ('ready','partial')`,
      ),
    )
    .orderBy(desc(dependencySnapshotsTable.createdAt), desc(dependencySnapshotsTable.id))
    .limit(1);
  if (!snap) return null;
  const full = snap.matchedAt == null || snap.matchErrorCode != null || snap.matchCursor == null;
  try {
    // Read the cursor BEFORE matching: a change landing mid-match is applied next time.
    const cursor = await maxChangeId();
    if (full) {
      const inv = await loadInventory(snap.id, claim.userId);
      const { findings, packagesMatched } = await computeFindings(inv);
      await db.transaction(async (tx) => {
        await tx
          .delete(dependencyFindingsTable)
          .where(and(eq(dependencyFindingsTable.snapshotId, snap.id), eq(dependencyFindingsTable.userId, claim.userId)));
        await insertFindings(tx, claim.id, claim.userId, snap.id, findings);
        await tx
          .update(dependencySnapshotsTable)
          .set({ matchedAt: new Date(), matchCursor: cursor, matchErrorCode: null })
          .where(eq(dependencySnapshotsTable.id, snap.id));
      });
      const out = { repoId: claim.id, snapshotId: snap.id, mode: "full" as const, packagesMatched, findings: findings.length, advisoriesChanged: 0, ms: Date.now() - started };
      logger.info(out, "Dependency match");
      return out;
    }

    const changed = await db.execute<{ id: number }>(sql`
      SELECT DISTINCT a.id FROM security_data_change_log c
        JOIN security_advisories a ON a.advisory_id = c.record_id
       WHERE c.id > ${snap.matchCursor} AND c.id <= ${cursor}`);
    const ids = changed.rows.map((r) => Number(r.id));
    let packagesMatched = 0;
    let written = 0;
    if (ids.length) {
      const inv = await loadInventory(snap.id, claim.userId);
      const res = await computeFindings(inv, ids);
      packagesMatched = res.packagesMatched;
      written = res.findings.length;
      await db.transaction(async (tx) => {
        await tx.execute(sql`
          DELETE FROM dependency_findings
           WHERE snapshot_id = ${snap.id} AND user_id = ${claim.userId}
             AND advisory_id IN (SELECT (jsonb_array_elements_text(${JSON.stringify(ids.map(String))}::jsonb))::int)`);
        await insertFindings(tx, claim.id, claim.userId, snap.id, res.findings);
        await tx
          .update(dependencySnapshotsTable)
          .set({ matchedAt: new Date(), matchCursor: cursor })
          .where(eq(dependencySnapshotsTable.id, snap.id));
      });
    } else {
      await db
        .update(dependencySnapshotsTable)
        .set({ matchedAt: new Date(), matchCursor: cursor })
        .where(eq(dependencySnapshotsTable.id, snap.id));
    }
    const out = { repoId: claim.id, snapshotId: snap.id, mode: "incremental" as const, packagesMatched, findings: written, advisoriesChanged: ids.length, ms: Date.now() - started };
    logger.info(out, "Dependency match");
    return out;
  } catch (err) {
    logger.warn({ repoId: claim.id, snapshotId: snap.id, reference: matchReference(snap.id), err }, "Dependency match failed");
    await db
      .update(dependencySnapshotsTable)
      .set({ matchedAt: new Date(), matchCursor: null, matchErrorCode: "dependency_match_failed" })
      .where(eq(dependencySnapshotsTable.id, snap.id))
      .catch(() => undefined);
    return { repoId: claim.id, snapshotId: snap.id, mode: full ? "full" : "incremental", packagesMatched: 0, findings: 0, advisoriesChanged: 0, ms: Date.now() - started, failed: true };
  }
}

/** What a reader quotes; the log line for the failure carries the same. */
export function matchReference(snapshotId: number): string {
  return `dep-${snapshotId}`;
}

/** Dispatcher step 12: match what is due, starting nothing after `deadline`. Never throws. */
export async function dispatchDependencyMatches(deadline: number): Promise<MatchOutcome[]> {
  const done: MatchOutcome[] = [];
  for (const repoId of await dueMatchRepositories(BATCH)) {
    if (Date.now() >= deadline) break;
    const claim = await claimMatch(repoId);
    if (!claim) continue;
    try {
      const out = await matchClaimedRepository(claim);
      if (out) done.push(out);
    } finally {
      await releaseMatch(repoId).catch((err) => logger.warn({ repoId, err }, "Dependency match claim not released"));
    }
  }
  return done;
}

// ---------------------------------------------------------------------------
// Reading the result. The route has already decided the caller may read the
// repository's project (repositoryAccess); rows are read by the repository
// and the user id they were stored under.

export interface FindingView {
  package: string;
  ecosystem: string;
  version: string;
  versionExact: boolean;
  state: MatchState;
  advisoryId: string;
  /** Built from the advisory id against a fixed host list; never a URL from the data. */
  link: string | null;
  /** The advisory's own summary. Untrusted text: drawn as plain text only. */
  summary: string | null;
  /** As the data gives it; null is "Not rated". */
  severity: string | null;
  fixedVersion: string | null;
  exploited: boolean;
  /** Exploit likelihood, 0 to 1, when the data has a score. */
  epss: number | null;
  malicious: boolean;
  /** true direct, false indirect, null not known. */
  direct: boolean | null;
  file: string;
}

export interface DataSourceAge {
  source: string;
  label: string;
  lastSuccessAt: string | null;
  ageDays: number | null;
}

export interface FindingsResult {
  inventory: InventorySummary;
  /** The snapshot the findings belong to: the latest read completely or partly. */
  matched: {
    snapshotId: number;
    readAt: string;
    commit: string | null;
    status: "ready" | "partial";
    /** Files that could not be read in that snapshot. */
    unreadFiles: number;
    matchedAt: string | null;
    state: "not_matched" | "matched" | "failed";
    failure: (FailureCopy & { reference: string }) | null;
  } | null;
  matching: boolean;
  totals: {
    packages: number;
    affected: number;
    possiblyAffected: number;
    notComparable: number;
    exploited: number;
    malicious: number;
    pastEndOfLife: number;
    endingSoon: number;
    notCheckedPackages: number;
    notCheckedFiles: number;
  };
  findings: FindingView[];
  findingsNotShown: number;
  ecosystems: Array<{ ecosystem: string; label: string; packages: number; checked: boolean }>;
  notCheckedFiles: Array<{ path: string; kind: string }>;
  lifecycle: LifecycleResult[];
  data: { refreshedAt: string | null; stale: DataSourceAge[]; neverLoaded: DataSourceAge[] };
}

const SOURCE_LABEL: Record<string, string> = {
  kev: "known exploited list",
  epss: "exploit likelihood scores",
  eol: "end-of-life dates",
};

function sourceLabel(source: string): string {
  return SOURCE_LABEL[source] ?? `${source.replace(/^osv:/, "")} advisories`;
}

const pkgKey = (r: { ecosystem: string; package: string; version: string }) => `${r.ecosystem}\u0000${r.package}\u0000${r.version}`;

export async function dependencyFindings(checked: CheckedRepo, now: Date = new Date()): Promise<FindingsResult | null> {
  const inventory = await inventorySummary(checked);
  if (!inventory) return null;
  // M-1: nothing to check, and nothing shown as if it had been.
  if (inventory.status === "not_applicable") {
    return {
      inventory,
      matched: null,
      matching: false,
      totals: { packages: 0, affected: 0, possiblyAffected: 0, notComparable: 0, exploited: 0, malicious: 0, pastEndOfLife: 0, endingSoon: 0, notCheckedPackages: 0, notCheckedFiles: 0 },
      findings: [],
      findingsNotShown: 0,
      ecosystems: [],
      notCheckedFiles: [],
      lifecycle: [],
      data: { refreshedAt: null, stale: [], neverLoaded: [] },
    };
  }
  const userId = checked.userId;

  const [repo] = await db
    .select({ claimedAt: repositoriesTable.dependenciesMatchClaimedAt, stackProfile: repositoriesTable.stackProfile })
    .from(repositoriesTable)
    .where(and(eq(repositoriesTable.id, checked.id), eq(repositoriesTable.userId, userId)));
  const matching =
    repo?.claimedAt != null && repo.claimedAt.getTime() > now.getTime() - MATCH_CLAIM_STALE_MINUTES * 60_000;

  const [snap] = await db
    .select()
    .from(dependencySnapshotsTable)
    .where(
      and(
        eq(dependencySnapshotsTable.repositoryId, checked.id),
        eq(dependencySnapshotsTable.userId, userId),
        sql`${dependencySnapshotsTable.status} IN ('ready','partial')`,
      ),
    )
    .orderBy(desc(dependencySnapshotsTable.createdAt), desc(dependencySnapshotsTable.id))
    .limit(1);

  const empty: FindingsResult["totals"] = {
    packages: 0,
    affected: 0,
    possiblyAffected: 0,
    notComparable: 0,
    exploited: 0,
    malicious: 0,
    pastEndOfLife: 0,
    endingSoon: 0,
    notCheckedPackages: 0,
    notCheckedFiles: 0,
  };
  if (!snap) {
    return { inventory, matched: null, matching, totals: empty, findings: [], findingsNotShown: 0, ecosystems: [], notCheckedFiles: [], lifecycle: [], data: { refreshedAt: null, stale: [], neverLoaded: [] } };
  }

  // Packages read, per ecosystem, counted as distinct name and version.
  const eco = await db.execute<{ ecosystem: string; n: number }>(sql`
    SELECT ecosystem, count(DISTINCT (name, version))::int AS n FROM repository_dependencies
     WHERE snapshot_id = ${snap.id} AND user_id = ${userId}
     GROUP BY ecosystem ORDER BY ecosystem`);
  const ecosystems = eco.rows.map((r) => {
    const spec = ecosystemSpec(r.ecosystem);
    return { ecosystem: r.ecosystem, label: spec?.label ?? r.ecosystem, packages: Number(r.n), checked: spec != null };
  });
  const notCheckedFiles = (snap.manifests ?? [])
    .filter((m) => m.reason === "manifest_unsupported")
    .map((m) => ({ path: m.path, kind: m.kind }));
  const unreadFiles = (snap.manifests ?? []).filter((m) => m.parsed === "failed").length;

  const rows = await db.execute<{
    state: MatchState;
    fixed_version: string | null;
    ecosystem: string;
    name: string;
    version: string;
    version_exact: boolean;
    direct: boolean | null;
    manifest_path: string;
    advisory_id: string;
    summary: string | null;
    severity: string | null;
    is_malicious: boolean;
    exploited: boolean;
    epss: string | null;
  }>(sql`
    SELECT f.state, f.fixed_version, d.ecosystem, d.name, d.version, d.version_exact, d.direct, d.manifest_path,
           a.advisory_id, a.summary, a.severity, a.is_malicious,
           EXISTS (SELECT 1 FROM security_kev k WHERE k.cve_id = ANY(a.aliases || a.advisory_id)) AS exploited,
           (SELECT max(e.score) FROM security_epss e WHERE e.cve_id = ANY(a.aliases || a.advisory_id))::text AS epss
      FROM dependency_findings f
      JOIN repository_dependencies d ON d.id = f.dependency_id AND d.user_id = f.user_id
      JOIN security_advisories a ON a.id = f.advisory_id AND a.withdrawn_at IS NULL
     WHERE f.snapshot_id = ${snap.id} AND f.user_id = ${userId}`);
  const all: FindingView[] = rows.rows.map((r) => ({
    package: r.name,
    ecosystem: r.ecosystem,
    version: r.version,
    versionExact: r.version_exact,
    state: r.state,
    advisoryId: r.advisory_id,
    link: advisoryLink(r.advisory_id),
    summary: r.summary,
    severity: r.severity,
    fixedVersion: r.fixed_version,
    exploited: r.exploited === true,
    epss: r.epss == null ? null : Number(r.epss),
    malicious: r.is_malicious === true,
    direct: r.direct,
    file: r.manifest_path,
  }));
  all.sort((a, b) => compareFindings({ ...a, name: a.package }, { ...b, name: b.package }));

  const distinct = (pred: (f: FindingView) => boolean) => new Set(all.filter(pred).map(pkgKey)).size;
  const affectedKeys = new Set(all.filter((f) => f.state === "affected").map(pkgKey));

  // Runtimes and frameworks against the end-of-life data.
  const versions = (repo?.stackProfile as { versions?: StackVersions } | null)?.versions ?? null;
  const lcRows = await db.execute<{ product: string; cycle: string; eol_date: string | null; eol_flag: boolean | null }>(sql`
    SELECT product, cycle, eol_date::text AS eol_date, eol_flag FROM security_lifecycle`);
  const lifecycle = lifecycleCheck(
    versions,
    lcRows.rows.map((r): LifecycleRow => ({ product: r.product, cycle: r.cycle, eolDate: r.eol_date, eolFlag: r.eol_flag })),
    now,
  );

  // Freshness of every source this result used.
  const used = new Set<string>(["kev", "epss"]);
  for (const e of ecosystems) if (e.checked) used.add(`osv:${ecosystemSpec(e.ecosystem)!.dataName}`);
  if (lifecycle.some((l) => l.product)) used.add("eol");
  const state = await db.execute<{ source: string; last_success_at: Date | string | null }>(sql`
    SELECT source, last_success_at FROM security_data_state`);
  const lastOf = new Map(state.rows.map((r) => [r.source, r.last_success_at == null ? null : new Date(r.last_success_at)]));
  const ages: DataSourceAge[] = [...used].sort().map((source) => {
    const at = lastOf.get(source) ?? null;
    return {
      source,
      label: sourceLabel(source),
      lastSuccessAt: at ? at.toISOString() : null,
      ageDays: at ? Math.floor((now.getTime() - at.getTime()) / 86_400_000) : null,
    };
  });
  const neverLoaded = ages.filter((a) => a.lastSuccessAt == null);
  const stale = ages.filter((a) => a.ageDays != null && now.getTime() - Date.parse(a.lastSuccessAt!) > DATA_STALE_DAYS * 86_400_000);
  // "Last refreshed" is the OLDEST source used: never fresher than the stalest part.
  const loaded = ages.filter((a) => a.lastSuccessAt != null).map((a) => a.lastSuccessAt!).sort();
  const refreshedAt = neverLoaded.length ? null : loaded[0] ?? null;

  const matchState: "not_matched" | "matched" | "failed" = snap.matchErrorCode ? "failed" : snap.matchedAt ? "matched" : "not_matched";
  return {
    inventory,
    matched: {
      snapshotId: snap.id,
      readAt: snap.createdAt.toISOString(),
      commit: snap.sourceRef,
      status: snap.status as "ready" | "partial",
      unreadFiles,
      matchedAt: snap.matchedAt ? snap.matchedAt.toISOString() : null,
      state: matchState,
      failure: snap.matchErrorCode ? { ...describeFailure(snap.matchErrorCode), reference: matchReference(snap.id) } : null,
    },
    matching,
    totals: {
      packages: ecosystems.reduce((n, e) => n + e.packages, 0),
      affected: affectedKeys.size,
      possiblyAffected: distinct((f) => f.state === "possibly_affected" && !affectedKeys.has(pkgKey(f))),
      notComparable: distinct((f) => f.state === "not_comparable"),
      exploited: distinct((f) => f.exploited && f.state !== "not_comparable"),
      malicious: distinct((f) => f.malicious && f.state !== "not_comparable"),
      pastEndOfLife: lifecycle.filter((l) => l.state === "past").length,
      endingSoon: lifecycle.filter((l) => l.state === "soon").length,
      notCheckedPackages: ecosystems.filter((e) => !e.checked).reduce((n, e) => n + e.packages, 0),
      notCheckedFiles: notCheckedFiles.length,
    },
    findings: all.slice(0, FINDINGS_SHOWN),
    findingsNotShown: Math.max(0, all.length - FINDINGS_SHOWN),
    ecosystems,
    notCheckedFiles,
    lifecycle,
    data: { refreshedAt, stale, neverLoaded },
  };
}

/**
 * The counts behind the project's chip, from the latest matched snapshot.
 * null when nothing has been matched yet.
 */
export async function findingCounts(checked: CheckedRepo): Promise<{ affected: number; possiblyAffected: number; exploited: number; malicious: number } | null> {
  const r = await db.execute<{ affected: number; possibly: number; exploited: number; malicious: number; matched: boolean }>(sql`
    WITH snap AS (
      SELECT s.id, s.matched_at, s.match_error_code FROM dependency_snapshots s
       WHERE s.repository_id = ${checked.id} AND s.user_id = ${checked.userId} AND s.status IN ('ready','partial')
       ORDER BY s.created_at DESC, s.id DESC LIMIT 1),
    f AS (
      SELECT d.ecosystem, d.name, d.version, f.state,
             EXISTS (SELECT 1 FROM security_kev k WHERE k.cve_id = ANY(a.aliases || a.advisory_id)) AS exploited,
             a.is_malicious
        FROM dependency_findings f
        JOIN snap ON snap.id = f.snapshot_id
        JOIN repository_dependencies d ON d.id = f.dependency_id AND d.user_id = f.user_id
        JOIN security_advisories a ON a.id = f.advisory_id AND a.withdrawn_at IS NULL
       WHERE f.user_id = ${checked.userId})
    SELECT
      (SELECT count(DISTINCT (ecosystem, name, version)) FROM f WHERE state = 'affected')::int AS affected,
      (SELECT count(DISTINCT (ecosystem, name, version)) FROM f WHERE state = 'possibly_affected'
         AND (ecosystem, name, version) NOT IN (SELECT ecosystem, name, version FROM f WHERE state = 'affected'))::int AS possibly,
      (SELECT count(DISTINCT (ecosystem, name, version)) FROM f WHERE exploited AND state <> 'not_comparable')::int AS exploited,
      (SELECT count(DISTINCT (ecosystem, name, version)) FROM f WHERE is_malicious AND state <> 'not_comparable')::int AS malicious,
      EXISTS (SELECT 1 FROM snap WHERE matched_at IS NOT NULL AND match_error_code IS NULL) AS matched`);
  const row = r.rows[0];
  if (!row || !row.matched) return null;
  return { affected: Number(row.affected), possiblyAffected: Number(row.possibly), exploited: Number(row.exploited), malicious: Number(row.malicious) };
}
