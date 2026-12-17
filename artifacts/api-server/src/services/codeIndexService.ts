import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  codeIndexBuildsTable,
  codePackagesTable,
  codeUnitsTable,
  db,
  type CodeIndexBuildStatus,
  type CodeIndexTrigger,
} from "@workspace/db";
import { isMProfile } from "../../../../shared/types/stack.js";
import { logger } from "../lib/logger.js";
import { isFeatureOnForProject } from "./edition.js";
import { newReference } from "./errorResponse.js";
import { describeFailure, type FailureCode, type FailureCopy } from "./failureCopy.js";
import { GitService } from "./gitService.js";
import { ConnectionMissingError, credentialProjectForRepository, resolveProjectCredential } from "./projectCredentials.js";
import { NOT_BEING_DELETED_SQL } from "./projectDelete.js";
import type { ReadManyResult } from "./readMany.js";
import { buildFinderIndex, type FinderIndex, type FinderUnit } from "./mIndex/finder.js";
import { isPackageListPath, packageFor, parsePackageList, type PackageEntry } from "./mIndex/packages.js";
import { readRoutine } from "./mIndex/readRoutine.js";
import { unitRecord } from "./mIndex/unitRecord.js";

/**
 * The code index, db half (M-2a): every routine of an M repository, read at
 * one commit and stored as names, keys, counts and one description line.
 *
 * Built only by dispatcher step 8c, never inside a request: connecting or
 * re-detecting an M repository marks it requested, an admin's Rebuild queues
 * a build, and a daily check queues one when the default branch has moved.
 * Built only where the project's own workspace has the M language pack
 * (`isFeatureOnForProject`), checked when a build is queued AND when it is
 * claimed; never for a project being deleted.
 *
 * A build is claimed by one conditional UPDATE (`claimBuild`), so two ticks
 * never build one repository, and it carries a cursor into its frozen path
 * list, so a tick that runs out of time leaves it to the next. Files are
 * read through GitService, so the never-read filter and the project's own
 * connection (TA-3) apply. Rows carry the repository's user id, as the
 * dependency inventory's do; who may read them is the repository's project,
 * decided in the route.
 */

export const BUILD_CLAIM_STALE_MINUTES = 10;
/** A finished index is checked against the default branch this often. */
export const BRANCH_CHECK_HOURS = 24;
/** Files handed to one readMany call. */
export const READ_SLICE = 500;
/** Rows per insert statement. */
const INSERT_CHUNK = 500;
/** Branch checks per tick (each is one request to the host). */
const BRANCH_CHECKS_PER_TICK = 4;

export const INDEX_LANGUAGE = "m";

/** The unit files an M index reads. */
export function isUnitPath(path: string): boolean {
  return /\.m$/i.test(path);
}

export type ClaimedBuild = typeof codeIndexBuildsTable.$inferSelect;

/** The provider calls a build needs. Injected by the data-layer checks and the measurement script. */
export interface IndexSource {
  head(): Promise<string>;
  treeAt(sha: string): Promise<{ paths: string[]; truncated: boolean }>;
  readManyAt(paths: string[], sha: string): Promise<ReadManyResult>;
}

type RepoRow = { id: number; userId: string; projectId: number | null; provider: string; url: string | null; stackProfile: unknown };

async function repoRow(repoId: number): Promise<RepoRow | null> {
  const rows = await db.execute<{
    id: number;
    user_id: string;
    project_id: number | null;
    provider: string;
    url: string | null;
    stack_profile: unknown;
  }>(sql`SELECT id, user_id, project_id, provider, url, stack_profile FROM repositories WHERE id = ${repoId}`);
  const r = rows.rows[0];
  return r
    ? { id: r.id, userId: r.user_id, projectId: r.project_id, provider: r.provider, url: r.url, stackProfile: r.stack_profile }
    : null;
}

/**
 * Should this repository have a routine index? An M repository whose
 * project's workspace has the M language pack. Everything else: no.
 */
export async function indexApplies(repo: { projectId: number | null; stackProfile: unknown }): Promise<boolean> {
  if (!isMProfile(repo.stackProfile)) return false;
  if (repo.projectId == null) return false;
  return isFeatureOnForProject(repo.projectId, "m_language_pack");
}

