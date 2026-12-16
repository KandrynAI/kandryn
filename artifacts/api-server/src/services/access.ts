/**
 * The shared access check, database half (TA-1). The rules live in the pure
 * `accessCore.ts`; this file only loads what they read.
 *
 * Every project READ goes through one of these loaders. Each answers null when
 * the caller may not read the thing, and the route answers 404 with the same
 * words it uses for a row that does not exist. `access.guard.test.ts` fails
 * the build when a route classified as a project read does not call one.
 *
 * Nothing here calls a tracker, a repository host or a model.
 */
import { and, eq, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";
import { db, projectsTable, repositoriesTable, runsTable, tasksTable, teamMembersTable } from "@workspace/db";
import { administersProject, decideProjectAccess, type ProjectAccessDecision } from "./accessCore.js";

export type Project = typeof projectsTable.$inferSelect;
export type ProjectAccess = ProjectAccessDecision & { project: Project };

/** The project and the caller's access to it, or null (answer 404). One query. */
export async function projectAccess(userId: string, projectId: number): Promise<ProjectAccess | null> {
  const [row] = await db
    .select({ project: projectsTable, memberRole: teamMembersTable.role })
    .from(projectsTable)
    .leftJoin(
      teamMembersTable,
      and(eq(teamMembersTable.teamId, projectsTable.teamId), eq(teamMembersTable.userId, userId)),
    )
    .where(eq(projectsTable.id, projectId));
  if (!row) return null;
  const decision = decideProjectAccess(row.project, userId, row.memberRole ?? null);
  return decision ? { ...decision, project: row.project } : null;
}

/**
 * The caller as a POLICY check on one project sees them: their role in THAT
 * project's workspace (`team_members`), never their active workspace
 * (`req.teamRole`, the workspace they joined last). A person in two
 * workspaces is an admin of one and a member of the other, and the second
 * approver rule, the security override and the run-order override must each
 * read the role that applies to the project in front of them.
 */
export async function projectActor(
  userId: string,
  teamId: number | null,
): Promise<{ userId: string; teamId: number | null; teamRole: "admin" | "member" | null }> {
  if (teamId == null) return { userId, teamId: null, teamRole: null };
  const [m] = await db
    .select({ role: teamMembersTable.role })
    .from(teamMembersTable)
    .where(and(eq(teamMembersTable.teamId, teamId), eq(teamMembersTable.userId, userId)));
  const role = m?.role === "admin" || m?.role === "member" ? m.role : null;
  return { userId, teamId, teamRole: role };
}

/** The same, from an access decision already made: no query when the project is shared. */
export async function projectActorFor(
  userId: string,
  access: ProjectAccess,
): Promise<{ userId: string; teamId: number | null; teamRole: "admin" | "member" | null }> {
  if (access.shared && (access.role === "admin" || access.role === "member")) {
    return { userId, teamId: access.project.teamId, teamRole: access.role };
  }
  // Read from the workspace id the row carries, shared or not: for a project
  // that is not shared this only ever makes a gate stricter for its creator,
  // since nobody else can reach it (TA-8 keeps every gate as strict).
  return projectActor(userId, access.project.teamId);
}

/**
 * The same rule as a WHERE clause over `projects`, for lists. Equivalent to
 * `decideProjectAccess(...) != null`: a shared project with the caller in its
 * workspace, or a project that is not shared and is the caller's own.
 */
export function readableProjectCondition(userId: string): SQL {
  return or(
    and(
      eq(projectsTable.visibility, "team"),
      isNotNull(projectsTable.teamId),
      sql`exists (select 1 from ${teamMembersTable} where ${teamMembersTable.teamId} = ${projectsTable.teamId} and ${teamMembersTable.userId} = ${userId})`,
    ),
    and(
      sql`not (${projectsTable.visibility} = 'team' and ${projectsTable.teamId} is not null)`,
      eq(projectsTable.userId, userId),
    ),
  )!;
}

/**
 * Whether the person created any project that is not shared (TA-3). That is
 * the only place a personal credential is still read, so My account offers
 * personal credentials only when this is true.
 */
export async function hasUnsharedProject(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: projectsTable.id })
    .from(projectsTable)
    .where(
      and(
        eq(projectsTable.userId, userId),
        sql`not (${projectsTable.visibility} = 'team' and ${projectsTable.teamId} is not null)`,
      ),
    )
    .limit(1);
  return row != null;
}

