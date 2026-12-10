import { pgTable, serial, text, timestamp, jsonb, boolean, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * Which model each purpose uses, and the record of every time that changed
 * (0055).
 *
 * PLATFORM tables, not tenant tables. They hold no user, team or project id,
 * describe the deployment rather than any customer, and are read and written
 * only by `services/modelSettings.ts` (reads, and the failing flag),
 * `services/modelUpdate.ts` (the only writer of `model_id`) and the
 * CRON_SECRET-guarded internal routes. No route behind requireAuth touches
 * them, so no tenant can read or change them, and there is no user id to
 * scope by.
 *
 * `purpose` and `provider` are text keys rather than serial ids: each table has
 * one row per fixed name from code, nothing references them by foreign key,
 * and a serial id would only add a lookup.
 */

/** One row per purpose: where getModel reads its id from. */
export const modelSettingsTable = pgTable(
  "model_settings",
  {
    purpose: text("purpose").primaryKey(),
    provider: text("provider").notNull(),
    modelId: text("model_id").notNull(),
    /** Ordered. Failover takes the first listed one that passes its smoke test. */
    fallbackIds: jsonb("fallback_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** The tier an automatic update stays inside. */
    family: text("family").notNull(),
    autoUpdate: boolean("auto_update").notNull().default(true),
    status: text("status").notNull().default("unchecked"),
    /** NULL means a check is due now: a new row, or a call that found the model missing. */
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text("updated_by").notNull().default("seed"),
  },
  (t) => [
    check("model_settings_provider_valid", sql`${t.provider} IN ('anthropic', 'openai')`),
    check("model_settings_status_valid", sql`${t.status} IN ('ok', 'missing', 'failing', 'unchecked')`),
    check("model_settings_updated_by_valid", sql`${t.updatedBy} IN ('system', 'admin', 'seed')`),
  ],
);

/** Append only: one row per change of a purpose's model. */
export const modelChangeLogTable = pgTable(
  "model_change_log",
  {
    id: serial("id").primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    purpose: text("purpose").notNull(),
    fromModel: text("from_model"),
    toModel: text("to_model").notNull(),
    reason: text("reason").notNull(),
    actor: text("actor").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
  },
  (t) => [index("model_change_log_at_idx").on(t.at)],
);

/**
 * One row per provider: what its model list held at the last check, and the
 * claim that stops two dispatcher ticks checking at once. The list is what
 * lets a project pin be checked at read time without a network call.
 */
export const modelProviderStateTable = pgTable("model_provider_state", {
  provider: text("provider").primaryKey(),
  listedIds: jsonb("listed_ids").$type<string[]>(),
  listedAt: timestamp("listed_at", { withTimezone: true }),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
});
