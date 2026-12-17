import { pgTable, serial, text, integer, numeric, boolean, timestamp, index, uniqueIndex, check, jsonb, type AnyPgColumn } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { repositoriesTable } from "./repositories";

/**
 * A Kandryn project binds exactly one PLM project (Jira or Azure DevOps)
 * to exactly one repository (strict 1:1:1 in v1).
 *
 * NOTE: the spec models ids as uuid, but the existing tables (repositories,
 * tasks) use serial integer PKs. A uuid FK cannot reference a serial PK, so all
 * new tables use serial integer PKs to stay consistent and keep migration risk
 * low (per the spec's own goal).
 */
export const projectsTable = pgTable(
  "projects",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    plmProvider: text("plm_provider").$type<"jira" | "azure-devops">().notNull(),
    // Nullable ONLY for legacy/migrated projects; the API enforces non-null on create.
    plmProjectKey: text("plm_project_key"),
    plmProjectName: text("plm_project_name"),
    // @deprecated (0020) — repositories.project_id is the single source of truth
    // for the project↔repo binding. This column is no longer written and will be
    // dropped once all read paths are migrated; kept nullable for safety. Resolve
    // a project's repository via `repositories WHERE project_id = :projectId`.
    repositoryId: integer("repository_id").references((): AnyPgColumn => repositoriesTable.id, {
      onDelete: "restrict",
    }),
    defaultTarget: text("default_target").$type<"story" | "task">().notNull().default("task"),
    // Multi-tenancy (0017). teamId is a plain int with NO foreign key in a
    // database built by push plus docs/db: 0017 adds it with ADD COLUMN IF NOT
    // EXISTS, which does nothing once push has made the column. 0066 leaves it
    // that way (no orphan count was taken for it).
    teamId: integer("team_id"),
    visibility: text("visibility").$type<"personal" | "team">().notNull().default("personal"),
    // Confidence gate threshold (Phase 4, 0029). A plan whose confidence_score is
    // below this parks in awaiting_review before generation. 0.6 is an
    // UNCALIBRATED placeholder — the eval harness should tune it.
    confidenceThreshold: numeric("confidence_threshold").notNull().default("0.6"),
    // Per-provider pinned generation model (0030, governance item 2). Null =
    // unpinned = use the current default for that provider.
    pinnedClaudeModel: text("pinned_claude_model"),
    pinnedOpenaiModel: text("pinned_openai_model"),
    // Segregation of duties (0032, governance item 6). When true, the user who
    // triggered a run may not approve its own parked plan — a different admin must.
    requireSecondApprover: boolean("require_second_approver").notNull().default(false),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    // What the project wizard asked for at creation (0048), remembered as a
    // DEFAULT rather than an instruction: the wizard asks before a repository
    // exists, which is the common path, so the connect form arrives with this
    // already selected. The instruction lives on repositories.setup_choice.
    // Union inlined, like repositories.setup_choice; shared/types/repoSetup.ts
    // is the source of truth.
    setupChoice: text("setup_choice").$type<"none" | "index" | "index_scan" | "index_scan_review" | null>().default(null),
    // The Jira custom field a project's acceptance criteria are read from
    // (0057). Optional: unset, sync reads a section of the description. The
    // name is kept beside the id so settings can show the choice while Jira is
    // unreachable. The CHECK keeps the id safe to put in a Jira request.
    jiraAcFieldId: text("jira_ac_field_id"),
    jiraAcFieldName: text("jira_ac_field_name"),
    // The VistA packages and routine name prefixes the team owns (0073,
    // M-2c). Null = not set. Only read where the project's workspace has the
    // M language pack; shape held by services/ownedPackages.ts and a CHECK.
    vistaOwned: jsonb("vista_owned").$type<{ packages: string[]; prefixes: string[] } | null>(),
    // How M changes in this project are released (0074, M-3a): package
    // version, the patch id the work ships under, the site and programmer text
    // for a new routine's first line, and how test routines are named. Null =
    // not set. Shape held by services/mGen/releaseSettings.ts and a CHECK;
    // written only by a workspace admin through PUT /projects/:id/vista-settings.
    vistaRelease: jsonb("vista_release").$type<{
      packageVersion: string | null;
      patchId: string | null;
      siteProgrammer: string | null;
      testNaming: "namespaced" | "zz";
    } | null>(),
    // Set while an admin deletes the project (0068), cleared if the delete
    // fails. No run starts on a project being deleted.
    deletingAt: timestamp("deleting_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("projects_user_id_idx").on(t.userId),
    // 0017, SQL-only until 0066 declared it here so push stops dropping it.
    index("projects_team_idx").on(t.teamId).where(sql`${t.teamId} IS NOT NULL`),
    // A project visible to a workspace must name the workspace (0066).
    check("projects_team_visibility_ck", sql`${t.visibility} <> 'team' OR ${t.teamId} IS NOT NULL`),
    // One binding per PLM project per user (nulls are distinct in Postgres, so
    // legacy rows with a null key do not collide).
    uniqueIndex("projects_user_plm_key_idx").on(t.userId, t.plmProvider, t.plmProjectKey),
    check("projects_vista_owned_chk", sql`${t.vistaOwned} IS NULL OR jsonb_typeof(${t.vistaOwned}) = 'object'`),
    check("projects_vista_release_chk", sql`${t.vistaRelease} IS NULL OR jsonb_typeof(${t.vistaRelease}) = 'object'`),
    check(
      "projects_jira_ac_field_chk",
      sql`${t.jiraAcFieldId} IS NULL OR ${t.jiraAcFieldId} ~ '^customfield_[0-9]{1,10}$'`,
    ),
  ],
);

export const insertProjectSchema = createInsertSchema(projectsTable).omit({
  id: true,
  createdAt: true,
});
export type InsertProject = z.infer<typeof insertProjectSchema>;
export type Project = typeof projectsTable.$inferSelect;
