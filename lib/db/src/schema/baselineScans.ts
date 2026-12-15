import { pgTable, serial, integer, text, timestamp, numeric, jsonb, index, check, foreignKey } from "drizzle-orm/pg-core";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { repositoriesTable } from "./repositories";
import { teamsTable } from "./teams";

/**
 * A baseline security scan of an existing codebase (0035).
 *
 * Not a run, and deliberately not stored on one. A run's Aegis scan gates a
 * change set about to merge; a baseline scan describes code that is already
 * there, so there is nothing to block and no gate state to record. Coverage
 * (`filesScanned` of `filesTotal`) is what an auditor needs instead.
 */
export const baselineScansTable = pgTable(
  "baseline_scans",
  {
    id: serial("id").primaryKey(),
    repositoryId: integer("repository_id")
      .notNull()
      .references((): AnyPgColumn => repositoriesTable.id, { onDelete: "cascade" }),
    // project_id has NO foreign key, in SQL or here: no file ever added one.
    // team_id's key (0066, ON DELETE SET NULL) is in the table config below.
    projectId: integer("project_id"),
    teamId: integer("team_id"),
    triggeredBy: text("triggered_by").notNull(),

    status: text("status").$type<BaselineScanStatus>().notNull().default("queued"),

    filesTotal: integer("files_total").notNull().default(0),
    filesScanned: integer("files_scanned").notNull().default(0),
    /** Excluded before scanning (binary, vendored, over the size cap). */
    filesSkipped: integer("files_skipped").notNull().default(0),

    criticalCount: integer("critical_count").notNull().default(0),
    highCount: integer("high_count").notNull().default(0),
    mediumCount: integer("medium_count").notNull().default(0),
    lowCount: integer("low_count").notNull().default(0),

    /**
     * The ordered file list this scan's batch was built from (0036).
     * A request's `custom_id` is `f<index>` into THIS array. It is frozen at
     * submit and never recomputed: re-deriving it at collection time attributed
     * findings to whatever file had drifted into the slot after a push.
     */
    filePaths: jsonb("file_paths").$type<string[]>().notNull().default([]),
    // The folder this scan was limited to, with no leading or trailing slash
    // (0049). Null means the whole repository, which is every scan written
    // before the column. Stored because the findings only describe this
    // subtree: a reader comparing two scans of the same repository needs to
    // know one of them looked at a tenth of it.
    pathPrefix: text("path_prefix"),

    /** The Anthropic Message Batch backing this scan; the cron dispatcher polls it. */
    batchId: text("batch_id"),
    /**
     * The model this scan's batch was submitted on (0037). Null for scans that
     * predate the column. Recorded because it is not always the default: an
     * organisation on zero data retention cannot reach the Covered Model and
     * falls back, and an auditor reading a finding needs to know what produced it.
     */
    model: text("model"),
    /** What the admin was shown and approved before any spend began. */
    estimatedCostUsd: numeric("estimated_cost_usd", { precision: 10, scale: 4 }),
    // What it actually cost, recorded at collection (0050).
    //
    // Until this column, nothing in the product recorded a real charge: the
    // estimate was stored and never checked against anything, so the weights
    // behind it could not be calibrated and an over-estimate could not be
    // found. The TOKENS are the facts the provider reported; the cost is those
    // tokens priced by the rate table in baselineScanCore, so a scan can be
    // re-priced if a published rate moves. Null on a scan that predates the
    // column, and the cost alone is null for a model with no rate rather than
    // reading as free.
    actualCostUsd: numeric("actual_cost_usd", { precision: 10, scale: 4 }),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    // 0062 (applied in production; declared here at 0066 so push stops
    // dropping them). Nothing in this repository writes them yet.
    rulePackVersion: text("rule_pack_version"),
    dataAsOf: timestamp("data_as_of", { withTimezone: true }),

    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("baseline_scans_repo_idx").on(t.repositoryId, t.createdAt),
    index("baseline_scans_team_idx").on(t.teamId, t.createdAt),
    // 0035, SQL-only until 0066 declared it here so push stops dropping it.
    index("baseline_scans_active_idx").on(t.status).where(sql`${t.status} = 'scanning'`),
    // The workspace is a hint; the repository link decides the row's life (0066).
    foreignKey({ name: "baseline_scans_team_fk", columns: [t.teamId], foreignColumns: [teamsTable.id] })
      .onDelete("set null"),
  ],
);

