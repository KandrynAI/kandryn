import { pgTable, serial, integer, text, timestamp, uniqueIndex, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { runsTable } from "./runs";

/**
 * Who is doing what on a run right now (migration 0067, TA-5).
 *
 * At most one row per (run, action). A row is a CLAIM: the person in
 * `user_id` holds that action on that run from `claimed_at` until they finish
 * (the row is deleted) or the claim goes stale (another request may take it
 * over). Stale limits live in the API server's `runClaims.ts`.
 *
 * For commit, regenerate and tests this row is the lock. Review, security and
 * runbook keep their own claims on `runs` (0056, SEC-1), which stay the lock;
 * their row here only says who, so other viewers can be told.
 *
 * Holds a user id and a time, nothing else. The display name is looked up
 * when the row is read and never stored.
 */
export const runActionClaimsTable = pgTable(
  "run_action_claims",
  {
    id: serial("id").primaryKey(),
    runId: integer("run_id")
      .notNull()
      .references(() => runsTable.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    userId: text("user_id").notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("run_action_claims_run_action_uq").on(t.runId, t.action),
    check(
      "run_action_claims_action_ck",
      sql`${t.action} IN ('commit', 'regenerate', 'review', 'security', 'tests', 'runbook')`,
    ),
  ],
);