/**
 * Queue a build unless one is already queued or building (the partial unique
 * index holds that). Returns the active build's id either way, or null when
 * the repository does not get an index.
 */
export async function queueBuild(repoId: number, trigger: CodeIndexTrigger): Promise<{ buildId: number; queued: boolean } | null> {
  const repo = await repoRow(repoId);
  if (!repo || !repo.url || !(await indexApplies(repo))) return null;
  const inserted = await db.execute<{ id: number }>(sql`
    INSERT INTO code_index_builds (user_id, repository_id, language, status, trigger)
    SELECT ${repo.userId}, ${repo.id}, ${INDEX_LANGUAGE}, 'queued', ${trigger}
     WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = ${repo.projectId} AND NOT ${NOT_BEING_DELETED_SQL})
    ON CONFLICT DO NOTHING
    RETURNING id`);
  if (inserted.rows[0]) return { buildId: inserted.rows[0].id, queued: true };
  const [active] = await db
    .select({ id: codeIndexBuildsTable.id })
    .from(codeIndexBuildsTable)
    .where(
      and(
        eq(codeIndexBuildsTable.repositoryId, repo.id),
        eq(codeIndexBuildsTable.userId, repo.userId),
        inArray(codeIndexBuildsTable.status, ["queued", "building"]),
      ),
    );
  return active ? { buildId: active.id, queued: false } : null;
}

/**
 * Turn requests and never-built M repositories into queued builds. A request
 * on a repository that does not get an index is cleared: nothing is built.
 */
export async function queueRequestedBuilds(limit = 20): Promise<number> {
  const rows = await db.execute<{ id: number; requested: boolean }>(sql`
    SELECT r.id, (r.code_index_requested_at IS NOT NULL) AS requested
      FROM repositories r
     WHERE r.url IS NOT NULL
       AND coalesce(r.stack_profile->>'language', '') = 'm'
       AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = r.project_id AND NOT ${NOT_BEING_DELETED_SQL})
       AND NOT EXISTS (SELECT 1 FROM code_index_builds b
                        WHERE b.repository_id = r.id AND b.status IN ('queued','building'))
       AND (r.code_index_requested_at IS NOT NULL
            OR NOT EXISTS (SELECT 1 FROM code_index_builds b WHERE b.repository_id = r.id))
     ORDER BY (r.code_index_requested_at IS NULL), r.code_index_requested_at, r.id
     LIMIT ${limit}`);
  let queued = 0;
  for (const r of rows.rows) {
    const q = await queueBuild(r.id, "connect");
    if (q?.queued) queued++;
    if (r.requested) {
      await db.execute(sql`UPDATE repositories SET code_index_requested_at = NULL WHERE id = ${r.id}`);
    }
  }
  return queued;
}

/**
 * The daily check: has the default branch moved since the last finished
 * build? One conditional UPDATE claims each check, so two ticks check once.
 */
export async function checkMovedBranches(
  sourceFor: (repo: RepoRow) => Promise<IndexSource>,
  deadline: number,
): Promise<number> {
  const rows = await db.execute<{ id: number; source_ref: string | null }>(sql`
    UPDATE repositories r
       SET code_index_checked_at = now()
     WHERE r.id IN (
       SELECT r2.id FROM repositories r2
        WHERE r2.url IS NOT NULL
          AND coalesce(r2.stack_profile->>'language', '') = 'm'
          AND (r2.code_index_checked_at IS NULL
               OR r2.code_index_checked_at < now() - make_interval(hours => ${BRANCH_CHECK_HOURS}))
          AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = r2.project_id AND NOT ${NOT_BEING_DELETED_SQL})
          AND NOT EXISTS (SELECT 1 FROM code_index_builds b
                           WHERE b.repository_id = r2.id AND b.status IN ('queued','building'))
          AND EXISTS (SELECT 1 FROM code_index_builds b
                       WHERE b.repository_id = r2.id AND b.status IN ('built','partial'))
        ORDER BY r2.code_index_checked_at NULLS FIRST, r2.id
        LIMIT ${BRANCH_CHECKS_PER_TICK})
       AND (r.code_index_checked_at IS NULL
            OR r.code_index_checked_at < now() - make_interval(hours => ${BRANCH_CHECK_HOURS}))
    RETURNING r.id,
      (SELECT b.source_ref FROM code_index_builds b
        WHERE b.repository_id = r.id AND b.status IN ('built','partial')
        ORDER BY b.created_at DESC, b.id DESC LIMIT 1) AS source_ref`);
  let queued = 0;
  for (const r of rows.rows) {
    if (Date.now() > deadline) break;
    const repo = await repoRow(r.id);
    if (!repo || !(await indexApplies(repo))) continue;
    try {
      const head = await (await sourceFor(repo)).head();
      if (head !== r.source_ref) {
        const q = await queueBuild(r.id, "branch_moved");
        if (q?.queued) queued++;
      }
    } catch (err) {
      logger.warn({ repoId: r.id, err }, "Routine index: branch check failed");
    }
  }
  return queued;
}

