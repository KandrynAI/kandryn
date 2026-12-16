import { Router, type IRouter } from "express";
import type { tasksTable } from "@workspace/db";
import type { DevCopilotTask } from "../../../../shared/types/task.js";
import { refuseLegacyWrite } from "../services/legacyTasks.js";

const router: IRouter = Router();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const STOPWORDS = new Set([
  "the", "a", "an", "in", "on", "at", "for", "of", "to", "is", "are",
  "was", "be", "and", "or", "with", "from", "by", "as", "it", "this",
  "that", "api", "the", "not", "add", "new", "via",
]);

export function extractKeywords(title: string, description?: string | null): string[] {
  const text = [title, description].filter(Boolean).join(" ");
  return [
    ...new Set(
      text
        .toLowerCase()
        .split(/[\s\-_/.,;:!?()[\]{}]+/)
        .filter((w) => w.length > 2 && !STOPWORDS.has(w))
        .slice(0, 12),
    ),
  ];
}

export function dbTaskToDevCopilotTask(task: typeof tasksTable.$inferSelect): DevCopilotTask {
  const sourceMap: Record<string, DevCopilotTask["source"]> = {
    "azure-devops": "azure-devops",
    jira: "jira",
  };
  const typeMap: Record<string, DevCopilotTask["type"]> = {
    feature: "feature",
    bug: "bug",
    story: "story",
    chore: "task",
    epic: "epic",
    task: "task",
  };
  const priorityMap: Record<string, DevCopilotTask["priority"]> = {
    critical: 1,
    high: 2,
    medium: 3,
    low: 4,
  };

  return {
    id: task.externalId ?? String(task.id),
    source: sourceMap[task.source] ?? "azure-devops",
    type: typeMap[task.type] ?? "task",
    title: task.title,
    description: task.description ?? "",
    acceptanceCriteria: task.acceptanceCriteria
      ? task.acceptanceCriteria.split(/\n/).map((s) => s.trim()).filter(Boolean)
      : [],
    priority: priorityMap[task.priority] ?? 3,
    rawSource: {},
  };
}

// ---------------------------------------------------------------------------
// POST /tasks/:taskId/suggestions
// ---------------------------------------------------------------------------

// The old single-task flow is closed (TA-8): generate, commit and complete
// refuse. The task rows stay; GET /tasks and GET /tasks/:id still read them.
router.post("/tasks/:taskId/suggestions", (_req, res): void => refuseLegacyWrite(res));

router.post("/tasks/:taskId/commit", (_req, res): void => refuseLegacyWrite(res));

router.post("/tasks/:taskId/complete", (_req, res): void => refuseLegacyWrite(res));

export default router;
