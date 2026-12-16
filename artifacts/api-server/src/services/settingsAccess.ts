/**
 * Who may change a project's or a workspace's settings (TA-3).
 *
 * Settings are set by admins and apply to every member. "Admin" is decided
 * from the thing being changed, never from the caller's active workspace
 * alone: on a shared project it is the caller's role in THAT project's
 * workspace; on a project that is not shared it is the person who created it,
 * who is the only party responsible for it.
 *
 * A caller who cannot read the project gets the same 404 a missing row gets
 * (TA-1). A caller who can read it but may not change it gets 403 with the
 * `admin_only` copy, so a member is told who can make the change.
 */
import type { Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, teamMembersTable } from "@workspace/db";
import { administersProject } from "./accessCore.js";
import { projectAccess, repositoryAccess, type ProjectAccess, type Repository } from "./access.js";
import { describeFailure } from "./failureCopy.js";

export function sendAdminOnly(res: Response): void {
  const failure = describeFailure("admin_only");
  res.status(403).json({ error: failure.sentence, failure });
}

/** The project when the caller administers it; otherwise answers 404 or 403 and returns null. */
export async function requireProjectAdmin(
  userId: string,
  res: Response,
  projectId: number,
  notFound = "Project not found",
): Promise<ProjectAccess | null> {
  const access = await projectAccess(userId, projectId);
  if (!access) {
    res.status(404).json({ error: notFound });
    return null;
  }
  if (!administersProject(access)) {
    sendAdminOnly(res);
    return null;
  }
  return access;
}

/**
 * The repository when the caller administers its project. A legacy repository
 * with no project (before 0020) has no workspace, so only its connector.
 */
export async function requireRepositoryAdmin(
  userId: string,
  res: Response,
  repositoryId: number,
  notFound = "Repository not found",
): Promise<{ repo: Repository; access: ProjectAccess | null } | null> {
  const found = await repositoryAccess(userId, repositoryId);
  if (!found) {
    res.status(404).json({ error: notFound });
    return null;
  }
  if (found.access && !administersProject(found.access)) {
    sendAdminOnly(res);
    return null;
  }
  return found;
}

/**
 * The caller is an admin of this workspace, read from `team_members` for that
 * workspace. Used where the thing being changed is the workspace itself, or a
 * project about to be created in it. A caller with no workspace yet (null) is
 * about to become the admin of a new one, so that passes.
 */
export async function isWorkspaceAdmin(userId: string, teamId: number | null): Promise<boolean> {
  if (teamId == null) return true;
  return (await workspaceRole(userId, teamId)) === "admin";
}

async function workspaceRole(userId: string, teamId: number): Promise<string | null> {
  const [row] = await db
    .select({ role: teamMembersTable.role })
    .from(teamMembersTable)
    .where(and(eq(teamMembersTable.teamId, teamId), eq(teamMembersTable.userId, userId)));
  return row?.role ?? null;
}

/**
 * A member who is not an admin is told so (403); someone who is not in the
 * workspace at all is told it does not exist (404, TA-8), as for a project.
 */
export async function requireWorkspaceAdmin(userId: string, res: Response, teamId: number | null): Promise<boolean> {
  if (teamId == null) return true;
  const role = await workspaceRole(userId, teamId);
  if (role === "admin") return true;
  if (role == null) {
    res.status(404).json({ error: "Workspace not found." });
    return false;
  }
  sendAdminOnly(res);
  return false;
}
