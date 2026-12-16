/**
 * Who may do a project's daily delivery work (TA-4): sync it, and create,
 * edit, close, break down and push its work items. Every member of a shared
 * project's workspace; the creator of a project that is not shared. The rule
 * is `worksOnProject` (accessCore.ts); this file loads what it reads.
 *
 * Decided from the project being acted on, never from the caller's active
 * workspace. A caller who may not work on the project gets the same 404 a
 * missing row gets, so an id from another workspace reveals nothing.
 *
 * Work items are read and written BY PROJECT here, never by the user who
 * synced them: `tasks.user_id` is the project creator's id on every row
 * (the original owner, never overwritten), and attribution lives in the
 * audit log.
 */
import type { Response } from "express";
import { eq } from "drizzle-orm";
import { db, tasksTable } from "@workspace/db";
import { worksOnProject } from "./accessCore.js";
import { projectAccess, runAccess, type ProjectAccess, type Run } from "./access.js";

export type WorkItem = typeof tasksTable.$inferSelect;

/** The project when the caller works on it; otherwise answers 404 and returns null. */
export async function requireProjectWork(
  userId: string,
  res: Response,
  projectId: number,
  notFound = "Project not found",
): Promise<ProjectAccess | null> {
  const access = await projectAccess(userId, projectId);
  if (!access || !worksOnProject(access)) {
    res.status(404).json({ error: notFound });
    return null;
  }
  return access;
}

/**
 * A work item and its project when the caller works on that project;
 * otherwise answers 404 and returns null. An item with no project (the legacy
 * single-task flow) is not project work and is not served here.
 */
export async function requireWorkItemWork(
  userId: string,
  res: Response,
  workItemId: number,
  notFound = "Work item not found",
): Promise<{ item: WorkItem; access: ProjectAccess } | null> {
  const [item] = await db.select().from(tasksTable).where(eq(tasksTable.id, workItemId));
  const access = item?.projectId != null ? await projectAccess(userId, item.projectId) : null;
  if (!item || !access || !worksOnProject(access)) {
    res.status(404).json({ error: notFound });
    return null;
  }
  return { item, access };
}

/**
 * A run and its project when the caller works on that project (TA-5);
 * otherwise answers 404 and returns null. The delivery work on a run is every
 * member's on a shared project and the creator's on one that is not, whoever
 * started the run. Policies (second approver, security override, run order)
 * are applied on top by the action itself.
 */
export async function requireRunWork(
  userId: string,
  res: Response,
  runId: number,
  notFound = "Run not found",
): Promise<{ run: Run; access: ProjectAccess } | null> {
  const found = await runAccess(userId, runId);
  if (!found || !worksOnProject(found.access)) {
    res.status(404).json({ error: notFound });
    return null;
  }
  return found;
}