/**
 * Claim one build: queued, or building with no live claim (a tick ran out of
 * time and released it, or died holding it). A single conditional UPDATE, so
 * two ticks never hold the same build.
 */
export async function claimBuild(buildId: number): Promise<ClaimedBuild | null> {
  const rows = await db
    .update(codeIndexBuildsTable)
    .set({ status: "building", claimedAt: new Date(), startedAt: sql`coalesce(${codeIndexBuildsTable.startedAt}, now())` })
    .where(
      and(
        eq(codeIndexBuildsTable.id, buildId),
        sql`(${codeIndexBuildsTable.status} = 'queued'
             OR (${codeIndexBuildsTable.status} = 'building'
                 AND (${codeIndexBuildsTable.claimedAt} IS NULL
                      OR ${codeIndexBuildsTable.claimedAt} < now() - make_interval(mins => ${BUILD_CLAIM_STALE_MINUTES}))))`,
      ),
    )
    .returning();
  return rows[0] ?? null;
}

/** Builds that could be claimed now, oldest first, never for a project being deleted. */
export async function claimableBuilds(limit = 2): Promise<number[]> {
  const rows = await db.execute<{ id: number }>(sql`
    SELECT b.id FROM code_index_builds b
      JOIN repositories r ON r.id = b.repository_id
     WHERE (b.status = 'queued'
            OR (b.status = 'building'
                AND (b.claimed_at IS NULL OR b.claimed_at < now() - make_interval(mins => ${BUILD_CLAIM_STALE_MINUTES}))))
       AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = r.project_id AND NOT ${NOT_BEING_DELETED_SQL})
     ORDER BY b.created_at, b.id
     LIMIT ${limit}`);
  return rows.rows.map((r) => r.id);
}

/** The repository's PROJECT's connection (TA-3), through the never-read filter. */
export async function gitIndexSource(repo: { id: number; userId: string; projectId: number | null; provider: string }): Promise<IndexSource> {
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
    head: () => git.defaultBranchHead(),
    treeAt: (sha) => git.fetchFileTreeAt(sha),
    readManyAt: (paths, sha) => git.readManyAt(paths, sha),
  };
}

async function finish(
  build: ClaimedBuild,
  values: { status: CodeIndexBuildStatus; errorCode?: FailureCode | null; errorRef?: string | null },
): Promise<void> {
  await db
    .update(codeIndexBuildsTable)
    .set({ ...values, claimedAt: null, finishedAt: new Date() })
    .where(and(eq(codeIndexBuildsTable.id, build.id), eq(codeIndexBuildsTable.userId, build.userId)));
}

async function fail(build: ClaimedBuild, code: FailureCode, err?: unknown): Promise<"failed"> {
  const ref = newReference();
  logger.warn({ buildId: build.id, repoId: build.repositoryId, code, reference: ref, err }, "Routine index build failed");
  await finish(build, { status: "failed", errorCode: code, errorRef: ref });
  return "failed";
}

