import { and, desc, eq, sql } from "drizzle-orm";
import { isMProfile } from "../../../../shared/types/stack.js";
import { db, dependencySnapshotsTable, repositoriesTable, repositoryDependenciesTable } from "@workspace/db";
import { logger } from "../lib/logger.js";
import { GitService } from "./gitService.js";
import { ConnectionMissingError, credentialProjectForRepository, resolveProjectCredential } from "./projectCredentials.js";
import { NOT_BEING_DELETED_SQL } from "./projectDelete.js";
import type { FileRead } from "./fileRead.js";
import { describeFailure, type FailureCopy } from "./failureCopy.js";
import { discover, isForbidden } from "./dependencies/discover.js";
import { buildInventory } from "./dependencies/inventory.js";
import type { StackVersions } from "./dependencies/types.js";

/**
 * The dependency inventory, db half (SD-1b).
 *
 * Reads a repository's manifests and lockfiles on its default branch and
 * stores what it found as a snapshot. Never inline in a request: connect and
 * the on-demand route only make a repository DUE, and dispatcher step 8b does
 * the reading, so neither a connect nor a run ever waits on it.
 *
 * One claim per repository (`repositories.dependencies_claimed_at`, 0064),
 * taken by a single conditional UPDATE, so two ticks never read the same
 * repository at once. Nothing read here leaves Kandryn: the files are fetched
 * from the repository's own provider with its PROJECT's connection (TA-3,
 * through resolveProjectCredential: a shared project's workspace connection,
 * never a person's), parsed in memory and stored in rows carrying the
 * repository's user id, the way tasks keep the creator's id. Who may read
 * them is decided by the repository's project (TA-1), in the routes.
 */

/** A claim older than this belongs to a read that died; it may be taken again. */
export const READ_CLAIM_STALE_MINUTES = 10;
/** A repository whose latest snapshot is older than this is read again. */
export const REFRESH_AFTER_DAYS = 7;
/** Snapshots kept per repository; older ones are deleted with their entries. */
export const KEEP_SNAPSHOTS = 3;
/** Repositories read per dispatcher tick. */
const BATCH = 2;
/** Files read at once within one repository. */
const READ_CONCURRENCY = 4;
/** Rows per insert statement. */
const INSERT_CHUNK = 1_000;

/** The error codes a snapshot can carry, all in failureCopy. */
export type SnapshotErrorCode =
  | "dependency_read_failed"
  | "dependency_tree_unreadable"
  | "dependency_tree_truncated"
  | "dependency_read_interrupted"
  // A shared project whose workspace has no repository connection (TA-3).
  | "workspace_repository_missing";

export type ClaimedRepo = { id: number; userId: string; projectId: number | null; provider: string };

/**
 * Take the per-repository claim. Returns the repository when this caller won,
 * null when someone else holds a fresh claim. Clears a pending on-demand
 * request: this read answers it.
 *
 * `onlyIfDue` (the dispatcher) also requires the repository to still be due
 * inside the same UPDATE: a tick lists what is due before it claims, and the
 * other tick may have read and released a repository in between, so a claim
 * on the claim column alone would read it twice.
 */
export async function claimRepository(repoId: number, opts: { onlyIfDue?: boolean } = {}): Promise<ClaimedRepo | null> {
  const stillDue = opts.onlyIfDue
    ? sql`AND (dependencies_requested_at IS NOT NULL
               OR NOT EXISTS (
                 SELECT 1 FROM dependency_snapshots s
                  WHERE s.repository_id = repositories.id AND s.user_id = repositories.user_id
                    AND s.created_at >= now() - make_interval(days => ${REFRESH_AFTER_DAYS})))`
    : sql``;
  const rows = await db.execute<{ id: number; user_id: string; project_id: number | null; provider: string }>(sql`
    UPDATE repositories
       SET dependencies_claimed_at = now(), dependencies_requested_at = NULL
     WHERE id = ${repoId}
       AND url IS NOT NULL
       AND (dependencies_claimed_at IS NULL
            OR dependencies_claimed_at < now() - make_interval(mins => ${READ_CLAIM_STALE_MINUTES}))
       ${stillDue}
     RETURNING id, user_id, project_id, provider`);
  const row = rows.rows[0];
  return row ? { id: row.id, userId: row.user_id, projectId: row.project_id, provider: row.provider } : null;
}

