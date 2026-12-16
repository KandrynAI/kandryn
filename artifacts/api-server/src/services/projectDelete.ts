/**
 * Deleting a project (TA-7).
 *
 * The only destructive action an admin has over a project, and it removes
 * Kandryn's own records only: nothing in the customer's repository or tracker
 * is touched. What goes: the project, its work items and runs (by cascade),
 * its UI style profile and domain rules (by cascade), its repository
 * connections with their index and scan results, and its uploaded documents,
 * file and record. What stays: every audit row, every Aegis override and every
 * run-order decision, which 0066 detaches from the project rather than
 * deleting.
 *
 * A document's file and its record go together or not at all, one document at
 * a time: the file is removed first and the record only after storage
 * confirms. A storage failure stops the delete there. Documents already
 * handled are gone, file and record; the one that failed and the rest keep
 * both; the project itself is untouched. Running the delete again picks up
 * where it stopped, because a file already gone counts as removed.
 */
import { and, count, eq, inArray, notExists, sql } from "drizzle-orm";
import { db, knowledgeSourcesTable, projectsTable, repositoriesTable, runsTable } from "@workspace/db";
import type { FailureCode } from "./failureCopy.js";
import { isStorageConfigured, removeObjectStrict } from "./knowledgeStorage.js";
import { logger } from "../lib/logger.js";

/** A run that is doing work right now. A parked or scheduled run is waiting, not in flight. */
export const IN_FLIGHT_STATUSES = ["queued", "running"] as const;

export type ProjectDeleteResult =
  | { ok: true; documentsRemoved: number; repositoriesRemoved: number }
  | { ok: false; code: FailureCode; status: number; documentsRemoved: number };

/** The removal steps, injectable so a storage failure can be tested without a bucket. */
export interface ProjectDeleteDeps {
  removeFile: (storagePath: string) => Promise<void>;
  storageConfigured: () => boolean;
}
const DEFAULT_DEPS: ProjectDeleteDeps = { removeFile: removeObjectStrict, storageConfigured: isStorageConfigured };

async function runsInFlight(projectId: number, tx: Pick<typeof db, "select"> = db): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(runsTable)
    .where(and(eq(runsTable.projectId, projectId), inArray(runsTable.status, [...IN_FLIGHT_STATUSES])));
  return Number(row?.n ?? 0);
}

/**
 * How long a deletion mark holds (TA-8). A delete that died with the function
 * (a timeout, a lost container) cannot clear its own mark, so an old mark
 * counts as cleared and the project is usable again.
 */
export const DELETE_MARK_STALE_MINUTES = 15;

/** Whether a project is being deleted now: a mark that is set and not stale. */
export function isBeingDeleted(deletingAt: Date | string | null | undefined, now: Date = new Date()): boolean {
  if (deletingAt == null) return false;
  const at = deletingAt instanceof Date ? deletingAt : new Date(deletingAt);
  return now.getTime() - at.getTime() < DELETE_MARK_STALE_MINUTES * 60_000;
}

/** The same rule as SQL over `projects`, for the dispatcher's claim. */
export const NOT_BEING_DELETED_SQL = sql.raw(
  `(p.deleting_at IS NULL OR p.deleting_at < now() - interval '${DELETE_MARK_STALE_MINUTES} minutes')`,
);

async function clearMark(projectId: number): Promise<void> {
  await db.update(projectsTable).set({ deletingAt: null }).where(eq(projectsTable.id, projectId));
}

/**
 * The delete, in three steps (TA-8 closes the gap TA-7 left):
 *   1. Mark the project as being deleted, under its row lock, after checking
 *      no run is in flight. From here no run can be started, scheduled or
 *      picked up by the dispatcher: run creation reads the mark under a share
 *      lock on the same row, and the dispatcher's claim skips a marked project
 *      under the same lock, so each either sees the mark or finishes first and
 *      is seen by the in-flight check.
 *   2. Remove the documents, file then record, one at a time.
 *   3. Delete the project and its repository connections.
 * Any failure after step 1 clears the mark, so a failed delete leaves the
 * project usable.
 */