/** List the files, read the package list. Runs once per build, at its first tick. */
async function prepare(build: ClaimedBuild, source: IndexSource): Promise<ClaimedBuild | "failed"> {
  let sha: string;
  let tree: { paths: string[]; truncated: boolean };
  try {
    sha = await source.head();
    tree = await source.treeAt(sha);
  } catch (err) {
    return fail(build, err instanceof ConnectionMissingError ? "workspace_repository_missing" : "code_index_tree_unreadable", err);
  }
  if (tree.truncated) return fail(build, "code_index_tree_truncated");
  const paths = tree.paths.filter(isUnitPath).sort();
  const packageFile = tree.paths.filter(isPackageListPath).sort((a, b) => a.length - b.length || a.localeCompare(b))[0] ?? null;
  let packages: PackageEntry[] = [];
  let requests = 0;
  if (packageFile) {
    const read = await source.readManyAt([packageFile], sha);
    requests += read.requests;
    const got = read.files.get(packageFile);
    if (got?.ok) packages = parsePackageList(got.content);
  }
  await db.transaction(async (tx) => {
    await tx.delete(codePackagesTable).where(eq(codePackagesTable.buildId, build.id));
    for (let i = 0; i < packages.length; i += INSERT_CHUNK) {
      await tx
        .insert(codePackagesTable)
        .values(
          packages.slice(i, i + INSERT_CHUNK).map((p) => ({
            buildId: build.id,
            repositoryId: build.repositoryId,
            userId: build.userId,
            name: p.name,
            folder: p.folder,
            prefixes: p.prefixes,
            excludedPrefixes: p.excludedPrefixes,
            fileNumbers: p.fileNumbers,
          })),
        )
        .onConflictDoNothing();
    }
    await tx
      .update(codeIndexBuildsTable)
      .set({ sourceRef: sha, paths, packageFile, cursor: 0, requests })
      .where(eq(codeIndexBuildsTable.id, build.id));
  });
  return { ...build, sourceRef: sha, paths, packageFile, cursor: 0, requests };
}

async function packagesOf(buildId: number): Promise<PackageEntry[]> {
  const rows = await db.select().from(codePackagesTable).where(eq(codePackagesTable.buildId, buildId));
  return rows.map((r) => ({
    name: r.name,
    folder: r.folder,
    prefixes: r.prefixes,
    excludedPrefixes: r.excludedPrefixes,
    fileNumbers: r.fileNumbers,
  }));
}

/**
 * Work on one claimed build until it finishes or the deadline passes. Never
 * throws: a failure lands on the build as a code with a reference. Returns
 * where it got to.
 */
