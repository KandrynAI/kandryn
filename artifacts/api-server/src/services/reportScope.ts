/**
 * Which projects a report covers (TA-6). Reports follow the same access as
 * the work they describe, and read BY PROJECT: never by the viewer's user id
 * (that dropped every run a teammate started) and never by the active
 * workspace alone (that is not a read decision).
 *
 * - A member report starts from the projects the caller can read (the route
 *   passes `readableProjectIds(...)`, the TA-1 check). With no project chosen
 *   it covers the active workspace's shared projects and the caller's own
 *   unshared ones (`inDefaultReportView`). A chosen project must be readable,
 *   or the answer is the 404 a missing project gets.
 * - An admin report is the active workspace's, for an admin of THAT workspace
 *   read from its `team_members` row, and covers its shared projects only. A
 *   chosen project outside them is 404.
 */
import type { Request, Response } from "express";
import { inArray, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { z } from "zod/v4";
import { db, projectsTable } from "@workspace/db";
import { inDefaultReportView } from "./accessCore.js";
import { workspaceProjectIds } from "./access.js";
import { isWorkspaceAdmin, sendAdminOnly } from "./settingsAccess.js";

export const ALLOWED_DAYS = [7, 30, 90];

const ReportQuery = z.object({
  days: z.coerce.number().int().optional(),
  projectId: z.coerce.number().int().positive().optional(),
  // The admin pages send `scope`; the delivery page sends `projectId`.
  scope: z.coerce.number().int().positive().optional(),
});

export interface ReportScope {
  /** Every project the report reads. Empty means nothing, never everything. */
  projectIds: number[];
  /** The one project asked for, when one was. */
  projectId?: number;
  days: number;
}

/** The filter a report query adds on its project column. */
export function projectConds(scope: Pick<ReportScope, "projectIds">, col: AnyPgColumn): SQL[] {
  return [scope.projectIds.length ? inArray(col, scope.projectIds) : sql`false`];
}

function parse(req: Request, res: Response): { days: number; projectId?: number } | null {
  const parsed = ReportQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid query" });
    return null;
  }
  const days = ALLOWED_DAYS.includes(parsed.data.days ?? 30) ? (parsed.data.days ?? 30) : 30;
  return { days, projectId: parsed.data.projectId ?? parsed.data.scope };
}

/** The default view out of a readable set: see `inDefaultReportView`. */
export async function defaultViewProjectIds(
  userId: string,
  activeTeamId: number | null,
  readable: number[],
): Promise<number[]> {
  if (readable.length === 0) return [];
  const rows = await db
    .select({ id: projectsTable.id, userId: projectsTable.userId, teamId: projectsTable.teamId, visibility: projectsTable.visibility })
    .from(projectsTable)
    .where(inArray(projectsTable.id, readable));
  return rows.filter((p) => inDefaultReportView(p, userId, activeTeamId)).map((p) => p.id);
}

/** A member report's scope. `readable` is what the route read through the shared check. Null after a 400 or 404. */
export async function resolveReportScope(req: Request, res: Response, readable: number[]): Promise<ReportScope | null> {
  const q = parse(req, res);
  if (!q) return null;
  if (q.projectId != null) {
    if (!readable.includes(q.projectId)) {
      res.status(404).json({ error: "Project not found" });
      return null;
    }
    return { projectIds: [q.projectId], projectId: q.projectId, days: q.days };
  }
  return { projectIds: await defaultViewProjectIds(req.userId, req.teamId ?? null, readable), days: q.days };
}

/** An admin report's scope. Null after a 403 (not an admin of the active workspace), 400 or 404. */
export async function resolveAdminScope(req: Request, res: Response): Promise<ReportScope | null> {
  if (req.teamId == null || !(await isWorkspaceAdmin(req.userId, req.teamId))) {
    sendAdminOnly(res);
    return null;
  }
  const q = parse(req, res);
  if (!q) return null;
  const ids = await workspaceProjectIds(req.teamId);
  if (q.projectId != null) {
    if (!ids.includes(q.projectId)) {
      res.status(404).json({ error: "Project not found" });
      return null;
    }
    return { projectIds: [q.projectId], projectId: q.projectId, days: q.days };
  }
  return { projectIds: ids, days: q.days };
}