/** The ids of every project the caller may read. */
export async function readableProjectIds(userId: string): Promise<number[]> {
  const rows = await db.select({ id: projectsTable.id }).from(projectsTable).where(readableProjectCondition(userId));
  return rows.map((r) => r.id);
}

/**
 * What a LIST shows (TA-8), applied on top of the read rule (never instead of
 * it): of the projects the caller may read, the shared
 * projects of their ACTIVE workspace and their own personal projects. A
 * person in two workspaces sees one at a time and switches between them; the
 * other workspace's projects are not listed, counted or reported, though each
 * still opens by its address under the read rule. The same view as
 * `inDefaultReportView` (reports, TA-6).
 */
export function activeViewCondition(userId: string, activeTeamId: number | null): SQL {
  return or(
      and(
        eq(projectsTable.visibility, "team"),
        isNotNull(projectsTable.teamId),
        activeTeamId == null ? sql`false` : eq(projectsTable.teamId, activeTeamId),
      ),
      and(
        sql`not (${projectsTable.visibility} = 'team' and ${projectsTable.teamId} is not null)`,
        eq(projectsTable.userId, userId),
      ),
  ) as SQL;
}

/** The readable projects in the active view: `readableProjectCondition` AND `activeViewCondition`. */
export async function activeViewProjectIds(userId: string, activeTeamId: number | null): Promise<number[]> {
  const rows = await db
    .select({ id: projectsTable.id })
    .from(projectsTable)
    .where(and(readableProjectCondition(userId), activeViewCondition(userId, activeTeamId)));
  return rows.map((r) => r.id);
}

/** The shared projects of one workspace: what that workspace's admin reports cover. */
export async function workspaceProjectIds(teamId: number): Promise<number[]> {
  const rows = await db
    .select({ id: projectsTable.id })
    .from(projectsTable)
    .where(and(eq(projectsTable.teamId, teamId), eq(projectsTable.visibility, "team")));
  return rows.map((r) => r.id);
}

/**
 * Whether the caller administers every one of these projects (TA-6): an admin
 * of each shared project's own workspace, the creator of each one that is not
 * shared. A project the caller cannot read makes it false. Used where a report
 * shows a figure only an administrator may see (override counts) on a scope
 * that can span projects.
 */
export async function administersAll(userId: string, projectIds: number[]): Promise<boolean> {
  if (projectIds.length === 0) return true;
  const rows = await db
    .select({ project: projectsTable, memberRole: teamMembersTable.role })
    .from(projectsTable)
    .leftJoin(
      teamMembersTable,
      and(eq(teamMembersTable.teamId, projectsTable.teamId), eq(teamMembersTable.userId, userId)),
    )
    .where(inArray(projectsTable.id, projectIds));
  if (rows.length !== new Set(projectIds).size) return false;
  return rows.every((r) => {
    const decision = decideProjectAccess(r.project, userId, r.memberRole ?? null);
    return decision != null && administersProject(decision);
  });
}

export type Run = typeof runsTable.$inferSelect;

/**
 * A run and the caller's access to its project. A run always has a project
 * (`runs.project_id` is NOT NULL); the project's rule is the only one.
 */
export async function runAccess(userId: string, runId: number): Promise<{ run: Run; access: ProjectAccess } | null> {
  const [run] = await db.select().from(runsTable).where(eq(runsTable.id, runId));
  if (!run) return null;
  const access = await projectAccess(userId, run.projectId);
  return access ? { run, access } : null;
}

export type Repository = typeof repositoriesTable.$inferSelect;

/**
 * A repository and the caller's access to it. A repository bound to a project
 * is read through that project. One with no project (a legacy row from before
 * 0020) has no workspace to share it with, so only the person who connected it.
 */
export async function repositoryAccess(
  userId: string,
  repositoryId: number,
): Promise<{ repo: Repository; access: ProjectAccess | null } | null> {
  const [repo] = await db.select().from(repositoriesTable).where(eq(repositoriesTable.id, repositoryId));
  if (!repo) return null;
  if (repo.projectId == null) return repo.userId === userId ? { repo, access: null } : null;
  const access = await projectAccess(userId, repo.projectId);
  return access ? { repo, access } : null;
}

/** A work item's project, for a read that starts from a work item id. */
export async function workItemAccess(userId: string, workItemId: number): Promise<ProjectAccess | null> {
  const [item] = await db
    .select({ projectId: tasksTable.projectId, userId: tasksTable.userId })
    .from(tasksTable)
    .where(eq(tasksTable.id, workItemId));
  if (!item || item.projectId == null) return null;
  return projectAccess(userId, item.projectId);
}