export async function runBuild(
  claimed: ClaimedBuild,
  deadline: number,
  sourceFor: (repo: RepoRow) => Promise<IndexSource> = gitIndexSource,
): Promise<CodeIndexBuildStatus> {
  let build = claimed;
  try {
    const repo = await repoRow(build.repositoryId);
    // Checked again at claim time: the pack may have been turned off, or the
    // repository re-detected as something else, since the build was queued.
    // Nothing is built and nothing is kept: a failed build would tell the
    // page the pack is off long after it was turned back on.
    if (!repo || !(await indexApplies(repo))) {
      await db
        .delete(codeIndexBuildsTable)
        .where(and(eq(codeIndexBuildsTable.id, build.id), eq(codeIndexBuildsTable.userId, build.userId)));
      logger.info({ buildId: build.id, repoId: build.repositoryId }, "Routine index build dropped: the M language pack is off");
      return "failed";
    }
    let source: IndexSource;
    try {
      source = await sourceFor(repo);
    } catch (err) {
      return await fail(build, err instanceof ConnectionMissingError ? "workspace_repository_missing" : "code_index_tree_unreadable", err);
    }
    if (!build.sourceRef) {
      const prepared = await prepare(build, source);
      if (prepared === "failed") return "failed";
      build = prepared;
    }
    const sha = build.sourceRef!;
    const packages = await packagesOf(build.id);
    while (build.cursor < build.paths.length) {
      if (Date.now() > deadline) {
        // Out of time: leave it for the next tick, which resumes at the cursor.
        await db
          .update(codeIndexBuildsTable)
          .set({ claimedAt: null })
          .where(and(eq(codeIndexBuildsTable.id, build.id), eq(codeIndexBuildsTable.userId, build.userId)));
        return "building";
      }
      const slice = build.paths.slice(build.cursor, build.cursor + READ_SLICE);
      const read = await source.readManyAt(slice, sha);
      const rows: (typeof codeUnitsTable.$inferInsert)[] = [];
      let failed = 0;
      let notUnits = 0;
      for (const path of slice) {
        const got = read.files.get(path);
        if (!got || !got.ok) {
          if (got && (got.reason === "never_read" || got.reason === "binary")) notUnits++;
          else failed++;
          continue;
        }
        const name = path.split("/").pop() ?? path;
        const result = readRoutine(got.content, name);
        if (result.status !== "m_routine") {
          notUnits++;
          continue;
        }
        const rec = unitRecord(result, got.content, path, packageFor(path, result.unit.name, packages));
        rows.push({
          buildId: build.id,
          repositoryId: build.repositoryId,
          userId: build.userId,
          language: INDEX_LANGUAGE,
          key: rec.key,
          path: rec.path,
          name: rec.name,
          package: rec.package,
          packageSource: rec.packageSource,
          description: rec.description,
          headerComment: rec.headerComment,
          labelComments: rec.labelComments,
          entryPoints: rec.entryPoints,
          calls: rec.calls,
          calleeKeys: rec.calleeKeys,
          dataRefs: rec.dataRefs,
          fileNumbers: rec.fileNumbers,
          doNotModify: rec.doNotModify,
          compiled: rec.compiled,
          testUnit: rec.testUnit,
          unresolvedLines: rec.unresolvedLines,
          lineCount: rec.lineCount,
          // Computed by Postgres on insert; the column's declared type is its text form.
          search: sql`to_tsvector('simple', ${rec.searchText})` as unknown as string,
        });
      }
      const next = build.cursor + slice.length;
      // Rows and the cursor move together, so a build that dies mid-slice
      // reads that slice again and counts it once.
      const saved = await db.transaction(async (tx) => {
        let inserted = 0;
        for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
          const r = await tx
            .insert(codeUnitsTable)
            .values(rows.slice(i, i + INSERT_CHUNK))
            .onConflictDoNothing()
            .returning({ id: codeUnitsTable.id });
          inserted += r.length;
        }
        const [b] = await tx
          .update(codeIndexBuildsTable)
          .set({
            cursor: next,
            unitsIndexed: sql`${codeIndexBuildsTable.unitsIndexed} + ${inserted}`,
            unitsFailed: sql`${codeIndexBuildsTable.unitsFailed} + ${failed}`,
            notUnits: sql`${codeIndexBuildsTable.notUnits} + ${notUnits}`,
            requests: sql`${codeIndexBuildsTable.requests} + ${read.requests}`,
            claimedAt: new Date(),
          })
          .where(and(eq(codeIndexBuildsTable.id, build.id), eq(codeIndexBuildsTable.cursor, build.cursor)))
          .returning();
        return b;
      });
      // Someone else moved the cursor: this tick no longer owns the build.
      if (!saved) return "building";
      build = saved;
    }
    if (build.unitsIndexed === 0 && build.unitsFailed > 0) return await fail(build, "code_index_no_files_read");
    const status: CodeIndexBuildStatus = build.unitsFailed > 0 ? "partial" : "built";
    await finish(build, { status, errorCode: null, errorRef: null });
    // Older builds go in bounded batches (M-2c); what is left, step 8c finishes.
    await pruneOldBuilds(build.repositoryId, build.userId, deadline).catch((err) =>
      logger.warn({ buildId: build.id, err }, "Routine index: removing older builds failed"),
    );
    await db.execute(sql`UPDATE repositories SET code_index_checked_at = now() WHERE id = ${build.repositoryId}`);
    logger.info(
      {
        buildId: build.id,
        repoId: build.repositoryId,
        status,
        units: build.unitsIndexed,
        failed: build.unitsFailed,
        notUnits: build.notUnits,
        requests: build.requests,
      },
      "Routine index built",
    );
    return status;
  } catch (err) {
    return fail(build, "code_index_failed", err).catch(() => "failed" as const);
  }
}

// ---------------------------------------------------------------------------
// Housekeeping (M-2c)
// ---------------------------------------------------------------------------

/** Rows removed per statement. */
export const PRUNE_BATCH = 2_000;
/** Rows removed per call, across builds. */
export const PRUNE_ROWS_PER_CALL = 40_000;

/** A build that has finished: never one queued or building. */
const FINISHED = sql`('built','partial','failed')`;