export type BaselineScanStatus = "queued" | "scanning" | "succeeded" | "failed" | "canceled";
export type BaselineFindingStatus = "open" | "acknowledged" | "pushed";

/**
 * One finding from a baseline scan. A row rather than an element of a jsonb
 * blob, because each is triaged on its own — acknowledged with a reason, or
 * pushed to the tracker — and matched against the next scan by fingerprint.
 */
export const baselineFindingsTable = pgTable(
  "baseline_findings",
  {
    id: serial("id").primaryKey(),
    scanId: integer("scan_id")
      .notNull()
      .references((): AnyPgColumn => baselineScansTable.id, { onDelete: "cascade" }),

    severity: text("severity").notNull(),
    owasp: text("owasp").notNull().default("Other"),
    filePath: text("file_path").notNull(),
    title: text("title").notNull(),
    detail: text("detail").notNull().default(""),
    lineRef: text("line_ref"),
    remediation: text("remediation").notNull().default(""),

    /**
     * hash(filePath, normalised title, owasp) — see `findingFingerprint`.
     * Excludes the line number on purpose: an edit elsewhere in the file shifts
     * every line below it, and a finding the team already triaged must not come
     * back as new.
     */
    fingerprint: text("fingerprint").notNull(),

    plmTicketKey: text("plm_ticket_key"),
    plmTicketUrl: text("plm_ticket_url"),

    status: text("status").$type<BaselineFindingStatus>().notNull().default("open"),
    acknowledgedBy: text("acknowledged_by"),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgeReason: text("acknowledge_reason"),

    // 0061 (applied in production; declared here at 0066 so push stops
    // dropping them). Nothing in this repository writes them yet; `owasp`
    // stays the 2021 key.
    kind: text("kind").notNull().default("code"),
    ruleId: text("rule_id"),
    owasp2025: text("owasp_2025"),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("baseline_findings_scan_idx").on(t.scanId),
    check(
      "baseline_findings_kind_chk",
      sql`${t.kind} IN ('code','vulnerable_package','malicious_package','end_of_life','secret')`,
    ),
    index("baseline_findings_fingerprint_idx").on(t.fingerprint),
    // Mirrors 0035. Declared here too, or `drizzle-kit push` creates the table
    // without it: a dismissal with no stated reason is not auditable.
    check(
      "baseline_findings_ack_has_reason",
      sql`${t.status} <> 'acknowledged' OR btrim(coalesce(${t.acknowledgeReason}, '')) <> ''`,
    ),
  ],
);

/**
 * A run of the security rule pack against its evaluation corpus (0062).
 * Applied in production and declared here at 0066 so push stops dropping the
 * table. Nothing in this repository reads or writes it yet.
 */
export const securityEvalRunsTable = pgTable("security_eval_runs", {
  id: serial("id").primaryKey(),
  rulePackVersion: text("rule_pack_version").notNull(),
  model: text("model").notNull(),
  dataAsOf: timestamp("data_as_of", { withTimezone: true }),
  corpusVersion: text("corpus_version").notNull(),
  cases: integer("cases").notNull(),
  detected: integer("detected").notNull(),
  falsePositives: integer("false_positives").notNull(),
  results: jsonb("results").notNull().default([]),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type BaselineScan = typeof baselineScansTable.$inferSelect;
export type BaselineFinding = typeof baselineFindingsTable.$inferSelect;
