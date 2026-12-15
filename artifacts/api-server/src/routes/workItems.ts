import { Router, type IRouter } from "express";
import { and, eq, isNull } from "drizzle-orm";
import { db, tasksTable } from "@workspace/db";
import { z } from "zod/v4";
import { resolveProjectCredential } from "../services/projectCredentials.js";
import { requireWorkItemWork } from "../services/projectWork.js";
import { missingConnection } from "../services/projectCredentialsCore.js";
import { getProjectRepository } from "../services/repoResolver.js";
import { PLMService } from "../services/plmService.js";
import { generateBreakdown, AIFormatError } from "../services/aiService.js";
import { classifyAgentFailure, describeFailure, forKeySource } from "../services/failureCopy.js";
import { createPlmWorkItem, type CreatableType, type PlmProvider } from "../services/plmWrite.js";
import { PlmError } from "../services/plmProjects.js";
import type { StackProfile } from "../stack/detector.js";
import * as audit from "../services/auditService.js";

const CREATABLE_TYPES = new Set<CreatableType>(["epic", "story", "task", "bug"]);

const router: IRouter = Router();

const IdParam = z.object({ id: z.coerce.number().int().positive() });

// ---------------------------------------------------------------------------
// PATCH /work-items/:id — local edit; a move to `done` propagates to the PLM
// (v1: only `done` propagates via the existing closeTask; other transitions
// are local-only — spec §3.2).
// ---------------------------------------------------------------------------
const UpdateWorkItemBody = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(20000).optional(),
  acceptanceCriteria: z.string().max(20000).optional(),
  priority: z.enum(["low", "medium", "high", "critical"]).optional(),
  status: z.enum(["open", "in-progress", "review", "done", "blocked"]).optional(),
  itemType: z.enum(["epic", "story", "task", "bug", "test_case"]).optional(),
});

router.patch("/work-items/:id", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid work item id" });
    return;
  }
  const parsed = UpdateWorkItemBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid submission" });
    return;
  }

  // Any member of the item's project's workspace (TA-4).
  const found = await requireWorkItemWork(req.userId, res, params.data.id);
  if (!found) return;
  const { item, access } = found;

  const patch = parsed.data;
  const movingToDone = patch.status === "done" && item.status !== "done";

  // Propagate a close to the PLM before touching local state, so a PLM failure
  // doesn't leave us out of sync (throws → 5xx below via the error handler).
  if (movingToDone && item.externalId && (item.source === "azure-devops" || item.source === "jira")) {
    // The item's project's tracker connection (TA-3), never the caller's own.
    const credProject = access.project;
    const tracker = await resolveProjectCredential(credProject, { kind: "tracker" }, { userId: req.userId });
    const connected = item.source === "jira" ? tracker.jira : tracker.azureDevOps;
    if (!connected) {
      const failure = tracker.refusal ?? missingConnection("tracker", tracker.scope, tracker.actorIsAdmin);
      res.status(424).json({ error: failure.sentence, failure });
      return;
    }
    const plm = new PLMService({
      azureOrg: tracker.azureDevOps?.org,
      azureProject: tracker.azureDevOps?.project,
      azurePat: tracker.azureDevOps?.pat,
      jiraDomain: tracker.jira?.domain,
      jiraEmail: tracker.jira?.email,
      jiraToken: tracker.jira?.token,
    });
    try {
      await plm.closeTask(
        item.source as "azure-devops" | "jira",
        item.externalId,
        item.linkedCommit ?? "(closed from Kandryn)",
      );
    } catch (err) {
      req.log.warn({ workItemId: item.id, err }, "Failed to propagate close to PLM");
      res.status(502).json({ error: "Could not update the item in the PLM. Nothing was changed." });
      return;
    }
    audit.outbound(req, credProject, "work_item.closed_in_plm", { type: "work_item", id: item.id }, { externalId: item.externalId });
  }

  // Keep the legacy `type` column aligned with itemType when it changes.
  const updates = { ...patch } as Record<string, unknown>;
  if (patch.itemType) updates.type = patch.itemType;
  // Typed criteria are recorded as entered in Kandryn (0057).
  if (patch.acceptanceCriteria !== undefined) updates.acceptanceCriteriaSource = patch.acceptanceCriteria.trim() ? "kandryn" : null;

  // Only the fields sent are written, so a sync that ran meanwhile keeps
  // everything this edit did not touch. The row's owner is never changed.
  const [updated] = await db.update(tasksTable).set(updates).where(eq(tasksTable.id, item.id)).returning();

  req.log.info({ workItemId: item.id, status: patch.status }, "Work item updated");
  // Field names only: item text is the tracker's or the person's, never the log's.
  audit.outbound(req, access.project, "work_item.updated", { type: "work_item", id: item.id }, {
    fields: Object.keys(patch),
    ...(patch.status ? { status: patch.status } : {}),
  });
  res.json(updated);
});