async function releaseClaim(repoId: number): Promise<void> {
  await db.update(repositoriesTable).set({ dependenciesClaimedAt: null }).where(eq(repositoriesTable.id, repoId));
}

/**
 * Repositories due a read: asked for on demand, never read, or whose latest
 * snapshot is older than REFRESH_AFTER_DAYS. On-demand requests first, then
 * never read, then the stalest. Only repositories with a URL and no live claim,
 * and never one whose project is being deleted (TA-8).
 */
export async function dueRepositories(limit: number = BATCH): Promise<number[]> {
  const rows = await db.execute<{ id: number }>(sql`
    SELECT r.id
      FROM repositories r
      LEFT JOIN LATERAL (
        SELECT s.created_at FROM dependency_snapshots s
         WHERE s.repository_id = r.id AND s.user_id = r.user_id
         ORDER BY s.created_at DESC, s.id DESC LIMIT 1
      ) latest ON true
     WHERE r.url IS NOT NULL
       -- An M repository has no package manifest to read (M-1).
       AND coalesce(r.stack_profile->>'language', '') <> 'm'
       AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = r.project_id AND NOT ${NOT_BEING_DELETED_SQL})
       AND (r.dependencies_claimed_at IS NULL
            OR r.dependencies_claimed_at < now() - make_interval(mins => ${READ_CLAIM_STALE_MINUTES}))
       AND (r.dependencies_requested_at IS NOT NULL
            OR latest.created_at IS NULL
            OR latest.created_at < now() - make_interval(days => ${REFRESH_AFTER_DAYS}))
     ORDER BY (r.dependencies_requested_at IS NULL), (latest.created_at IS NOT NULL), latest.created_at NULLS FIRST, r.id
     LIMIT ${limit}`);
  return rows.rows.map((r) => r.id);
}

/** Keep the newest KEEP_SNAPSHOTS for a repository; delete the rest (entries cascade). */
export async function pruneSnapshots(repoId: number, userId: string): Promise<number> {
  const rows = await db.execute<{ id: number }>(sql`
    DELETE FROM dependency_snapshots
     WHERE repository_id = ${repoId} AND user_id = ${userId}
       AND id NOT IN (
         SELECT id FROM dependency_snapshots
          WHERE repository_id = ${repoId} AND user_id = ${userId}
          ORDER BY created_at DESC, id DESC
          LIMIT ${KEEP_SNAPSHOTS})
     RETURNING id`);
  return rows.rows.length;
}

/** Read files a few at a time; a forbidden path is never requested. */
async function readAll(
  paths: string[],
  read: (path: string) => Promise<FileRead>,
): Promise<Map<string, FileRead>> {
  const out = new Map<string, FileRead>();
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < paths.length) {
      const path = paths[next++];
      if (isForbidden(path)) continue;
      try {
        out.set(path, await read(path));
      } catch {
        out.set(path, { ok: false, reason: "read_failed" });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, paths.length) }, worker));
  return out;
}

/** The provider calls one read needs. Injected by the data-layer checks. */
export interface InventorySource {
  defaultBranchSha(): Promise<string>;
  tree(): Promise<{ paths: string[]; truncated: boolean }>;
  readFile(path: string): Promise<FileRead>;
  /** The never-read counts of the tree just fetched (M-0); absent in tests that do not care. */
  neverReadSummary?(): { total: number; kinds: Array<{ kind: string; count: number }>; countedAt: string } | null;
}

/**
 * The repository's PROJECT's connection (TA-3). Background work, so no actor:
 * a shared project without a workspace connection throws the plain refusal,
 * which lands on the snapshot as its code.
 */
