import {
  pgTable,
  serial,
  text,
  boolean,
  integer,
  timestamp,
  date,
  numeric,
  jsonb,
  index,
  unique,
  check,
  foreignKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * Kandryn's own copy of public vulnerability data (0059, SD-1a).
 *
 * PLATFORM tables, like 0055's model settings: no user, team or project id.
 * They describe public advisories, the known-exploited list, exploit scores
 * and product lifecycles, never a customer. They are written only by
 * `services/securityData/` (the dispatcher's step 11 and the seed script) and
 * read by the CRON_SECRET-guarded operator route; nothing behind requireAuth
 * touches them yet. That is why they are the second exception to "every query
 * filters by userId".
 *
 * Every text column that came from a feed is UNTRUSTED: plain text, never
 * rendered as HTML, and not placed in any prompt.
 *
 * Constraint names match what Postgres generated for the hand-applied SQL, so
 * a schema diff does not propose to drop and recreate them.
 */

export const securityAdvisoriesTable = pgTable(
  "security_advisories",
  {
    id: serial("id").primaryKey(),
    /** e.g. GHSA-…, PYSEC-…, GO-…, MAL-… */
    advisoryId: text("advisory_id").notNull(),
    source: text("source").notNull(),
    isMalicious: boolean("is_malicious").notNull().default(false),
    /** CVE ids here are what joins the exploited list and the exploit scores. */
    aliases: text("aliases").array().notNull().default(sql`'{}'::text[]`),
    /** At most 200 characters, control characters removed. Untrusted. */
    summary: text("summary"),
    severity: text("severity"),
    cvssVector: text("cvss_vector"),
    cweIds: text("cwe_ids").array().notNull().default(sql`'{}'::text[]`),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    modifiedAt: timestamp("modified_at", { withTimezone: true }).notNull(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("security_advisories_advisory_id_key").on(t.advisoryId),
    index("security_advisories_aliases_gin").using("gin", t.aliases),
  ],
);

export const securityAdvisoryPackagesTable = pgTable(
  "security_advisory_packages",
  {
    id: serial("id").primaryKey(),
    advisoryId: integer("advisory_id").notNull(),
    ecosystem: text("ecosystem").notNull(),
    name: text("name").notNull(),
    /** OSV range events as the source gave them (type + events only). */
    ranges: jsonb("ranges").$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    /** OSV's enumerated affected versions, when present. */
    versions: text("versions").array().notNull().default(sql`'{}'::text[]`),
    seq: integer("seq").notNull().default(0),
  },
  (t) => [
    // Named as Postgres named it in 0059, so drizzle-kit push sees no change.
    foreignKey({
      name: "security_advisory_packages_advisory_id_fkey",
      columns: [t.advisoryId],
      foreignColumns: [securityAdvisoriesTable.id],
    }).onDelete("cascade"),
    unique("security_advisory_packages_advisory_id_ecosystem_name_seq_key").on(t.advisoryId, t.ecosystem, t.name, t.seq),
    index("security_advisory_packages_lookup").on(t.ecosystem, t.name),
    // 0069 (SD-1c): name lookups by NuGet's and PyPI's own name rules.
    index("security_advisory_packages_nuget_name").on(sql`lower(${t.name})`).where(sql`${t.ecosystem} = 'NuGet'`),
    index("security_advisory_packages_pypi_name")
      .on(sql`lower(regexp_replace(${t.name}, '[-_.]+', '-', 'g'))`)
      .where(sql`${t.ecosystem} = 'PyPI'`),
    check("security_advisory_packages_ecosystem_check", sql`${t.ecosystem} IN ('npm','NuGet','Maven','PyPI','Go')`),
  ],
);

export const securityKevTable = pgTable(
  "security_kev",
  {
    id: serial("id").primaryKey(),
    cveId: text("cve_id").notNull(),
    dateAdded: date("date_added").notNull(),
    dueDate: date("due_date"),
    ransomwareUse: text("ransomware_use"),
    cweIds: text("cwe_ids").array().notNull().default(sql`'{}'::text[]`),
    catalogVersion: text("catalog_version").notNull(),
  },
  (t) => [unique("security_kev_cve_id_key").on(t.cveId)],
);

export const securityEpssTable = pgTable(
  "security_epss",
  {
    id: serial("id").primaryKey(),
    cveId: text("cve_id").notNull(),
    score: numeric("score", { precision: 6, scale: 5 }).notNull(),
    percentile: numeric("percentile", { precision: 6, scale: 5 }).notNull(),
    asOf: date("as_of").notNull(),
  },
  (t) => [unique("security_epss_cve_id_key").on(t.cveId)],
);

export const securityLifecycleTable = pgTable(
  "security_lifecycle",
  {
    id: serial("id").primaryKey(),
    /** endoflife.date product slug. */
    product: text("product").notNull(),
    cycle: text("cycle").notNull(),
    releaseDate: date("release_date"),
    supportUntil: date("support_until"),
    eolDate: date("eol_date"),
    /** When the source gives true/false rather than a date. */
    eolFlag: boolean("eol_flag"),
    latest: text("latest"),
    lts: boolean("lts"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("security_lifecycle_product_cycle_key").on(t.product, t.cycle)],
);

/**
 * One row per source ('osv:npm', 'osv:NuGet', …, 'kev', 'epss', 'eol').
 * `last_success_at` is what "data as of" reads, and nothing else may claim a
 * fresher date. `last_error_code` holds a failureCopy code, never raw text.
 */
export const securityDataStateTable = pgTable("security_data_state", {
  source: text("source").primaryKey(),
  /** OSV: the last change-list entry consumed, as `<timestamp>|<id>`. */
  cursor: text("cursor"),
  recordCount: integer("record_count").notNull().default(0),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
  lastErrorCode: text("last_error_code"),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  /** 0063: failed attempts since the last success; reset to 0 on success. */
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  /** 0063: when a platform alert last named this source; cleared on success. */
  alertedAt: timestamp("alerted_at", { withTimezone: true }),
});

/** Append only: what changed after a source's first load. */
export const securityDataChangeLogTable = pgTable(
  "security_data_change_log",
  {
    id: serial("id").primaryKey(),
    source: text("source").notNull(),
    change: text("change").notNull(),
    recordId: text("record_id").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("security_data_change_log_at").on(t.at),
    check("security_data_change_log_change_check", sql`${t.change} IN ('added','modified','withdrawn')`),
  ],
);