// ---------------------------------------------------------------------------
// POST /work-items/:id/breakdown — AI decomposition into child proposals.
// Proposals are returned, NOT saved; the client edits/approves, then calls
// POST /projects/:id/work-items per approved child (spec §3.2).
// ---------------------------------------------------------------------------
router.post("/work-items/:id/breakdown", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid work item id" });
    return;
  }

  // Any member of the item's project's workspace (TA-4).
  const found = await requireWorkItemWork(req.userId, res, params.data.id);
  if (!found) return;
  const { item, access } = found;

  // The item's project's agent credentials (TA-3).
  const credProject = access.project;
  const agentKey = await resolveProjectCredential(credProject, { kind: "model", need: "anthropic" }, { userId: req.userId });
  if (agentKey.refusal) {
    res.status(424).json({ error: agentKey.refusal.sentence, failure: agentKey.refusal });
    return;
  }

  // Best-effort stack for a grounded prompt. Resolve the repo via project_id
  // (0020), not the deprecated projects.repository_id.
  const repo = await getProjectRepository(access.project.id, access.project.userId);
  const stack: StackProfile | null = (repo?.stackProfile as StackProfile) ?? null;

  try {
    const children = await generateBreakdown(
      {
        itemType: item.itemType,
        title: item.title,
        description: item.description ?? "",
        acceptanceCriteria: item.acceptanceCriteria
          ? item.acceptanceCriteria.split(/\n/).map((s) => s.trim()).filter(Boolean)
          : [],
      },
      { anthropicApiKey: agentKey.anthropic! },
      stack,
    );
    req.log.info({ workItemId: item.id, count: children.length }, "Breakdown generated");
    audit.outbound(req, credProject, "work_item.broken_down", { type: "work_item", id: item.id }, { proposals: children.length });
    res.json({ parentId: item.id, children });
  } catch (err) {
    if (err instanceof AIFormatError) {
      res.status(422).json({ error: err.message });
      return;
    }
    // Same as test generation: the provider's text stays in the log.
    req.log.error({ err, workItemId: item.id }, "Breakdown failed");
    const failure = describeFailure(forKeySource(classifyAgentFailure(err), agentKey.source));
    res.status(502).json({ error: failure.sentence, failure });
  }
});

// ---------------------------------------------------------------------------
// POST /work-items/:id/push-to-plm — promote a local-only work item into the
// project's bound PLM (Jira/ADO). Creates the story upstream, then records the
// returned key/URL locally so it becomes a first-class PLM-linked item (e.g.
// test cases can then be pushed under it). Idempotent-ish: an already-linked
// item returns 409 with its existing linkage.
// ---------------------------------------------------------------------------
router.post("/work-items/:id/push-to-plm", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid work item id" });
    return;
  }

  // Any member of the item's project's workspace (TA-4).
  const found = await requireWorkItemWork(req.userId, res, params.data.id);
  if (!found) return;
  const { item, access } = found;

  // Already linked — nothing to do.
  if (item.externalId && (item.source === "jira" || item.source === "azure-devops")) {
    res.status(409).json({
      error: "This work item is already linked to a PLM story.",
      externalId: item.externalId,
      plmUrl: item.plmUrl,
    });
    return;
  }
  if (!CREATABLE_TYPES.has(item.itemType as CreatableType)) {
    res.status(422).json({ error: `A ${item.itemType} can't be pushed to the PLM as a standalone story.` });
    return;
  }
  const project = access.project;

  // Resolve the parent's PLM key for hierarchy linkage (best-effort — only if
  // the parent itself is already PLM-linked).
  let parentExternalId: string | null = null;
  if (item.parentId != null) {
    const [parent] = await db
      .select({ externalId: tasksTable.externalId })
      .from(tasksTable)
      .where(and(eq(tasksTable.id, item.parentId), eq(tasksTable.projectId, project.id)));
    parentExternalId = parent?.externalId ?? null;
  }

  let result;
  try {
    // The project's own tracker connection (TA-3), never the caller's active
    // workspace's.
    result = await createPlmWorkItem(
      { ...project, plmProvider: project.plmProvider as PlmProvider },
      {
        itemType: item.itemType as CreatableType,
        title: item.title,
        description: item.description,
        acceptanceCriteria: item.acceptanceCriteria,
        parentExternalId,
      },
      { userId: req.userId },
    );
  } catch (err) {
    if (err instanceof PlmError) {
      res.status(err.code === "not_connected" ? 424 : 502).json({ error: err.message, ...(err.failure ? { failure: err.failure } : {}) });
      return;
    }
    throw err;
  }

  // Conditional on the item still being unlinked: two people pushing at once
  // create two tracker items (nothing here can stop the second request
  // reaching the tracker), but only the first link is kept and the second is
  // told it was already linked, rather than silently replacing it.
  const [updated] = await db
    .update(tasksTable)
    .set({
      externalId: result.externalId,
      source: project.plmProvider,
      plmUrl: result.plmUrl,
      plmStatus: result.plmStatus,
    })
    .where(and(eq(tasksTable.id, item.id), isNull(tasksTable.externalId)))
    .returning();
  if (!updated) {
    req.log.warn({ workItemId: item.id, externalId: result.externalId }, "Item was linked by another push meanwhile");
    const [current] = await db.select().from(tasksTable).where(eq(tasksTable.id, item.id));
    res.status(409).json({
      error: "This work item is already linked to a PLM story.",
      externalId: current?.externalId ?? null,
      plmUrl: current?.plmUrl ?? null,
    });
    return;
  }

  req.log.info({ workItemId: item.id, externalId: result.externalId }, "Work item pushed to PLM");
  audit.outbound(req, project, "work_item.pushed_to_plm", { type: "work_item", id: item.id }, { externalId: result.externalId });
  res.json(updated);
});

export default router;