async function gitSource(repo: ClaimedRepo): Promise<InventorySource> {
  const creds = await resolveProjectCredential(await credentialProjectForRepository(repo), {
    kind: "repository",
    provider: repo.provider,
  });
  if (creds.refusal) throw new ConnectionMissingError(creds.refusal);
  const git = await GitService.forRepo(
    repo.id,
    { githubToken: creds.githubToken, azureReposToken: creds.azureReposToken },
    { skipDetect: true },
  );
  return {
    defaultBranchSha: () => git.defaultBranchSha(),
    tree: () => git.fetchFileTree(),
    readFile: (p) => git.readFile(p),
    neverReadSummary: () => git.neverReadSummary(),
  };
}

/**
 * Read one claimed repository into a new snapshot. Never throws: a failure
 * lands on the snapshot as a code, and the claim is always released.
 */
export async function readClaimedRepository(
  repo: ClaimedRepo,
  sourceFor: (repo: ClaimedRepo) => Promise<InventorySource> = gitSource,
): Promise<{ snapshotId: number | null; status: string }> {
  let snapshotId: number | null = null;
  const started = Date.now();
  try {
    // A `reading` snapshot left by a read that died is finished as interrupted.
    await db
      .update(dependencySnapshotsTable)
      .set({ status: "failed", errorCode: "dependency_read_interrupted" })
      .where(
        and(
          eq(dependencySnapshotsTable.repositoryId, repo.id),
          eq(dependencySnapshotsTable.userId, repo.userId),
          eq(dependencySnapshotsTable.status, "reading"),
        ),
      );
    const [snap] = await db
      .insert(dependencySnapshotsTable)
      .values({ userId: repo.userId, repositoryId: repo.id, status: "reading" })
      .returning({ id: dependencySnapshotsTable.id });
    snapshotId = snap.id;

    let source: InventorySource;
    let sha: string;
    let tree: { paths: string[]; truncated: boolean };
    try {
      source = await sourceFor(repo);
      sha = await source.defaultBranchSha();
      tree = await source.tree();
    } catch (err) {
      if (err instanceof ConnectionMissingError) {
        logger.warn({ repoId: repo.id, snapshotId, code: err.failure.code }, "Dependency inventory: no repository connection");
        await finishSnapshot(snapshotId, repo.userId, { status: "failed", errorCode: "workspace_repository_missing" });
        return { snapshotId, status: "failed" };
      }
      logger.warn({ repoId: repo.id, snapshotId, err }, "Dependency inventory: repository tree could not be read");
      await finishSnapshot(snapshotId, repo.userId, { status: "failed", errorCode: "dependency_tree_unreadable" });
      return { snapshotId, status: "failed" };
    }

    const found = discover(tree.paths);
    const reads = await readAll([...found.manifests.map((m) => m.path), ...found.hints.map((h) => h.path)], (p) =>
      source.readFile(p),
    );
    const inv = buildInventory(found, reads);

    for (let i = 0; i < inv.entries.length; i += INSERT_CHUNK) {
      await db
        .insert(repositoryDependenciesTable)
        .values(
          inv.entries.slice(i, i + INSERT_CHUNK).map((e) => ({
            snapshotId: snapshotId!,
            userId: repo.userId,
            repositoryId: repo.id,
            ecosystem: e.ecosystem,
            name: e.name,
            version: e.version,
            versionExact: e.exact,
            manifestPath: e.manifestPath,
            line: e.line,
            direct: e.direct,
          })),
        )
        .onConflictDoNothing();
    }

    // A truncated tree may have hidden manifests: never "ready".
    const status = tree.truncated ? "partial" : inv.status;
    await finishSnapshot(snapshotId, repo.userId, {
      status,
      sourceRef: sha,
      manifests: inv.manifests,
      errorCode: tree.truncated ? "dependency_tree_truncated" : null,
    });

    const versions: StackVersions = {
      runtimes: inv.runtimes,
      frameworks: inv.frameworks,
      snapshotId,
      readAt: new Date().toISOString(),
    };
    // Only where a profile exists: an empty one is detection's to write first.
    await db.execute(sql`
      UPDATE repositories
         SET stack_profile = stack_profile || jsonb_build_object('versions', ${JSON.stringify(versions)}::jsonb)
       WHERE id = ${repo.id} AND user_id = ${repo.userId}
         AND jsonb_typeof(stack_profile) = 'object'`);

    // How many files the read did not see because they are never read (M-0):
    // kinds and counts only, for the repository page.
    const neverRead = source.neverReadSummary?.() ?? null;
    if (neverRead) {
      await db
        .update(repositoriesTable)
        .set({ neverReadSummary: neverRead })
        .where(and(eq(repositoriesTable.id, repo.id), eq(repositoriesTable.userId, repo.userId)));
    }

    const pruned = await pruneSnapshots(repo.id, repo.userId);
    logger.info(
      {
        repoId: repo.id,
        snapshotId,
        status,
        manifests: inv.manifests.length,
        entries: inv.entries.length,
        manifestsOverCap: inv.manifestsOverCap,
        entriesOverCap: inv.entriesOverCap,
        pruned,
        ms: Date.now() - started,
      },
      "Dependency inventory read",
    );
    return { snapshotId, status };
  } catch (err) {
    logger.warn({ repoId: repo.id, snapshotId, err }, "Dependency inventory read failed");
    if (snapshotId != null) {
      await finishSnapshot(snapshotId, repo.userId, { status: "failed", errorCode: "dependency_read_failed" }).catch(() => undefined);
    }
    return { snapshotId, status: "failed" };
  } finally {
    await releaseClaim(repo.id).catch((err) => logger.warn({ repoId: repo.id, err }, "Dependency inventory claim not released"));
  }
}

