import {
  pgTable,
  serial,
  text,
  boolean,
  integer,
  timestamp,
  jsonb,
  index,
  unique,
  check,
  foreignKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { repositoriesTable } from "./repositories";
import { securityAdvisoriesTable } from "./securityData";

/**
 * A repository's dependency inventory (0060, SD-1b).
 *
 * TENANT tables: every row carries the repository owner's user_id and every
 * query filters on it, like the other tenant tables. Names, versions and
 * manifest paths were read from a customer repository and are UNTRUSTED: plain
 * text, never rendered as HTML, never sent anywhere.
 *
 * Constraint names match what Postgres generated for the hand-applied SQL, so
 * a schema diff does not propose to drop and recreate them.
 */

/** One manifest's outcome in a snapshot. Codes only, never provider text. */
export type DependencyManifestResult = {
  path: string;
  /** The format, e.g. "package-lock", "pnpm-lock", "go.mod". */
  kind: string;
  ecosystem: string | null;
  /** read: complete; partial: some entries unresolved or over the cap; unsupported; failed. */
  parsed: "read" | "partial" | "unsupported" | "failed";
  entries: number;
  /** A code when not fully read: not_found, too_large, read_failed, parse_failed, manifest_unsupported, unresolved, over_cap. */
  reason: string | null;
  /** Entries dropped over the per-manifest cap. */
  overCap?: number;
  /** Entries whose version could not be resolved (pom.xml parent or BOM). */
  unresolved?: number;
  /** The lockfile whose versions were used instead of this manifest's. */
  coveredBy?: string;
};

export const dependencySnapshotsTable = pgTable(
  "dependency_snapshots",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    repositoryId: integer("repository_id").notNull(),
    /** The commit read. */
    sourceRef: text("source_ref"),
    status: text("status").$type<"reading" | "ready" | "partial" | "failed">().notNull(),
    manifests: jsonb("manifests").$type<DependencyManifestResult[]>().notNull().default(sql`'[]'::jsonb`),
    errorCode: text("error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** SD-1c (0069): when the latest match finished, the change-log id it applied through, and a failure code. */
    matchedAt: timestamp("matched_at", { withTimezone: true }),
    matchCursor: integer("match_cursor"),
    matchErrorCode: text("match_error_code"),
  },
  (t) => [
    foreignKey({
      name: "dependency_snapshots_repository_id_fkey",
      columns: [t.repositoryId],
      foreignColumns: [repositoriesTable.id],
    }).onDelete("cascade"),
    check("dependency_snapshots_status_check", sql`${t.status} IN ('reading','ready','partial','failed')`),
    index("dependency_snapshots_repo").on(t.repositoryId, t.createdAt.desc().nullsFirst()),
  ],
);

export const repositoryDependenciesTable = pgTable(
  "repository_dependencies",
  {
    id: serial("id").primaryKey(),
    snapshotId: integer("snapshot_id").notNull(),
    userId: text("user_id").notNull(),
    repositoryId: integer("repository_id").notNull(),
    ecosystem: text("ecosystem").$type<"npm" | "NuGet" | "Maven" | "PyPI" | "Go">().notNull(),
    name: text("name").notNull(),
    version: text("version").notNull(),
    /** false = a range from a manifest, never a guessed version. */
    versionExact: boolean("version_exact").notNull(),
    manifestPath: text("manifest_path").notNull(),
    line: integer("line"),
    direct: boolean("direct"),
  },
  (t) => [
    foreignKey({
      name: "repository_dependencies_snapshot_id_fkey",
      columns: [t.snapshotId],
      foreignColumns: [dependencySnapshotsTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "repository_dependencies_repository_id_fkey",
      columns: [t.repositoryId],
      foreignColumns: [repositoriesTable.id],
    }).onDelete("cascade"),
    check("repository_dependencies_ecosystem_check", sql`${t.ecosystem} IN ('npm','NuGet','Maven','PyPI','Go')`),
    unique("repository_dependencies_snapshot_id_ecosystem_name_version__key").on(
      t.snapshotId,
      t.ecosystem,
      t.name,
      t.version,
      t.manifestPath,
    ),
    index("repository_dependencies_pkg").on(t.ecosystem, t.name),
  ],
);

/** Written by SD-1c. Declared here so the schema matches 0060. */
export const dependencyAlertsTable = pgTable(
  "dependency_alerts",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    repositoryId: integer("repository_id").notNull(),
    advisoryId: integer("advisory_id").notNull(),
    ecosystem: text("ecosystem").notNull(),
    name: text("name").notNull(),
    version: text("version").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: "dependency_alerts_repository_id_fkey",
      columns: [t.repositoryId],
      foreignColumns: [repositoriesTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "dependency_alerts_advisory_id_fkey",
      columns: [t.advisoryId],
      foreignColumns: [securityAdvisoriesTable.id],
    }).onDelete("cascade"),
    unique("dependency_alerts_repository_id_advisory_id_ecosystem_name__key").on(
      t.repositoryId,
      t.advisoryId,
      t.ecosystem,
      t.name,
      t.version,
    ),
  ],
);

/**
 * What matching an inventory against the vulnerability data found (0069,
 * SD-1c). One row per inventory row and advisory, only where they meet.
 * Severity, the exploited flag, the likelihood score and the malicious flag
 * are read from the security data at display time, never copied here.
 */
export const dependencyFindingsTable = pgTable(
  "dependency_findings",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    repositoryId: integer("repository_id").notNull(),
    snapshotId: integer("snapshot_id").notNull(),
    dependencyId: integer("dependency_id").notNull(),
    advisoryId: integer("advisory_id").notNull(),
    state: text("state").$type<"affected" | "possibly_affected" | "not_comparable">().notNull(),
    fixedVersion: text("fixed_version"),
    matchedAt: timestamp("matched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "dependency_findings_repository_id_fkey",
      columns: [t.repositoryId],
      foreignColumns: [repositoriesTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "dependency_findings_snapshot_id_fkey",
      columns: [t.snapshotId],
      foreignColumns: [dependencySnapshotsTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "dependency_findings_dependency_id_fkey",
      columns: [t.dependencyId],
      foreignColumns: [repositoryDependenciesTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "dependency_findings_advisory_id_fkey",
      columns: [t.advisoryId],
      foreignColumns: [securityAdvisoriesTable.id],
    }).onDelete("cascade"),
    check("dependency_findings_state_check", sql`${t.state} IN ('affected','possibly_affected','not_comparable')`),
    unique("dependency_findings_dependency_id_advisory_id_key").on(t.dependencyId, t.advisoryId),
    index("dependency_findings_snapshot").on(t.snapshotId, t.state),
    index("dependency_findings_advisory").on(t.advisoryId),
  ],
);
