import { Router, type IRouter } from "express";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { db, tasksTable, repositoriesTable } from "@workspace/db";
import { readableProjectIds } from "../services/access.js";
import { defaultViewProjectIds, projectConds } from "../services/reportScope.js";
import {
  GetDashboardStatsResponse,
  GetTasksByStatusResponse,
  GetTasksBySourceResponse,
  GetRecentActivityResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

/**
 * The dashboard counts cover exactly what the Reports page covers with no
 * project chosen (TA-6): the projects the caller can read, narrowed to the
 * active workspace's shared ones and their own unshared ones. Read by project,
 * so a member's count includes every item on a shared project, not only the
 * ones they created. Each route passes `readableProjectIds(...)`, the shared
 * check, in.
 */
async function dashboardProjects(userId: string, teamId: number | null, readable: number[]) {
  return { projectIds: await defaultViewProjectIds(userId, teamId, readable) };
}

router.get("/stats/dashboard", async (req, res): Promise<void> => {
  const scope = await dashboardProjects(req.userId, req.teamId ?? null, await readableProjectIds(req.userId));

  // A repository bound to a project in view, or a legacy one with no project
  // (before 0020), which only the person who connected it can read (TA-1).
  const [repoCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(repositoriesTable)
    .where(
      or(
        ...projectConds(scope, repositoriesTable.projectId),
        and(isNull(repositoriesTable.projectId), eq(repositoriesTable.userId, req.userId)),
      ),
    );

  const [taskStats] = await db
    .select({
      total: sql<number>`count(*)::int`,
      open: sql<number>`count(*) filter (where status = 'open')::int`,
      inProgress: sql<number>`count(*) filter (where status = 'in-progress')::int`,
      completed: sql<number>`count(*) filter (where status = 'done')::int`,
      linkedCommits: sql<number>`count(*) filter (where linked_commit is not null)::int`,
    })
    .from(tasksTable)
    .where(and(...projectConds(scope, tasksTable.projectId)));

  res.json(
    GetDashboardStatsResponse.parse({
      totalRepositories: repoCount?.count ?? 0,
      totalTasks: taskStats?.total ?? 0,
      openTasks: taskStats?.open ?? 0,
      inProgressTasks: taskStats?.inProgress ?? 0,
      completedTasks: taskStats?.completed ?? 0,
      linkedCommits: taskStats?.linkedCommits ?? 0,
    }),
  );
});

router.get("/stats/tasks-by-status", async (req, res): Promise<void> => {
  const scope = await dashboardProjects(req.userId, req.teamId ?? null, await readableProjectIds(req.userId));
  const rows = await db
    .select({
      status: tasksTable.status,
      count: sql<number>`count(*)::int`,
    })
    .from(tasksTable)
    .where(and(...projectConds(scope, tasksTable.projectId)))
    .groupBy(tasksTable.status);

  res.json(GetTasksByStatusResponse.parse(rows));
});

router.get("/stats/tasks-by-source", async (req, res): Promise<void> => {
  const scope = await dashboardProjects(req.userId, req.teamId ?? null, await readableProjectIds(req.userId));
  const rows = await db
    .select({
      source: tasksTable.source,
      count: sql<number>`count(*)::int`,
    })
    .from(tasksTable)
    .where(and(...projectConds(scope, tasksTable.projectId)))
    .groupBy(tasksTable.source);

  res.json(GetTasksBySourceResponse.parse(rows));
});

router.get("/stats/recent-activity", async (req, res): Promise<void> => {
  const scope = await dashboardProjects(req.userId, req.teamId ?? null, await readableProjectIds(req.userId));
  const tasks = await db
    .select()
    .from(tasksTable)
    .where(and(...projectConds(scope, tasksTable.projectId)))
    .orderBy(sql`${tasksTable.updatedAt} desc`)
    .limit(10);

  // The project each item belongs to (TA-8), so a row opens that project's
  // board; the old single-task page is closed.
  const parsed = GetRecentActivityResponse.parse(tasks);
  res.json(parsed.map((t, i) => ({ ...t, projectId: tasks[i]?.projectId ?? null })));
});

export default router;
