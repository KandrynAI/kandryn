import {
  pgTable,
  serial,
  integer,
  text,
  boolean,
  jsonb,
  timestamp,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { suggestionsTable } from "./suggestions";

/**
 * Mirrors shared/types/codeSuggestion.ts ApplyReason / ApplyDetail (kept local
 * because lib/db is a composite lib that does not import shared/types).
 */
type ApplyReason =
  | "no_match"
  | "multiple_matches"
  | "overlap"
  | "missing_file"
  | "create_exists"
  | "repair_failed"
  | "other";
type ApplyDetail = {
  hunkIndex?: number;
  hunkCount?: number;
  repairAttempted?: boolean;
  repairOutcome?:
    | "fixed"
    | "no_reply"
    | "still_no_match"
    | "declined"
    | "cut_off"
    | "error"
    | "none_fits"
    | "not_a_candidate"
    | "spacing_changed";
  /** M-3f: the search differed from this file line only in spacing. Type only, no SQL (jsonb). */
  spacingLine?: number;
  contextTruncated?: boolean;
  deleteMissing?: boolean;
  repairKind?: "hunk" | "path";
  originalPath?: string;
  chosenPath?: string;
  pathCandidates?: string[];
  /** M-0: the file is never read; the kind only. Type only, no SQL (jsonb). */
  neverRead?: "global_export" | "transport" | "database" | "health_message" | "environment";
  /** M-3a: why an M routine was refused, or that it was changed under the owned-package rule. Type only, no SQL (jsonb). */
  mRoutine?:
    | "m_routine_compiled"
    | "m_routine_do_not_modify"
    | "m_build_piece_changed"
    | "m_line2_moved"
    | "m_new_routine_exists"
    | "m_new_routine_not_owned"
    | "m_new_routine_name"
    | "m_new_routine_settings"
    | "m_code_above_first_entry"
    | "m_label_duplicate"
    | "m_routine_not_in_plan"
    | "do_not_modify_owned";
  mLine2?: "kept" | "patch_added" | "patch_list_full" | "written";
  mPackage?: string | null;
  mOtherPackageCalls?: { call: string; package: string | null }[];
};

/**
 * One file within a suggestion's change set (Phase 0 multi-file scaffolding,
 * 0022). A suggestion currently always has exactly one row here; the table
 * exists so later phases can persist coordinated multi-file diffs. Mirrors
 * shared/types/codeSuggestion.ts SuggestionFile.
 */
export const suggestionFilesTable = pgTable(
  "suggestion_files",
  {
    id: serial("id").primaryKey(),
    suggestionId: integer("suggestion_id")
      .notNull()
      .references(() => suggestionsTable.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    op: text("op").$type<"create" | "edit" | "delete">().notNull(),
    filePath: text("file_path").notNull(),
    content: text("content").notNull(),
    // Search/replace hunks for an edit (Phase 1, 0023). Null for create/delete.
    hunks: jsonb("hunks").$type<Array<{ search: string; replace: string }> | null>(),
    // Git blob SHA of the source file read when the edit/delete was resolved
    // (Phase 1, 0023). Compared before commit to detect a branch that moved.
    sourceBlobSha: text("source_blob_sha"),
    // Structured, server-computed diff (Phase 1 PR2, 0024) — full-context hunks
    // with intraline ranges, so the client renders the diff without the original.
    diff: jsonb("diff"),
    resolved: boolean("resolved").notNull().default(false),
    applyStatus: text("apply_status")
      .$type<"pending" | "applied" | "failed">()
      .notNull()
      .default("pending"),
    applyError: text("apply_error"),
    // Why a file failed to apply, as a code (0058): no_match, multiple_matches,
    // overlap, missing_file, create_exists, repair_failed, other. Null when the
    // file applied, and on every row written before 0058. `apply_error` keeps
    // its text for display; nothing reads its wording as a key.
    applyReason: text("apply_reason").$type<ApplyReason>(),
    // What happened on the way (0058): the failing hunk, whether a repair ran
    // and how it ended, whether the agent saw this file only in part, and a
    // delete of a path that was not there. Identifiers and flags only.
    applyDetail: jsonb("apply_detail").$type<ApplyDetail>(),
    // Why this file falls outside the change plan (Phase 2 PR2, 0026). Null for
    // planned files. Captured, not scored in this phase.
    deviationReason: text("deviation_reason"),
    linesAdded: integer("lines_added").notNull().default(0),
    linesRemoved: integer("lines_removed").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("suggestion_files_suggestion_seq_idx").on(t.suggestionId, t.seq),
    index("suggestion_files_suggestion_id_idx").on(t.suggestionId),
    check(
      "suggestion_files_apply_reason_chk",
      sql`${t.applyReason} IS NULL OR ${t.applyReason} IN ('no_match', 'multiple_matches', 'overlap', 'missing_file', 'create_exists', 'repair_failed', 'other')`,
    ),
  ],
);

export const insertSuggestionFileSchema = createInsertSchema(suggestionFilesTable).omit({
  id: true,
  createdAt: true,
});
export type InsertSuggestionFile = z.infer<typeof insertSuggestionFileSchema>;
export type SuggestionFileRow = typeof suggestionFilesTable.$inferSelect;
