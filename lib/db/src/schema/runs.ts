import { pgTable, serial, text, integer, bigint, boolean, timestamp, index, jsonb, foreignKey, type AnyPgColumn } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { projectsTable } from "./projects";
import { tasksTable } from "./tasks";
import { repositoriesTable } from "./repositories";

export type RunStatus =
  | "scheduled"
  | "queued"
  | "running"
  // Phase 4 (0029): the confidence gate parked this run — its plan is below the
  // project threshold and awaits a human decision before generation. A distinct
  // status (not `running`) so the dispatcher's stuck-run sweep never reaps it.
  | "awaiting_review"
  // Sequence Guard (0038): a scheduled run whose order check turned up a
  // warning the scheduling user never acknowledged. Like awaiting_review it is
  // a distinct status, not `running`, so the dispatcher's stuck-run sweep
  // cannot reap something that is deliberately waiting for a human.
  | "held"
  | "succeeded"
  | "failed"
  | "canceled";

export type ReviewStatus = "pending" | "running" | "done" | "failed";

/**
 * Veria review result, persisted on the run. Mirrors
 * shared/types/reviewResult.ts (kept local because lib/db is a composite
 * project rooted at src/ and cannot import from ../../../../shared).
 */
export interface PersistedReviewFinding {
  type: "strength" | "gap" | "risk";
  title: string;
  detail: string;
  acRef?: string;
  severity?: "low" | "medium" | "high";
  /** The changed file this finding concerns, when file-specific (Phase 2). */
  filePath?: string;
}
export interface PersistedReviewResult {
  summary: string;
  acCoverage: { covered: string[]; missed: string[]; partial: string[] };
  findings: PersistedReviewFinding[];
  reviewerNote: string;
  generatedAt: string;
}

/**
 * Aegis security scan result, persisted on the run. Mirrors
 * shared/types/aegisResult.ts (kept local because lib/db is a composite project
 * rooted at src/ and cannot import from ../../../../shared).
 */
export interface PersistedAegisFinding {
  id: string;
  severity: "critical" | "high" | "medium" | "low" | "info";
  owasp: string;
  /** Changed file this finding is in (assigned from the scanned file). Optional
   *  so legacy single-file scan rows still parse. */
  filePath?: string;
  title: string;
  detail: string;
  lineRef?: string;
  remediation: string;
  cveRef?: string;
  plmTicketUrl?: string;
  plmTicketKey?: string;
  pushedToBoard?: boolean;
  remediationRunId?: number;
  remediationStatus?: "pending" | "running" | "committed" | "failed";
  /** SEC-1: the checked line, and where the finding sits relative to the change
   *  (decided by the server). Absent on scans from before SEC-1. */
  line?: number;
  origin?: "introduced" | "existing" | "unknown";
}
export interface PersistedAegisScanResult {
  summary: string;
  findings: PersistedAegisFinding[];
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  gateDecision: "approved" | "blocked";
  gateReason: string;
  // Per-file coverage (fail-closed gate). Optional so legacy single-file scan
  // rows (which stored `scannedFile`) still parse.
  scannedFiles?: string[];
  unscannedFiles?: string[];
  filesTotal?: number;
  filesScanned?: number;
  /** SEC-1: notes that are not vulnerabilities (older scans kept them as
   *  "info" findings), and files whose changed parts did not all fit. */
  observations?: Array<{ filePath: string; title: string; detail: string; lineRef?: string }>;
  partialFiles?: Array<{ filePath: string; unsentRanges: Array<[number, number]> }>;
  generatedAt: string;
}

/**
 * Record of the project context compiled into a run's prompts (0040). Mirrors
 * shared/types/contextPack.ts (kept local because lib/db is a composite project
 * rooted at src/ and cannot import from ../../../../shared).
 */
export interface PersistedContextManifestSection {
  kind: "parent_chain" | "reference_material";
  /** How many entries of this kind made it into the pack. */
  included: number;
  /** How many were available before the budget was applied. */
  available: number;
  truncated: boolean;
  /**
   * Identifiers only — tracker keys (or `#<id>`) for ancestors, and
   * `<sourceId>:<chunkId>` for document passages (0041). Never titles,
   * headings or text.
   */
  refs: string[];
}
/** What the UI style profile contributed to the prompt (0042). */
export interface PersistedContextManifestUiStyle {
  profileId: number;
  revision: number;
  injected: true;
  approxTokens: number;
}
export interface PersistedContextManifest {
  /** 1 = parent chain + references only; 2 adds `uiStyle`. Readers tolerate both. */
  version: 1 | 2;
  compiledAt: string;
  budgetTokens: number;
  usedTokens: number;
  truncated: boolean;
  sections: PersistedContextManifestSection[];
  uiStyle?: PersistedContextManifestUiStyle;
}