/**
 * The builds a repository no longer needs: finished, and neither its latest
 * usable build (built or partial, what the finder reads) nor its latest
 * finished build of any kind (what the page reports). A build queued or in
 * progress is never one of them. Oldest first.
 */
export async function prunableBuilds(repoId: number, userId: string): Promise<number[]> {
  const rows = await db.execute<{ id: number }>(sql`
    SELECT b.id FROM code_index_builds b
     WHERE b.repository_id = ${repoId} AND b.user_id = ${userId}
       AND b.status IN ${FINISHED}
       AND b.id IS DISTINCT FROM (SELECT u.id FROM code_index_builds u
                                   WHERE u.repository_id = ${repoId} AND u.user_id = ${userId} AND u.status IN ('built','partial')
                                   ORDER BY u.created_at DESC, u.id DESC LIMIT 1)
       AND b.id IS DISTINCT FROM (SELECT f.id FROM code_index_builds f
                                   WHERE f.repository_id = ${repoId} AND f.user_id = ${userId} AND f.status IN ${FINISHED}
                                   ORDER BY f.created_at DESC, f.id DESC LIMIT 1)
     ORDER BY b.created_at, b.id`);
  return rows.rows.map((r) => r.id);
}

/**
 * Remove the builds a repository no longer needs, their routine rows first,
 * PRUNE_BATCH rows per statement and at most `maxRows` rows per call, so a
 * large index never goes in one statement. Every statement re-checks that
 * the build is finished and still not one to keep, so a build that started
 * running, or became the latest, in between is left alone. Returns what it
 * removed; a build only partly removed is finished by a later call.
 */
export async function pruneOldBuilds(
  repoId: number,
  userId: string,
  deadline: number = Number.POSITIVE_INFINITY,
  maxRows: number = PRUNE_ROWS_PER_CALL,
): Promise<{ rows: number; builds: number }> {
  let rows = 0;
  let builds = 0;
  for (const buildId of await prunableBuilds(repoId, userId)) {
    // Still one to remove? (The list was read a moment ago.)
    const still = async () => (await prunableBuilds(repoId, userId)).includes(buildId);
    for (;;) {
      if (rows >= maxRows || Date.now() > deadline) return { rows, builds };
      if (!(await still())) break;
      const removed = await db.execute(sql`
        DELETE FROM code_units
         WHERE id IN (SELECT id FROM code_units WHERE build_id = ${buildId} AND user_id = ${userId}
                       LIMIT ${Math.min(PRUNE_BATCH, maxRows - rows)})
           AND EXISTS (SELECT 1 FROM code_index_builds b WHERE b.id = ${buildId} AND b.status IN ${FINISHED})`);
      const n = removed.rowCount ?? 0;
      rows += n;
      if (n === 0) {
        if (await still()) {
          const gone = await db.execute(sql`
            DELETE FROM code_index_builds
             WHERE id = ${buildId} AND user_id = ${userId} AND status IN ${FINISHED}
               AND NOT EXISTS (SELECT 1 FROM code_units u WHERE u.build_id = ${buildId})`);
          builds += gone.rowCount ?? 0;
        }
        break;
      }
    }
  }
  return { rows, builds };
}

/** Repositories holding builds they no longer need, a few per tick. */
async function repositoriesToPrune(limit = 5): Promise<{ repoId: number; userId: string }[]> {
  const rows = await db.execute<{ repository_id: number; user_id: string }>(sql`
    SELECT repository_id, user_id FROM code_index_builds
     WHERE status IN ${FINISHED}
     GROUP BY repository_id, user_id
    HAVING count(*) > 2
        OR count(*) FILTER (WHERE status IN ('built','partial')) > 1
     ORDER BY repository_id
     LIMIT ${limit}`);
  return rows.rows.map((r) => ({ repoId: r.repository_id, userId: r.user_id }));
}

