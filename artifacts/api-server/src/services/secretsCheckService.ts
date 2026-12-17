/**
 * The secrets check for a run (SD-2): the database half of secretsCheck.ts.
 *
 * Computed when it is read, never stored: there is no column or row that
 * could hold a matched value by mistake. It reads the committed suggestion's
 * files in two steps so a ".env" file's content is never loaded at all: the
 * paths first, then the content and diff of only the paths the check may read.
 *
 * Results sit beside the security scan and decide nothing: no gate, count,
 * status, override or commit file reads this (dependencyGate.guard.test.ts).
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, suggestionFilesTable } from "@workspace/db";
import type { DiffHunk } from "../../../../shared/types/codeSuggestion.js";
import { checkAddedLines, isNeverReadFile, type CheckedFile, type SecretsCheck } from "./secretsCheck.js";

export type RunSecrets =
  | { status: "not_committed" }
  | ({ status: "checked" } & SecretsCheck);

export async function secretsForRun(run: { committedSuggestionId: number | null }): Promise<RunSecrets> {
  if (run.committedSuggestionId == null) return { status: "not_committed" };
  const suggestionId = run.committedSuggestionId;
  const heads = await db
    .select({ id: suggestionFilesTable.id, filePath: suggestionFilesTable.filePath, op: suggestionFilesTable.op })
    .from(suggestionFilesTable)
    .where(eq(suggestionFilesTable.suggestionId, suggestionId))
    .orderBy(asc(suggestionFilesTable.seq));
  const readable = heads.filter((h) => !isNeverReadFile(h.filePath) && h.op !== "delete").map((h) => h.id);
  const bodies = readable.length
    ? await db
        .select({ id: suggestionFilesTable.id, content: suggestionFilesTable.content, diff: suggestionFilesTable.diff })
        .from(suggestionFilesTable)
        .where(and(eq(suggestionFilesTable.suggestionId, suggestionId), inArray(suggestionFilesTable.id, readable)))
    : [];
  const byId = new Map(bodies.map((b) => [b.id, b]));
  const files: CheckedFile[] = heads.map((h) => ({
    filePath: h.filePath,
    op: h.op as CheckedFile["op"],
    content: byId.get(h.id)?.content ?? null,
    diff: (byId.get(h.id)?.diff ?? null) as DiffHunk[] | null,
  }));
  return { status: "checked", ...checkAddedLines(files) };
}