async function finishSnapshot(
  snapshotId: number,
  userId: string,
  values: {
    status: "ready" | "partial" | "failed";
    errorCode: SnapshotErrorCode | null;
    sourceRef?: string;
    manifests?: typeof dependencySnapshotsTable.$inferInsert.manifests;
  },
): Promise<void> {
  await db
    .update(dependencySnapshotsTable)
    .set(values)
    .where(and(eq(dependencySnapshotsTable.id, snapshotId), eq(dependencySnapshotsTable.userId, userId)));
}

/**
 * Dispatcher step 8b: read the repositories that are due, a few per tick,
 * starting nothing after `deadline`. Never throws.
 */
export async function dispatchDependencyReads(
  deadline: number,
  sourceFor: (repo: ClaimedRepo) => Promise<InventorySource> = gitSource,
): Promise<number[]> {
  const read: number[] = [];
  for (const repoId of await dueRepositories(BATCH)) {
    if (Date.now() >= deadline) break;
    const claimed = await claimRepository(repoId, { onlyIfDue: true });
    if (!claimed) continue;
    await readClaimedRepository(claimed, sourceFor);
    read.push(repoId);
  }
  return read;
}

/** The repository fields the two routes pass in, after the access check (TA-1). */
export type CheckedRepo = { id: number; userId: string; url: string | null };

/**
 * Ask for a fresh read of a repository the route has already checked: the
 * caller administers its project (requireRepositoryAdmin).
 */
export async function requestRead(repo: CheckedRepo & { stackProfile?: unknown }): Promise<"queued" | "no_url" | "not_applicable"> {
  if (isMProfile(repo.stackProfile)) return "not_applicable";
  if (!repo.url) return "no_url";
  await db
    .update(repositoriesTable)
    .set({ dependenciesRequestedAt: new Date() })
    .where(and(eq(repositoriesTable.id, repo.id), eq(repositoriesTable.userId, repo.userId)));
  return "queued";
}