/** Dispatcher step 8c: queue what is due, then build until the deadline. */
export async function dispatchCodeIndexes(
  deadline: number,
  sourceFor: (repo: RepoRow) => Promise<IndexSource> = gitIndexSource,
): Promise<{ queued: number; worked: number; finished: number }> {
  let queued = await queueRequestedBuilds();
  if (Date.now() < deadline) queued += await checkMovedBranches(sourceFor, deadline);
  let worked = 0;
  let finished = 0;
  for (const id of await claimableBuilds()) {
    if (Date.now() > deadline) break;
    const claimed = await claimBuild(id);
    if (!claimed) continue;
    worked++;
    const status = await runBuild(claimed, deadline, sourceFor);
    if (status !== "building") finished++;
  }
  // Housekeeping last, in the time left (M-2c).
  for (const r of await repositoriesToPrune()) {
    if (Date.now() > deadline) break;
    await pruneOldBuilds(r.repoId, r.userId, deadline).catch((err) =>
      logger.warn({ repoId: r.repoId, err }, "Routine index: removing older builds failed"),
    );
  }
  return { queued, worked, finished };
}

// ---------------------------------------------------------------------------
// Reading the index
// ---------------------------------------------------------------------------

export type CodeIndexState = "not_built" | "building" | "built" | "partial" | "failed";

export interface CodeIndexSummary {
  applicable: true;
  state: CodeIndexState;
  /** The build in progress, if any. `total` is null until its files are listed. */
  active: { done: number; total: number | null } | null;
  /** The last finished build that can be used (built or partial). */
  index: {
    routines: number;
    packages: number;
    sourceRef: string;
    builtAt: string;
    doNotModify: number;
    compiled: number;
    unresolved: number;
    failedFiles: number;
  } | null;
  /** The last build, when it failed. */
  failure: (FailureCopy & { reference: string | null }) | null;
}

export type CodeIndexView = CodeIndexSummary | { applicable: false };

/** What the repository page shows. No user id, no path, no routine text. */
export async function codeIndexSummary(repo: {
  id: number;
  userId: string;
  projectId: number | null;
  stackProfile: unknown;
}): Promise<CodeIndexView> {
  if (!(await indexApplies(repo))) return { applicable: false };
  const builds = await db
    .select({
      id: codeIndexBuildsTable.id,
      status: codeIndexBuildsTable.status,
      sourceRef: codeIndexBuildsTable.sourceRef,
      cursor: codeIndexBuildsTable.cursor,
      total: sql<number | null>`CASE WHEN ${codeIndexBuildsTable.sourceRef} IS NULL THEN NULL
                                      ELSE jsonb_array_length(${codeIndexBuildsTable.paths}) END`,
      unitsFailed: codeIndexBuildsTable.unitsFailed,
      errorCode: codeIndexBuildsTable.errorCode,
      errorRef: codeIndexBuildsTable.errorRef,
      finishedAt: codeIndexBuildsTable.finishedAt,
    })
    .from(codeIndexBuildsTable)
    .where(and(eq(codeIndexBuildsTable.repositoryId, repo.id), eq(codeIndexBuildsTable.userId, repo.userId)))
    .orderBy(desc(codeIndexBuildsTable.createdAt), desc(codeIndexBuildsTable.id));
  const active = builds.find((b) => b.status === "queued" || b.status === "building") ?? null;
  const usable = builds.find((b) => b.status === "built" || b.status === "partial") ?? null;
  const lastFinished = builds.find((b) => b.status !== "queued" && b.status !== "building") ?? null;

  let index: CodeIndexSummary["index"] = null;
  if (usable) {
    const [c] = (
      await db.execute<{ routines: number; packages: number; dnm: number; compiled: number; unresolved: number }>(sql`
        SELECT count(*)::int AS routines,
               count(DISTINCT package)::int AS packages,
               count(*) FILTER (WHERE do_not_modify)::int AS dnm,
               count(*) FILTER (WHERE compiled)::int AS compiled,
               count(*) FILTER (WHERE unresolved_lines > 0)::int AS unresolved
          FROM code_units WHERE build_id = ${usable.id} AND user_id = ${repo.userId}`)
    ).rows;
    index = {
      routines: c.routines,
      packages: c.packages,
      sourceRef: usable.sourceRef ?? "",
      builtAt: (usable.finishedAt ?? new Date()).toISOString(),
      doNotModify: c.dnm,
      compiled: c.compiled,
      unresolved: c.unresolved,
      failedFiles: usable.unitsFailed,
    };
  }
  const failed = lastFinished?.status === "failed" ? lastFinished : null;
  const failure = failed
    ? { ...describeFailure((failed.errorCode as FailureCode | null) ?? "code_index_failed"), reference: failed.errorRef }
    : null;
  const state: CodeIndexState = active
    ? "building"
    : failed
      ? "failed"
      : usable
        ? (usable.status as "built" | "partial")
        : "not_built";
  return {
    applicable: true,
    state,
    active: active ? { done: active.cursor, total: active.total } : null,
    index,
    failure,
  };
}

