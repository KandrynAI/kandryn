import { pgTable, serial, integer, text, boolean, timestamp, jsonb, index, check, foreignKey } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { runsTable, type PersistedAegisFinding } from "./runs";
import { teamsTable } from "./teams";

/**
 * An audited override of a blocked Aegis security gate (0034).
 *
 * Its own table rather than columns on `runs`, because a run can be re-scanned
 * — `runs.security_scan` is overwritten in place. The whole value of this record
 * is answering "what exactly was overridden, and why" months later, so the
 * findings are frozen here at override time rather than referenced.
 *
 * Every row is also mirrored to the audit log as `aegis.gate_overridden`; this
 * table is the queryable source for the reporting tiers.
 */
export const aegisOverridesTable = pgTable(
  "aegis_overrides",
  {
    id: serial("id").primaryKey(),
    // ON DELETE SET NULL since 0066 (was CASCADE, which deleted every override
    // with its project's runs). Null means the run was deleted; the findings
    // are frozen below, so the record still reads correctly.
    runId: integer("run_id"),
    suggestionId: integer("suggestion_id"),
    // project_id has NO foreign key, in SQL or here, whatever this comment
    // used to say: a decision record must outlive its project.
    projectId: integer("project_id"),
    teamId: integer("team_id"),

    /** The real authenticated Clerk user who cleared the gate — never a role. */
    overriddenBy: text("overridden_by").notNull(),
    /** runs.run_by_user_id at override time. Null on runs predating 0032. */
    triggeredBy: text("triggered_by"),
    /**
     * Denormalised self-override flag for reporting. Null when the trigger
     * identity is unknown, which is distinct from a known-different actor.
     */
    sameActor: boolean("same_actor"),
    /**
     * Whether projects.require_second_approver was on at the time. Records which
     * rule was in force so a later toggle doesn't rewrite history.
     */
    secondApproverRequired: boolean("second_approver_required").notNull().default(false),

    /** Mandatory. Trimmed non-empty, enforced in the API and by the CHECK below. */
    reason: text("reason").notNull(),

    /** The gate's verbatim reason: coverage (unscanned) vs findings. */
    gateReason: text("gate_reason"),
    findingsSnapshot: jsonb("findings_snapshot")
      .$type<PersistedAegisFinding[]>()
      .notNull()
      .default([]),
    criticalCount: integer("critical_count").notNull().default(0),
    highCount: integer("high_count").notNull().default(0),
    unscannedCount: integer("unscanned_count").notNull().default(0),
    unscannedFiles: jsonb("unscanned_files").$type<string[]>().notNull().default([]),

    /**
     * Did the GitHub status check actually flip to success? False for a
     * non-GitHub repo or a missing token — the override is still recorded, but
     * it had no external effect and the UI must not imply otherwise.
     */
    statusReposted: boolean("status_reposted").notNull().default(false),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("aegis_overrides_run_idx").on(t.runId),
    index("aegis_overrides_team_idx").on(t.teamId, t.createdAt),
    // Mirrors 0034. Declared here too, or `drizzle-kit push` would create this
    // table without it on any database that doesn't already have it — and a
    // blank justification makes the whole record worthless. The name matches the
    // one Postgres assigned 0034's inline CHECK, so push sees no drift against a
    // database that ran the migration by hand.
    check("aegis_overrides_reason_check", sql`btrim(${t.reason}) <> ''`),
    // 0034, SQL-only until 0066 declared it here so push stops dropping it.
    index("aegis_overrides_same_actor_idx").on(t.teamId, t.createdAt.desc().nullsFirst()).where(sql`${t.sameActor}`),
    // 0066. A workspace that holds override decisions cannot be deleted, the
    // rule audit_log follows (0065).
    foreignKey({ name: "aegis_overrides_run_fk", columns: [t.runId], foreignColumns: [runsTable.id] })
      .onDelete("set null"),
    foreignKey({ name: "aegis_overrides_team_fk", columns: [t.teamId], foreignColumns: [teamsTable.id] })
      .onDelete("restrict"),
  ],
);

export type AegisOverride = typeof aegisOverridesTable.$inferSelect;
