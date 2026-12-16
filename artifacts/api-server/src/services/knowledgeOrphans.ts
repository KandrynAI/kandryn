/**
 * Left-behind project documents (TA-8, item f).
 *
 * Until TA-7 a project delete set `knowledge_sources.project_id` to NULL (0066)
 * and left the uploaded file in storage. Those documents belong to no project
 * any more, so nobody can open them, and the file still holds the customer's
 * text. This removes them, run by hand (scripts/knowledge-cleanup/orphans.ts).
 *
 * Rules:
 *   - an orphan is a document whose project_id is NULL or names a project that
 *     no longer exists; a document with a project is never touched;
 *   - per document the FILE goes first and the RECORD only once it has (its
 *     chunks follow by cascade), inside a transaction that re-reads the row
 *     under lock with the same orphan test, so a document is never half done;
 *   - a file that is already gone counts as removed, so a second run after a
 *     partial one finishes the job and a run with nothing to do changes nothing;
 *   - a dry run reads counts only.
 *
 * Nothing in a customer repository or tracker is involved.
 */
import { eq, sql } from "drizzle-orm";
import { db, knowledgeSourcesTable } from "@workspace/db";

const ORPHAN = sql`(${knowledgeSourcesTable.projectId} IS NULL OR NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id = ${knowledgeSourcesTable.projectId}))`;

export interface OrphanSummary {
  documents: number;
  bytes: number;
  chunks: number;
}

export interface CleanupResult {
  dryRun: boolean;
  found: OrphanSummary;
  removed: number;
  failed: number;
}

/** Counts only: how many left-behind documents, their stored bytes and chunks. */
export async function countOrphanedDocuments(): Promise<OrphanSummary> {
  const result = await db.execute<{ documents: number; bytes: string | null; chunks: number }>(sql`
    SELECT count(*)::int AS documents,
           coalesce(sum(${knowledgeSourcesTable.sizeBytes}), 0)::bigint AS bytes,
           coalesce(sum(${knowledgeSourcesTable.chunkCount}), 0)::int AS chunks
      FROM ${knowledgeSourcesTable}
     WHERE ${ORPHAN}`);
  const row = result.rows[0];
  return { documents: row?.documents ?? 0, bytes: Number(row?.bytes ?? 0), chunks: row?.chunks ?? 0 };
}

/**
 * Remove every left-behind document, file then record, one at a time. A file
 * that cannot be removed keeps its record and is counted as failed; the run
 * goes on with the next one, and a later run retries it.
 */
export async function removeOrphanedDocuments(opts: {
  dryRun: boolean;
  removeFile: (storagePath: string) => Promise<void>;
  onFailure?: (sourceId: number, err: unknown) => void;
}): Promise<CleanupResult> {
  const found = await countOrphanedDocuments();
  if (opts.dryRun) return { dryRun: true, found, removed: 0, failed: 0 };

  const ids = (
    await db.select({ id: knowledgeSourcesTable.id }).from(knowledgeSourcesTable).where(ORPHAN).orderBy(knowledgeSourcesTable.id)
  ).map((r) => r.id);

  let removed = 0;
  let failed = 0;
  for (const id of ids) {
    try {
      const done = await db.transaction(async (tx) => {
        const [doc] = await tx
          .select({ id: knowledgeSourcesTable.id, storagePath: knowledgeSourcesTable.storagePath })
          .from(knowledgeSourcesTable)
          .where(sql`${knowledgeSourcesTable.id} = ${id} AND ${ORPHAN}`)
          .for("update");
        // Gone already, or no longer an orphan: nothing to do for this one.
        if (!doc) return false;
        await opts.removeFile(doc.storagePath);
        await tx.delete(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, doc.id));
        return true;
      });
      if (done) removed += 1;
    } catch (err) {
      failed += 1;
      opts.onFailure?.(id, err);
    }
  }
  return { dryRun: false, found, removed, failed };
}