/**
 * A durable execution of the agent pipeline against a work item. Every run
 * (manual or scheduled) is a row here so background/scheduled runs have somewhere
 * to persist results (there is no HTTP response to return to).
 */
export const runsTable = pgTable(
  "runs",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projectsTable.id, { onDelete: "cascade" }),
    workItemId: integer("work_item_id")
      .notNull()
      .references(() => tasksTable.id, { onDelete: "cascade" }),
    // The repository this run targets, snapshotted at creation from the project's
    // binding (0020). The FK (runs_repository_id_fkey, ON DELETE SET NULL) is
    // declared in the table config below, under 0020's name, so execution and commit read one fixed
    // repo instead of re-deriving — closing the mid-flight rebinding window and
    // making "which repo did this run touch" answerable from the row. Nullable
    // only for legacy rows the backfill could not resolve.
    repositoryId: integer("repository_id"),
    status: text("status").$type<RunStatus>().notNull(),
    trigger: text("trigger").$type<"manual" | "scheduled">().notNull(),
    refinePrompt: text("refine_prompt"),
    autoCommit: boolean("auto_commit").notNull().default(false),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    error: text("error"),
    prUrl: text("pr_url"),
    commitHash: text("commit_hash"),
    // The suggestion that was committed (auto or manual). Plain pointer, no FK
    // constraint — declaring one here would create a runs<->suggestions import
    // cycle in the schema. Consumers null-check it. Used by test generation to
    // recover the chosen suggestion's code.
    committedSuggestionId: integer("committed_suggestion_id"),
    // Whether this run's code context came from the Graphify knowledge graph
    // (precise, low-token) rather than the keyword fallback (0011_run_graph_context.sql).
    usedGraphContext: boolean("used_graph_context").notNull().default(false),
    /**
     * Generation agents that threw instead of answering (0039). A run asks both
     * models in parallel and keeps whichever reply; before this column a
     * failure was logged and then invisible, so a run could quietly drop from
     * two candidates to one. Null when every agent answered. Written as
     * `{ agent, code }` since the run-page follow-up to PV-1; older rows carry
     * only `message` (raw text), which no reader shows any more.
     */
    agentFailures: jsonb("agent_failures").$type<Array<{ agent: string; code?: string; message?: string }> | null>().default(null),
    /**
     * What project context this run's prompts carried (0040). Identifiers,
     * paths and counts only — never the pack text, so reading a manifest
     * cannot widen what the reader can see. Null for runs predating the
     * column and for runs whose pack came out empty.
     */
    contextManifest: jsonb("context_manifest").$type<PersistedContextManifest | null>().default(null),
    /**
     * Whose model credentials this run spent: "personal" (the user's own keys),
     * "workspace" (the ones an admin saved) or "kandryn" (the platform's).
     * 0045 shipped this with "own" where "personal" now stands; 0046 renames
     * the stored value. Stamped at creation from the run OWNER's
     * preference, so a team admin approving someone else's parked plan cannot
     * move the cost. Null for runs created before the column existed.
     *
     * The source only. A key, or any fragment of one, never reaches this table.
     */
    agentKeySource: text("agent_key_source").$type<"personal" | "workspace" | "kandryn" | null>().default(null),
    /**
     * Which git token this run used: "personal" (the triggering user's) or
     * "workspace" (the one an admin saved). Stamped at creation beside
     * agentKeySource, for the same reason and with the same rule: the source
     * only, never a token.
     */
    githubSource: text("github_source").$type<"personal" | "workspace" | null>().default(null),
    // Human-readable stack this run targeted, e.g. "react · nodejs · postgresql"
    // (0013_run_stack.sql). Null for runs created before the column existed.
    stackDesc: text("stack_desc"),
    // Veria review (0009_veria_review.sql). Both nullable — populated only when
    // the user runs Veria on a committed run.
    review: jsonb("review").$type<PersistedReviewResult | null>().default(null),
    reviewStatus: text("review_status").$type<ReviewStatus | null>().default(null),
    // Aegis security scan (0014_aegis.sql). All nullable — populated only when
    // the user runs Aegis on a committed run.
    securityScan: jsonb("security_scan").$type<PersistedAegisScanResult | null>().default(null),
    securityScanStatus: text("security_scan_status")
      .$type<"pending" | "running" | "done" | "failed" | "skipped" | null>()
      .default(null),
    securityGate: text("security_gate").$type<"approved" | "blocked" | "pending" | null>().default(null),
    // Narratia runbook (0015_narratia.sql). Populated only when the user
    // generates a runbook for a committed run.
    runbook: text("runbook"),
    runbookStatus: text("runbook_status")
      .$type<"pending" | "running" | "done" | "failed" | null>()
      .default(null),
    runbookTarget: text("runbook_target"), // 'markdown' | 'confluence' | 'notion'
    runbookUrl: text("runbook_url"), // URL after push (confluence/notion/markdown)
    // When the current "running" claim was taken (0056_runbook_claim.sql), so a
    // claim left by a killed function can be taken again after five minutes.
    runbookStartedAt: timestamp("runbook_started_at", { withTimezone: true }),
    // Aegis remediation (0016_aegis_remediation.sql). For a remediation run,
    // parentRunId points at the run whose Aegis scan produced the finding.
    parentRunId: integer("parent_run_id").references((): AnyPgColumn => runsTable.id, {
      onDelete: "set null",
    }),
    triggerContext: text("trigger_context"), // manual|scheduled|remediation|breakdown
    // The team member who triggered this run (0017); may differ from userId
    // (project owner) in team context.
    runByUserId: text("run_by_user_id"),
    // Who approved a parked (awaiting_review) plan, and when (0032, governance
    // item 6). Null until an awaiting_review run is approved. Durable record for
    // segregation-of-duties auditing and the explanation report.
    approvedByUserId: text("approved_by_user_id"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    /**
     * High-water mark for this run's timeline events (0044). An emitter claims a
     * block of `seq` values with `UPDATE … SET event_seq = event_seq + n
     * RETURNING event_seq` **inside the insert's own transaction**, so the row
     * lock is held to commit and `seq` order equals commit order.
     *
     * Not an ornament: a global sequence (or `run_events.id`) is allocated
     * outside the transaction, so two concurrent emitters can take 1 and 2, the
     * holder of 2 can commit first, and a poll landing between the commits
     * advances its cursor past 1 — which is then never delivered. Measured in
     * docs/investigations/live-run-timeline.md §8.1. Concurrent emitters on one
     * run are rare (a user firing Veria and Aegis together), so the
     * serialization this causes costs nothing in practice.
     */
    eventSeq: bigint("event_seq", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("runs_user_id_idx").on(t.userId),
    // Dispatcher query: scheduled runs that are due, ordered by time.
    index("runs_status_scheduled_idx").on(t.status, t.scheduledAt),
    // Kandryn-funded runs for one user in a window: the daily cap counts on it,
    // and cost reporting will read it. Declared here as well as in 0045 because
    // drizzle-kit push DROPS an index it cannot see in the schema (the 0041
    // pitfall), silently.
    index("runs_agent_key_source_idx")
      .on(t.userId, t.createdAt)
      .where(sql`agent_key_source = 'kandryn'`),
    // 0020's key, declared here (0066) so push stops dropping it.
    foreignKey({ name: "runs_repository_id_fkey", columns: [t.repositoryId], foreignColumns: [repositoriesTable.id] })
      .onDelete("set null"),
    // Project-scoped reads, newest first (0066).
    // Plain SQL DESC means NULLS FIRST; Drizzle's .desc() alone is NULLS LAST.
    index("runs_project_created_idx").on(t.projectId, t.createdAt.desc().nullsFirst()),
    // SQL-only until 0066 declared them, so push stops dropping them.
    index("runs_review_status_idx").on(t.reviewStatus).where(sql`${t.reviewStatus} IS NOT NULL`), // 0009
    index("runs_security_gate_idx").on(t.securityGate).where(sql`${t.securityGate} IS NOT NULL`), // 0014
    index("runs_parent_run_id_idx").on(t.parentRunId).where(sql`${t.parentRunId} IS NOT NULL`), // 0016
    index("runs_run_by_idx").on(t.runByUserId).where(sql`${t.runByUserId} IS NOT NULL`), // 0017
  ],
);

export const insertRunSchema = createInsertSchema(runsTable).omit({
  id: true,
  createdAt: true,
});
export type InsertRun = z.infer<typeof insertRunSchema>;
export type Run = typeof runsTable.$inferSelect;
