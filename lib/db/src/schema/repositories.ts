import { pgTable, serial, text, timestamp, jsonb, integer, boolean, index, foreignKey } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { projectsTable } from "./projects";

/**
 * Graphify knowledge graph, persisted per repository (0010_graphify_graph.sql).
 * Mirrors shared/types/graphifyGraph.ts (kept local because lib/db is a
 * composite project rooted at src/ and cannot import from ../../../../shared).
 */
export interface PersistedGraphifyGraph {
  nodes: Array<{
    id: string;
    label: string;
    fileType?: string;
    sourceFile?: string;
    sourceLocation?: string;
    community?: number;
    degree?: number;
  }>;
  edges: Array<{ source: string; target: string; relation: string; confidence: string }>;
  metadata: { files: number; nodes: number; edges: number; builtAt?: string; repoUrl?: string };
}

export const repositoriesTable = pgTable(
  "repositories",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    provider: text("provider").notNull(),
    // Nullable so a repository flagged as needing reconfiguration (its URL failed
    // validation, e.g. owner === repo) can have its URL cleared without deleting
    // the record (0019).
    url: text("url"),
    defaultBranch: text("default_branch").notNull().default("main"),
    // Owning project (0019). The FK (repositories_project_id_fkey, ON DELETE
    // SET NULL) is declared in the table config below under 0019's name; the
    // config is built lazily, so the projects <-> repositories import cycle is
    // harmless there. Populated when a project binds this repo.
    projectId: integer("project_id"),
    // Set true when the stored URL failed validation and was cleared (0019). The UI
    // surfaces a reconfiguration banner; a successful URL update clears the flag.
    needsReconfiguration: boolean("needs_reconfiguration").notNull().default(false),
    // Set true when this row was cloned from a repo shared by multiple projects
    // during the 0020 split — its URL/stack/graph may have been built from another
    // project's codebase and must be confirmed. The UI surfaces a verification
    // banner; confirming (or updating the URL) clears the flag.
    needsVerification: boolean("needs_verification").notNull().default(false),
    stackProfile: jsonb("stack_profile").notNull(),
    // How many files Kandryn never reads, by kind (M-0, 0071). Kinds and counts
    // only, never a path or content. Null until first counted.
    neverReadSummary: jsonb("never_read_summary").$type<{
      total: number;
      kinds: Array<{ kind: string; count: number }>;
      countedAt: string;
    } | null>(),
    // Graphify knowledge graph (0010). All nullable — populated on upload/index.
    graphJson: jsonb("graph_json").$type<PersistedGraphifyGraph | null>().default(null),
    graphBuiltAt: timestamp("graph_built_at", { withTimezone: true }),
    graphNodeCount: integer("graph_node_count"),
    // Rebuild lifecycle (0021): idle → indexing (on trigger) → succeeded|failed
    // (on callback). graphError holds the failure text. Gives the UI a real
    // completion/failure signal instead of a silent "0 nodes" build.
    // `stale` (no migration — text column) is set when the repository URL changes:
    // the existing graph was built against different content, so retrieval must
    // refuse it and fall back to tree-only planning until a rebuild succeeds.
    // `queued` (0048) is what makes indexing survive a serverless response: a
    // trigger that could not reach the microservice parks here and the cron
    // dispatcher drains it, rather than the request being the only chance the
    // index ever gets.
    graphStatus: text("graph_status")
      .$type<"idle" | "queued" | "indexing" | "succeeded" | "failed" | "stale">()
      .notNull()
      .default("idle"),
    graphError: text("graph_error"),
    // When the in-flight index was started, and by whom (0047). graphStartedAt
    // is what makes `indexing` a CLAIM rather than a permanent state: without a
    // timestamp, an index whose callback never arrives leaves the status
    // `indexing` for ever and the duplicate guard then refuses every rebuild,
    // so the repository becomes permanently un-indexable. Reclaimable after
    // INDEX_CLAIM_STALE_MINUTES (services/graphUsability.ts). The same shape
    // ui_style_profiles.claimed_at uses, for the same reason.
    graphStartedAt: timestamp("graph_started_at", { withTimezone: true }),
    graphTriggeredBy: text("graph_triggered_by"),
    // What the customer asked for when they connected this repository, and
    // when it was acted on (0048). Union inlined because lib/db is a composite
    // project rooted at src/ and cannot import from ../../../../shared — see
    // shared/types/repoSetup.ts, which is the source of truth. Nullable: every
    // row written before 0048 predates the question and reads as the default.
    setupChoice: text("setup_choice").$type<"none" | "index" | "index_scan" | "index_scan_review" | null>().default(null),
    setupCompletedAt: timestamp("setup_completed_at", { withTimezone: true }),
    // Why the chosen setup could not be honoured, in words a customer reads
    // (0048): no model key, above the file cap, a scan already running. Null
    // when it worked. Set together with setupCompletedAt, because a refusal is
    // a final answer rather than something to retry every five minutes.
    setupError: text("setup_error"),
    // The dependency inventory read (0064, SD-1b). requested = a fresh read was
    // asked for on demand; claimed = a read is in progress, the one claim two
    // dispatcher ticks race for, reclaimable after a few minutes so a read
    // that died cannot pin the repository. The snapshots themselves live in
    // dependency_snapshots (0060).
    dependenciesRequestedAt: timestamp("dependencies_requested_at", { withTimezone: true }),
    dependenciesClaimedAt: timestamp("dependencies_claimed_at", { withTimezone: true }),
    /** SD-1c (0069): the per-repository claim on matching its inventory. */
    dependenciesMatchClaimedAt: timestamp("dependencies_match_claimed_at", { withTimezone: true }),
    /**
     * The code index (0072, M-2a). requested = a build was asked for (an M
     * repository connected or re-detected, or an admin's Rebuild); checked =
     * when the dispatcher last compared the default branch with the latest
     * build, at most daily. The builds and their rows are in code_index_builds.
     */
    codeIndexRequestedAt: timestamp("code_index_requested_at", { withTimezone: true }),
    codeIndexCheckedAt: timestamp("code_index_checked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("repositories_user_id_idx").on(t.userId),
    // 0019's key, declared here (0066) so push stops dropping it.
    foreignKey({ name: "repositories_project_id_fkey", columns: [t.projectId], foreignColumns: [projectsTable.id] })
      .onDelete("set null"),
    index("repositories_project_id_idx").on(t.projectId), // 0066
    index("repositories_graph_built_at_idx").on(t.graphBuiltAt).where(sql`${t.graphBuiltAt} IS NOT NULL`), // 0010
  ],
);

export const insertRepositorySchema = createInsertSchema(repositoriesTable).omit({
  id: true,
  createdAt: true,
});
export type InsertRepository = z.infer<typeof insertRepositorySchema>;
export type Repository = typeof repositoriesTable.$inferSelect;