export async function deleteProject(projectId: number, deps: ProjectDeleteDeps = DEFAULT_DEPS): Promise<ProjectDeleteResult> {
  const sources = await db
    .select({ id: knowledgeSourcesTable.id, storagePath: knowledgeSourcesTable.storagePath })
    .from(knowledgeSourcesTable)
    .where(eq(knowledgeSourcesTable.projectId, projectId))
    .orderBy(knowledgeSourcesTable.id);

  type Mark = { kind: "gone" } | { kind: "refused"; code: FailureCode; status: number } | { kind: "marked" };
  const marked = await db.transaction(async (tx): Promise<Mark> => {
    const [row] = await tx
      .select({ id: projectsTable.id, deletingAt: projectsTable.deletingAt })
      .from(projectsTable)
      .where(eq(projectsTable.id, projectId))
      .for("update");
    if (!row) return { kind: "gone" };
    if (isBeingDeleted(row.deletingAt)) return { kind: "refused", code: "project_delete_in_progress", status: 409 };
    if ((await runsInFlight(projectId, tx)) > 0) return { kind: "refused", code: "project_run_in_flight", status: 409 };
    if (sources.length > 0 && !deps.storageConfigured()) return { kind: "refused", code: "project_documents_storage", status: 503 };
    await tx.update(projectsTable).set({ deletingAt: new Date() }).where(eq(projectsTable.id, projectId));
    return { kind: "marked" };
  });
  if (marked.kind === "gone") return { ok: true, documentsRemoved: 0, repositoriesRemoved: 0 };
  if (marked.kind === "refused") return { ok: false, code: marked.code, status: marked.status, documentsRemoved: 0 };

  let documentsRemoved = 0;
  let finished = false;
  try {
    for (const source of sources) {
      try {
        await deps.removeFile(source.storagePath);
      } catch {
        // classifyStorageError has already logged it safely, with no path or key.
        return { ok: false, code: "project_documents_not_removed", status: 502, documentsRemoved };
      }
      // The file is gone: the record follows it (its passages go by cascade).
      await db.delete(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, source.id));
      documentsRemoved++;
    }

    const result = await db.transaction(async (tx) => {
      const locked = await tx.select({ id: projectsTable.id }).from(projectsTable).where(eq(projectsTable.id, projectId)).for("update");
      if (locked.length === 0) {
        return { ok: true as const, documentsRemoved, repositoriesRemoved: 0 };
      }
      // Cannot happen while the mark holds; kept so a mark that went stale
      // mid-delete still never deletes a project under a running run.
      if ((await runsInFlight(projectId, tx)) > 0) {
        return { ok: false as const, code: "project_run_in_flight" as const, status: 409, documentsRemoved };
      }
      // A repository connection is Kandryn's record of the repository, with its
      // index and scan results. Left behind with no project it would be read by
      // whoever's id it was stored under, who may no longer be in the workspace.
      // The project goes first: the deprecated projects.repository_id (0001) is
      // RESTRICT, so a pre-0020 project still naming its repository there would
      // block the repository's removal. One another project still names there is
      // kept rather than failing the whole delete.
      const repoIds = (
        await tx.select({ id: repositoriesTable.id }).from(repositoriesTable).where(eq(repositoriesTable.projectId, projectId))
      ).map((r) => r.id);
      await tx.delete(projectsTable).where(eq(projectsTable.id, projectId));
      const repos =
        repoIds.length === 0
          ? []
          : await tx
              .delete(repositoriesTable)
              .where(
                and(
                  inArray(repositoriesTable.id, repoIds),
                  notExists(tx.select({ one: sql`1` }).from(projectsTable).where(eq(projectsTable.repositoryId, repositoriesTable.id))),
                ),
              )
              .returning({ id: repositoriesTable.id });
      return { ok: true as const, documentsRemoved, repositoriesRemoved: repos.length };
    });
    finished = result.ok;
    return result;
  } finally {
    // A failed or interrupted delete leaves the project usable again.
    if (!finished) {
      await clearMark(projectId).catch((err) => logger.warn({ err, projectId }, "Could not clear a project deletion mark"));
    }
  }
}
