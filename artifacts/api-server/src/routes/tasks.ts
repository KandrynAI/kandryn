import { Router, type IRouter } from "express";
import { eq, and, isNull, type SQL } from "drizzle-orm";
import { db, tasksTable } from "@workspace/db";
import {
  UpdateTaskBody,
  GetTaskParams,
  UpdateTaskParams,
  DeleteTaskParams,
  ListTasksQueryParams,
  ListTasksResponse,
  GetTaskResponse,
} from "@workspace/api-zod";
import { requireProjectAdmin } from "../services/settingsAccess.js";
import { refuseLegacyWrite } from "../services/legacyTasks.js";
const router: IRouter = Router();

// ---------------------------------------------------------------------------
// GET /tasks — list the user's tasks (scoped). PLM hierarchy sync now happens
// per-project via POST /api/projects/:id/sync (Phase 2), not on every GET.
// ---------------------------------------------------------------------------

router.get("/tasks", async (req, res): Promise<void> => {
  const parsed = ListTasksQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const { repositoryId, status, source, type } = parsed.data;
  const userId = req.userId;

  // Legacy tasks only, the ones with no project (TA-8). A project's work items
  // carry its creator's id, so reading them by that id would show a creator
  // who has left the workspace the items of a project they can no longer open.
  const conditions: SQL[] = [eq(tasksTable.userId, userId), isNull(tasksTable.projectId)];
  if (repositoryId != null) conditions.push(eq(tasksTable.repositoryId, repositoryId));
  if (status != null) conditions.push(eq(tasksTable.status, status));
  if (source != null) conditions.push(eq(tasksTable.source, source));
  if (type != null) conditions.push(eq(tasksTable.type, type));

  const tasks = await db
    .select()
    .from(tasksTable)
    .where(and(...conditions))
    .orderBy(tasksTable.createdAt);
  res.json(ListTasksResponse.parse(tasks));
});

// The old single-task flow is closed (TA-8): its write routes refuse.
router.post("/tasks", (_req, res): void => refuseLegacyWrite(res));

router.get("/tasks/:id", async (req, res): Promise<void> => {
  const params = GetTaskParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const [task] = await db
    .select()
    .from(tasksTable)
    .where(and(eq(tasksTable.id, params.data.id), eq(tasksTable.userId, req.userId), isNull(tasksTable.projectId)));
  if (!task) {
    res.status(404).json({ error: "Task not found" });
    return;
  }
  res.json(GetTaskResponse.parse(task));
});

// Edit and delete keep the checks they had, so whoever was refused before is
// refused the same way; what used to go through is now refused (TA-8).
router.patch("/tasks/:id", async (req, res): Promise<void> => {
  const params = UpdateTaskParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const parsed = UpdateTaskBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [task] = await db
    .select({ id: tasksTable.id })
    .from(tasksTable)
    .where(and(eq(tasksTable.id, params.data.id), eq(tasksTable.userId, req.userId)));
  if (!task) {
    res.status(404).json({ error: "Task not found" });
    return;
  }
  refuseLegacyWrite(res);
});

router.delete("/tasks/:id", async (req, res): Promise<void> => {
  const params = DeleteTaskParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const [owned] = await db
    .select({ id: tasksTable.id, projectId: tasksTable.projectId })
    .from(tasksTable)
    .where(and(eq(tasksTable.id, params.data.id), eq(tasksTable.userId, req.userId)));
  if (!owned) {
    res.status(404).json({ error: "Task not found" });
    return;
  }
  // A project's work item is an admin's decision (TA-4), as before.
  if (owned.projectId != null && !(await requireProjectAdmin(req.userId, res, owned.projectId, "Task not found"))) return;
  refuseLegacyWrite(res);
});

export default router;
