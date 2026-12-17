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
  uniqueIndex,
  check,
  foreignKey,
  customType,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { repositoriesTable } from "./repositories";

/**
 * The code index (0072, M-2a): one row per code unit (for M, a routine) of a
 * repository, read from one commit. The shape is not specific to M: a unit has
 * entry points, outgoing calls and data references, each named by the stable
 * keys the reader produces (`m:entry:LABEL^ROUTINE`, `m:global:NAME`, ...).
 *
 * TENANT tables: every row carries the repository owner's user_id and every
 * query filters on it; who may read them is the repository's project (TA-1),
 * decided in the route. NO SOURCE CODE is stored: a unit keeps names, line
 * numbers, counts, its one-line description (200 characters at most, a CHECK
 * holds it) and, since 0073 (M-2c), COMMENT TEXT ONLY: its header comment
 * block and the comment on each label's line, together at most 1,500
 * characters in their stored form (a CHECK holds that too). Never a line of
 * code.
 */

/** Postgres `tsvector`, declared so drizzle-kit push sees the column. */
const tsvector = customType<{ data: string; driverData: string }>({
  dataType: () => "tsvector",
});

export type CodeIndexBuildStatus = "queued" | "building" | "built" | "partial" | "failed";
export type CodeIndexTrigger = "connect" | "admin" | "branch_moved";
export type PackageSource = "packages_csv" | "folder" | "prefix";

/** [label, line, params or null] */
export type StoredEntryPoint = [string, number, string[] | null];
/** [toKey, fromLabel, kind (d do, g goto, j job, x extrinsic), line] */
export type StoredCall = [string, string, "d" | "g" | "j" | "x", number];
/** [name, access letters seen (s set, k kill, r read, l lock, u unclear), occurrences] */
export type StoredDataRef = [string, string, number];
/** [label, the comment on that label's line] (M-2c) */
export type StoredLabelComment = [string, string];

export const codeIndexBuildsTable = pgTable(
  "code_index_builds",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    repositoryId: integer("repository_id").notNull(),
    language: text("language").notNull(),
    status: text("status").$type<CodeIndexBuildStatus>().notNull(),
    trigger: text("trigger").$type<CodeIndexTrigger>().notNull(),
    /** The commit every file of this build is read at. */
    sourceRef: text("source_ref"),
    /** The unit files to read, frozen when the build starts: paths only. */
    paths: jsonb("paths").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** The package list file used (Packages.csv), or null. */
    packageFile: text("package_file"),
    /** How far through `paths` the build has read; a build resumes here. */
    cursor: integer("cursor").notNull().default(0),
    unitsIndexed: integer("units_indexed").notNull().default(0),
    /** Files that could not be read. */
    unitsFailed: integer("units_failed").notNull().default(0),
    /** Files read that the reader did not accept as a unit. */
    notUnits: integer("not_units").notNull().default(0),
    /** Requests made to the repository host by this build. */
    requests: integer("requests").notNull().default(0),
    /** A failureCopy code, never provider text. */
    errorCode: text("error_code"),
    /** 12 hex characters, also on the log line. */
    errorRef: text("error_ref"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "code_index_builds_repository_id_fkey",
      columns: [t.repositoryId],
      foreignColumns: [repositoriesTable.id],
    }).onDelete("cascade"),
    check("code_index_builds_status_check", sql`${t.status} IN ('queued','building','built','partial','failed')`),
    check("code_index_builds_trigger_check", sql`${t.trigger} IN ('connect','admin','branch_moved')`),
    index("code_index_builds_repo").on(t.repositoryId, t.createdAt.desc().nullsFirst()),
    uniqueIndex("code_index_builds_one_active")
      .on(t.repositoryId)
      .where(sql`${t.status} IN ('queued','building')`),
  ],
);

