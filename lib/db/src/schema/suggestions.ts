import { pgTable, serial, text, integer, boolean, numeric, timestamp, index, jsonb, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { runsTable } from "./runs";

/**
 * Persisted rich test case (mirrors shared/types/testCase.ts, minus the
 * client-only `selected` flag). Defined locally because lib/db is a composite
 * project rooted at src/ and cannot import from ../../../../shared.
 */
export interface PersistedTestCase {
  id: string;
  title: string;
  priority: "high" | "medium" | "low";
  type: "happy-path" | "edge-case" | "failure";
  given: string;
  when: string;
  then: string;
  assertion: string;
  tags: string[];
  // Set once the case has been pushed to the PLM (0012). Their presence marks
  // the case as "Pushed" in the UI across reloads.
  plmKey?: string;
  plmUrl?: string;
}

/** Persisted test script (0012) — the runnable file committed to the PR. */
export interface PersistedTestScript {
  filePath: string;
  code: string;
  framework: string;
}

/** Mirrors shared/types/coherence.ts CoherenceFinding (0028, local for the composite build). */
export interface PersistedCoherenceFinding {
  check: "interface_impl" | "type_resolution" | "caller_callee" | "imports";
  severity: "error" | "warning";
  filePath: string;
  line?: number;
  message: string;
  relatedFilePath?: string;
}

/** Mirrors shared/types/scoreBreakdown.ts (kept local for the composite build). */
export interface PersistedScoreDimension {
  score: number;
  weight: number;
  verdict: "strong" | "adequate" | "weak";
  reason: string;
}
export interface PersistedScoreBreakdown {
  correctness: PersistedScoreDimension;
  readability: PersistedScoreDimension;
  minimalDiff: PersistedScoreDimension;
  conventions: PersistedScoreDimension;
  acCoverage: PersistedScoreDimension;
  coherence?: PersistedScoreDimension; // static coherence (Phase 3), injected

  // Behaviour signals (weight 0 — informational). Optional for older runs.
  ambiguityHandling?: PersistedScoreDimension;
  surgicalPrecision?: PersistedScoreDimension;
  overallNarrative: string;
  recommendation: "Recommended" | "Alternative";
  confidence: number;
  confidenceReason: string;
}

/**
 * Persisted change preview (PV-1). Mirrors shared/types/changePreview.ts,
 * defined locally because lib/db is a composite project rooted at src/ and
 * cannot import from ../../../../shared.
 *
 * Paths, operations and rule ids only, with one exception: the `ui` kind's
 * `detail` holds the changed stylesheet declarations and, on request, a
 * model-drawn screen illustration (see `UiPreviewDetail` in the shared type).
 */
export type PersistedPreviewKindName =
  | "behavior"
  | "api"
  | "database"
  | "ui"
  | "query"
  | "integration"
  | "config";

export interface PersistedPreviewFile {
  path: string;
  op: "create" | "edit" | "delete";
  /** Id of the rule that fired, e.g. "db.flyway". */
  rule: string;
  /** The rule is a weak signal (a folder name, an annotation regex). */
  weak?: boolean;
}

export interface PersistedPreviewKind {
  kind: PersistedPreviewKindName;
  files: PersistedPreviewFile[];
  /** Null except for `ui`, which carries `UiPreviewDetail` (shared/types/changePreview.ts). */
  detail: object | null;
}

export interface PersistedChangePreview {
  version: 1;
  generatedAt: string;
  kinds: PersistedPreviewKind[];
  ignored: Array<{ path: string; reason: string }>;
  unclassified: string[];
  /** A fixed code and sentence chosen by code, never a raw error. */
  failure?: { code: "classifier_error" | "files_unavailable"; message: string };
}

export type PersistedPreviewStatus =
  | "not_applicable"
  | "preparing"
  | "ready"
  | "partial"
  | "failed";

/**
 * A persisted agent suggestion produced by a run. Mirrors the CodeSuggestion
 * shape (shared/types/codeSuggestion.ts) so runs can be committed from later.
 */
export const suggestionsTable = pgTable(
  "suggestions",
  {
    id: serial("id").primaryKey(),
    runId: integer("run_id")
      .notNull()
      .references(() => runsTable.id, { onDelete: "cascade" }),
    agent: text("agent").$type<"claude" | "openai" | "copilot" | "antigravity">().notNull(),
    // Exact generation model string, e.g. "claude-sonnet-4-5" / "gpt-4o" (0030,
    // governance item 2). Null on pre-instrumentation rows (not backfilled) and
    // on mock demo agents.
    model: text("model"),
    // @deprecated (0022) — the change set now lives in suggestion_files (one row
    // per file). Nullable and no longer written; kept for rollback safety. Read
    // a suggestion's files via `suggestion_files WHERE suggestion_id=…`.
    code: text("code"),
    explanation: text("explanation").notNull(),
    // @deprecated (0022) — see `code`. Resolve the file(s) via suggestion_files.
    filePath: text("file_path"),
    language: text("language").notNull(),
    score: integer("score"),
    recommendation: text("recommendation"),
    testCases: jsonb("test_cases").$type<PersistedTestCase[]>().notNull().default([]),
    testScript: jsonb("test_script").$type<PersistedTestScript | null>(),
    scoreBreakdown: jsonb("score_breakdown").$type<PersistedScoreBreakdown | null>(),
    scoreNarrative: text("score_narrative"),
    // Superseded by a later plan revision's regeneration (Phase 2 PR3, 0027).
    // Retained (never deleted) so a prior revision stays readable; the run detail
    // shows only non-superseded suggestions.
    superseded: boolean("superseded").notNull().default(false),
    // Static coherence check (Phase 3, 0028). Score 0–1; status passed|warnings|
    // failed; findings mirror shared/types/coherence.ts CoherenceFinding.
    coherenceScore: numeric("coherence_score"),
    coherenceStatus: text("coherence_status").$type<"passed" | "warnings" | "failed" | null>(),
    coherenceFindings: jsonb("coherence_findings").$type<PersistedCoherenceFinding[] | null>(),
    // Change preview (PV-1): which kinds of change this suggestion contains.
    // Null on rows written before the feature — the card does not render then.
    preview: jsonb("preview").$type<PersistedChangePreview | null>(),
    previewStatus: text("preview_status").$type<PersistedPreviewStatus | null>(),
    // M generation (0074, M-3a): what the change needs that Kandryn did not
    // make (an option, a protocol, a remote procedure, a template or a data
    // dictionary change), one line each, as the agent listed them. Null on
    // every suggestion that is not for an M repository. Untrusted model text:
    // shown as text, never as markup.
    mNeeded: jsonb("m_needed").$type<Array<{ kind: string; text: string }> | null>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("suggestions_run_id_idx").on(t.runId),
    // 0007, SQL-only until 0066 declared it here so push stops dropping it.
    index("suggestions_test_cases_idx").using("gin", t.testCases),
    check("suggestions_m_needed_chk", sql`${t.mNeeded} IS NULL OR jsonb_typeof(${t.mNeeded}) = 'array'`),
  ],
);

export const insertSuggestionSchema = createInsertSchema(suggestionsTable).omit({
  id: true,
  createdAt: true,
});
export type InsertSuggestion = z.infer<typeof insertSuggestionSchema>;
export type Suggestion = typeof suggestionsTable.$inferSelect;