/** The summary of a repository whose language has no package manifest (M). */
export function notApplicableSummary(repositoryId: number): InventorySummary {
  return {
    repositoryId,
    status: "not_applicable",
    requested: false,
    snapshotId: null,
    commit: null,
    readAt: null,
    failure: null,
    counts: [],
    manifests: [],
    notApplicable: describeFailure("dependency_m_no_manifest"),
  };
}

export interface InventorySummary {
  repositoryId: number;
  /** none = never read. */
  status: "none" | "reading" | "ready" | "partial" | "failed" | "not_applicable";
  /**
   * Set only with status "not_applicable" (M-1): why there is nothing to
   * check, in failureCopy's words. The section shows this instead of an empty
   * or zero result.
   */
  notApplicable?: FailureCopy;
  /** A fresh read is waiting for the dispatcher. */
  requested: boolean;
  snapshotId: number | null;
  commit: string | null;
  readAt: string | null;
  failure: FailureCopy | null;
  counts: Array<{ ecosystem: string; total: number; exact: number; direct: number }>;
  manifests: Array<{
    path: string;
    kind: string;
    ecosystem: string | null;
    parsed: string;
    entries: number;
    reason: string | null;
    coveredBy?: string;
  }>;
}

/**
 * The latest snapshot's summary for a repository the route has already let
 * the caller read (repositoryAccess). Rows are read by the repository and
 * the user id they were stored under. No package list, and no user id.
 */
export async function inventorySummary(checked: CheckedRepo): Promise<InventorySummary | null> {
  const repoId = checked.id;
  const userId = checked.userId;
  const [repo] = await db
    .select({
      id: repositoriesTable.id,
      requestedAt: repositoriesTable.dependenciesRequestedAt,
      stackProfile: repositoriesTable.stackProfile,
    })
    .from(repositoriesTable)
    .where(and(eq(repositoriesTable.id, repoId), eq(repositoriesTable.userId, userId)));
  if (!repo) return null;
  // An M repository has no package manifest (M-1). Whatever an older read
  // stored, nothing is shown as if it had been checked.
  if (isMProfile(repo.stackProfile)) return notApplicableSummary(repoId);
  const [snap] = await db
    .select()
    .from(dependencySnapshotsTable)
    .where(and(eq(dependencySnapshotsTable.repositoryId, repoId), eq(dependencySnapshotsTable.userId, userId)))
    .orderBy(desc(dependencySnapshotsTable.createdAt), desc(dependencySnapshotsTable.id))
    .limit(1);
  const base = { repositoryId: repoId, requested: repo.requestedAt != null };
  if (!snap) {
    return { ...base, status: "none", snapshotId: null, commit: null, readAt: null, failure: null, counts: [], manifests: [] };
  }
  const counts = await db
    .select({
      ecosystem: repositoryDependenciesTable.ecosystem,
      total: sql<number>`count(*)::int`,
      exact: sql<number>`count(*) FILTER (WHERE ${repositoryDependenciesTable.versionExact})::int`,
      direct: sql<number>`count(*) FILTER (WHERE ${repositoryDependenciesTable.direct})::int`,
    })
    .from(repositoryDependenciesTable)
    .where(and(eq(repositoryDependenciesTable.snapshotId, snap.id), eq(repositoryDependenciesTable.userId, userId)))
    .groupBy(repositoryDependenciesTable.ecosystem)
    .orderBy(repositoryDependenciesTable.ecosystem);
  return {
    ...base,
    status: snap.status,
    snapshotId: snap.id,
    commit: snap.sourceRef,
    readAt: snap.createdAt.toISOString(),
    failure: snap.errorCode ? describeFailure(snap.errorCode) : null,
    counts,
    manifests: (snap.manifests ?? []).map((m) => ({
      path: m.path,
      kind: m.kind,
      ecosystem: m.ecosystem,
      parsed: m.parsed,
      entries: m.entries,
      reason: m.reason,
      ...(m.coveredBy ? { coveredBy: m.coveredBy } : {}),
    })),
  };
}