export const codeUnitsTable = pgTable(
  "code_units",
  {
    id: serial("id").primaryKey(),
    buildId: integer("build_id").notNull(),
    repositoryId: integer("repository_id").notNull(),
    userId: text("user_id").notNull(),
    language: text("language").notNull(),
    /** The unit's stable key, e.g. m:routine:ORWU. */
    key: text("key").notNull(),
    path: text("path").notNull(),
    name: text("name").notNull(),
    package: text("package"),
    packageSource: text("package_source").$type<PackageSource>(),
    /** The one-line description from the unit's first line; nothing else from the file. */
    description: text("description"),
    /** Header comment lines, newline-joined (0073). Comments only. */
    headerComment: text("header_comment"),
    /** The comment on each label's line, `[label, text]` (0073). Comments only. */
    labelComments: jsonb("label_comments").$type<StoredLabelComment[]>().notNull().default(sql`'[]'::jsonb`),
    entryPoints: jsonb("entry_points").$type<StoredEntryPoint[]>().notNull().default(sql`'[]'::jsonb`),
    calls: jsonb("calls").$type<StoredCall[]>().notNull().default(sql`'[]'::jsonb`),
    /** Every distinct target of `calls`, plus each called unit's key: the "who calls this" lookup. */
    calleeKeys: text("callee_keys").array().notNull().default(sql`'{}'::text[]`),
    dataRefs: jsonb("data_refs").$type<StoredDataRef[]>().notNull().default(sql`'[]'::jsonb`),
    fileNumbers: text("file_numbers").array().notNull().default(sql`'{}'::text[]`),
    doNotModify: boolean("do_not_modify").notNull().default(false),
    compiled: boolean("compiled").notNull().default(false),
    testUnit: boolean("test_unit").notNull().default(false),
    /** Lines that cannot be resolved by reading (indirection, XECUTE). */
    unresolvedLines: integer("unresolved_lines").notNull().default(0),
    lineCount: integer("line_count").notNull().default(0),
    /** Name, description, entry point labels and kept comments, for text search. Set on insert. */
    search: tsvector("search").notNull(),
  },
  (t) => [
    foreignKey({
      name: "code_units_build_id_fkey",
      columns: [t.buildId],
      foreignColumns: [codeIndexBuildsTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "code_units_repository_id_fkey",
      columns: [t.repositoryId],
      foreignColumns: [repositoriesTable.id],
    }).onDelete("cascade"),
    unique("code_units_build_path_key").on(t.buildId, t.path),
    check("code_units_description_length", sql`char_length(${t.description}) <= 200`),
    check(
      "code_units_comment_length",
      sql`char_length(coalesce(${t.headerComment}, '')) + char_length(${t.labelComments}::text) <= 1500`,
    ),
    check("code_units_package_source_check", sql`${t.packageSource} IN ('packages_csv','folder','prefix')`),
    index("code_units_build_name").on(t.buildId, t.name),
    index("code_units_callee_keys").using("gin", t.calleeKeys),
    index("code_units_search").using("gin", t.search),
    index("code_units_repository").on(t.repositoryId),
  ],
);

export const codePackagesTable = pgTable(
  "code_packages",
  {
    id: serial("id").primaryKey(),
    buildId: integer("build_id").notNull(),
    repositoryId: integer("repository_id").notNull(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    folder: text("folder"),
    prefixes: text("prefixes").array().notNull().default(sql`'{}'::text[]`),
    /** Prefixes the package says belong to another package (`!` in Packages.csv). */
    excludedPrefixes: text("excluded_prefixes").array().notNull().default(sql`'{}'::text[]`),
    fileNumbers: text("file_numbers").array().notNull().default(sql`'{}'::text[]`),
  },
  (t) => [
    foreignKey({
      name: "code_packages_build_id_fkey",
      columns: [t.buildId],
      foreignColumns: [codeIndexBuildsTable.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "code_packages_repository_id_fkey",
      columns: [t.repositoryId],
      foreignColumns: [repositoriesTable.id],
    }).onDelete("cascade"),
    unique("code_packages_build_name_key").on(t.buildId, t.name),
  ],
);