/** The latest usable build of a repository, or null. */
export async function latestUsableBuild(repoId: number, userId: string): Promise<{ id: number; sourceRef: string | null } | null> {
  const [b] = await db
    .select({ id: codeIndexBuildsTable.id, sourceRef: codeIndexBuildsTable.sourceRef })
    .from(codeIndexBuildsTable)
    .where(
      and(
        eq(codeIndexBuildsTable.repositoryId, repoId),
        eq(codeIndexBuildsTable.userId, userId),
        inArray(codeIndexBuildsTable.status, ["built", "partial"]),
      ),
    )
    .orderBy(desc(codeIndexBuildsTable.createdAt), desc(codeIndexBuildsTable.id))
    .limit(1);
  return b ?? null;
}

/** One stored row as the finder reads it. Names, comments and keys only. */
export function finderUnitFromRow(r: {
  name: string;
  path: string;
  package: string | null;
  description: string | null;
  header_comment: string | null;
  label_comments: [string, string][] | null;
  entry_points: [string, number, string[] | null][] | null;
  callee_keys: string[] | null;
  globals: string[] | null;
  file_numbers: string[] | null;
  do_not_modify: boolean;
  compiled: boolean;
  test_unit: boolean;
}): FinderUnit {
  const keys = r.callee_keys ?? [];
  return {
    name: r.name,
    path: r.path,
    package: r.package,
    description: r.description,
    headerComment: r.header_comment,
    labelComments: r.label_comments ?? [],
    labels: (r.entry_points ?? []).map((e) => e[0]),
    params: (r.entry_points ?? []).map((e) => e[2]),
    callees: keys.filter((k) => k.startsWith("m:routine:")).map((k) => k.slice(10)),
    calledEntries: keys.filter((k) => k.startsWith("m:entry:")).map((k) => k.slice(8)),
    globals: r.globals ?? [],
    fileNumbers: r.file_numbers ?? [],
    doNotModify: r.do_not_modify,
    compiled: r.compiled,
    testUnit: r.test_unit,
  };
}

const finderCache = new Map<number, { index: FinderIndex; at: number }>();
const FINDER_CACHE_MS = 10 * 60_000;

/**
 * The finder's view of a repository's latest usable index (names, packages,
 * descriptions, labels, callees and flags), or null when there is none.
 * Cached per build for ten minutes on this instance.
 */
export async function loadFinderIndex(repoId: number, userId: string): Promise<FinderIndex | null> {
  const build = await latestUsableBuild(repoId, userId);
  if (!build) return null;
  const hit = finderCache.get(build.id);
  if (hit && Date.now() - hit.at < FINDER_CACHE_MS) return hit.index;
  const rows = await db.execute<{
    name: string;
    path: string;
    package: string | null;
    description: string | null;
    header_comment: string | null;
    label_comments: [string, string][] | null;
    entry_points: [string, number, string[] | null][] | null;
    callee_keys: string[] | null;
    globals: string[] | null;
    file_numbers: string[] | null;
    do_not_modify: boolean;
    compiled: boolean;
    test_unit: boolean;
  }>(sql`
    SELECT name, path, package, description, header_comment, label_comments, entry_points, callee_keys,
           ARRAY(SELECT d->>0 FROM jsonb_array_elements(data_refs) d) AS globals,
           file_numbers, do_not_modify, compiled, test_unit
      FROM code_units WHERE build_id = ${build.id} AND user_id = ${userId}`);
  const units: FinderUnit[] = rows.rows.map((r) => finderUnitFromRow(r));
  const packages = await packagesOf(build.id);
  const index = buildFinderIndex(
    units,
    packages.map((p) => ({ name: p.name, prefixes: p.prefixes, fileNumbers: p.fileNumbers })),
  );
  finderCache.clear();
  finderCache.set(build.id, { index, at: Date.now() });
  return index;
}
