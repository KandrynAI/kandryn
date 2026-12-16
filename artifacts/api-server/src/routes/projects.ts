import { Router, type IRouter } from "express";
import { and, eq, isNull, inArray, or, sql } from "drizzle-orm";
import { db, projectsTable, repositoriesTable, tasksTable, runsTable, teamMembersTable } from "@workspace/db";
import { z } from "zod/v4";
import { listPlmProjects, validatePlmProject, PlmError, normalizeJiraDomain } from "../services/plmProjects.js";
import { isCustomFieldId, pickCriteriaFields } from "../services/acceptanceCriteria.js";
import { syncProject } from "../services/syncService.js";
import { getProjectRepository } from "../services/repoResolver.js";
import { createPlmWorkItem } from "../services/plmWrite.js";
import * as audit from "../services/auditService.js";
import { ensureProfileRow } from "../services/uiStyleService.js";
import { isGraphifyConfigured, triggerRepoIndex } from "../services/graphifyService.js";
import { resolveProjectCredential } from "../services/projectCredentials.js";
import {
  DEFAULT_SETUP_CHOICE,
  REPO_SETUP_CHOICES,
  needsDispatch,
  wantsIndex,
} from "../../../../shared/types/repoSetup.js";
import { requireProjectAdmin, requireWorkspaceAdmin } from "../services/settingsAccess.js";
import { deleteProject } from "../services/projectDelete.js";
import { describeFailure, type FailureCode } from "../services/failureCopy.js";
import { requireProjectWork } from "../services/projectWork.js";
import { ensureUserHasTeam } from "../services/teamService.js";
import { projectAccess, readableProjectCondition, repositoryAccess } from "../services/access.js";
import { administersProject, decideProjectAccess, projectCapabilities } from "../services/accessCore.js";
import { displayName } from "../services/runClaims.js";
import { boardOverlaps, type BoardItemOverlaps } from "../services/overlapService.js";

const router: IRouter = Router();


const CreateProjectBody = z.object({
  name: z.string().min(1, "Project name is required").max(160),
  plmProvider: z.enum(["jira", "azure-devops"]),
  plmProjectKey: z.string().min(1, "A PLM project is required").max(200),
  // Optional (0020): a project can be created with no repository, then have one
  // connected on the board. When provided, the repo is adopted via project_id.
  repositoryId: z.coerce.number().int().positive().optional(),
  // What to do with the repository once there is one (0048). Remembered as the
  // project's DEFAULT, because the wizard asks before a repository exists on
  // the common path; applied immediately when the wizard did bind one.
  setup: z.enum(REPO_SETUP_CHOICES).optional(),
});

const UpdateProjectBody = z.object({
  name: z.string().min(1).max(160).optional(),
  defaultTarget: z.enum(["story", "task"]).optional(),
  repositoryId: z.coerce.number().int().positive().optional(),
  // Confidence gate threshold (Phase 4), 0–1.
  confidenceThreshold: z.number().min(0).max(1).optional(),
  // Per-provider pinned generation model (governance item 2). null/"" = unpin.
  pinnedClaudeModel: z.string().max(100).nullable().optional(),
  pinnedOpenaiModel: z.string().max(100).nullable().optional(),
  // Segregation of duties (governance item 6).
  requireSecondApprover: z.boolean().optional(),
  // The Jira custom field acceptance criteria are read from (0057); null clears
  // it, and sync falls back to a section of the description.
  jiraAcField: z
    .object({
      id: z.string().refine(isCustomFieldId, "Choose a field from the list."),
      name: z.string().trim().min(1).max(120),
    })
    .nullable()
    .optional(),
});

const IdParam = z.object({ id: z.coerce.number().int().positive() });
const DeleteProjectBody = z.object({ confirmName: z.string().max(300) });

function sendFailure(res: import("express").Response, status: number, code: FailureCode): void {
  const failure = describeFailure(code);
  res.status(status).json({ error: failure.sentence, failure });
}

/**
 * Idempotent backfill of legacy tasks into projects (spec §2.5). Groups a
 * user's project-less tasks by repository, binds one "Migrated" project per
 * repo, and attaches the tasks. Tasks with no repository can't bind (skipped).
 * Safe to re-run: existing migrated projects are reused; only still-orphan
 * tasks are attached.
 */
async function backfillUserProjects(userId: string) {
  const orphans = await db
    .select()
    .from(tasksTable)
    .where(and(eq(tasksTable.userId, userId), isNull(tasksTable.projectId)));

  const byRepo = new Map<number, typeof orphans>();
  let skipped = 0;
  for (const t of orphans) {
    if (t.repositoryId == null) {
      skipped++;
      continue;
    }
    const list = byRepo.get(t.repositoryId) ?? [];
    list.push(t);
    byRepo.set(t.repositoryId, list);
  }

  let created = 0;
  let attached = 0;
  for (const [repoId, tasksForRepo] of byRepo) {
    const source = tasksForRepo.find((t) => t.source === "azure-devops")?.source;
    const plmProvider: "jira" | "azure-devops" = source === "azure-devops" ? "azure-devops" : "jira";

    const [repo] = await db
      .select()
      .from(repositoriesTable)
      .where(and(eq(repositoriesTable.id, repoId), eq(repositoriesTable.userId, userId)));

    // Reuse the project that already owns this repo (repositories.project_id, 0020).
    let proj:
      | typeof projectsTable.$inferSelect
      | undefined = undefined;
    if (repo?.projectId != null) {
      [proj] = await db
        .select()
        .from(projectsTable)
        .where(and(eq(projectsTable.id, repo.projectId), isNull(projectsTable.plmProjectKey)));
    }

    if (!proj) {
      // Backfill is the second path that creates projects, and it set no team
      // at all — so a migrated project was team-less even for a user who had a
      // team. Same guarantee as POST /projects.
      const team = await ensureUserHasTeam(userId);
      [proj] = await db
        .insert(projectsTable)
        .values({
          userId,
          name: repo ? `Migrated: ${repo.name}` : "Migrated project",
          plmProvider,
          plmProjectKey: null,
          plmProjectName: null,
          teamId: team.id,
          visibility: "team",
        })
        .returning();
      // Bind via project_id — projects.repository_id is deprecated (0020).
      await db
        .update(repositoriesTable)
        .set({ projectId: proj.id })
        .where(and(eq(repositoriesTable.id, repoId), eq(repositoriesTable.userId, userId)));
      created++;
    }

    const updated = await db
      .update(tasksTable)
      .set({ projectId: proj.id })
      .where(
        and(
          eq(tasksTable.userId, userId),
          eq(tasksTable.repositoryId, repoId),
          isNull(tasksTable.projectId),
        ),
      )
      .returning({ id: tasksTable.id });
    attached += updated.length;
  }

  return { created, attached, skipped };
}

// --- List with counts -------------------------------------------------------
router.get("/projects", async (req, res): Promise<void> => {
  // Every project the caller may read (TA-1): the shared projects of each
  // workspace they belong to, and their own projects that are not shared. The
  // same rule `projectAccess` applies to one project, so the list never offers
  // a project that then answers "not found".
  const projects = await db
    .select()
    .from(projectsTable)
    .where(readableProjectCondition(req.userId))
    .orderBy(projectsTable.createdAt);
  const ids = projects.map((p) => p.id);

  // Counts are the project's, whoever synced the items or started the runs.
  const itemCounts = ids.length
    ? await db
        .select({
          projectId: tasksTable.projectId,
          status: tasksTable.status,
          count: sql<number>`count(*)::int`,
        })
        .from(tasksTable)
        .where(inArray(tasksTable.projectId, ids))
        .groupBy(tasksTable.projectId, tasksTable.status)
    : [];

  const runCounts = ids.length
    ? await db
        .select({ projectId: runsTable.projectId, count: sql<number>`count(*)::int` })
        .from(runsTable)
        .where(and(inArray(runsTable.projectId, ids), inArray(runsTable.status, ["queued", "running"])))
        .groupBy(runsTable.projectId)
    : [];

  const openBy = new Map<number, number>();
  const reviewBy = new Map<number, number>();
  const runningBy = new Map<number, number>();
  for (const r of itemCounts) {
    if (r.projectId == null) continue;
    if (r.status === "open") openBy.set(r.projectId, (openBy.get(r.projectId) ?? 0) + r.count);
    if (r.status === "review") reviewBy.set(r.projectId, (reviewBy.get(r.projectId) ?? 0) + r.count);
  }
  for (const r of runCounts) {
    if (r.projectId != null) runningBy.set(r.projectId, r.count);
  }

  // The caller's role in each workspace, so each project's capabilities come
  // from ITS workspace (TA-3), the rule the detail route applies.
  const memberships = await db
    .select({ teamId: teamMembersTable.teamId, role: teamMembersTable.role })
    .from(teamMembersTable)
    .where(eq(teamMembersTable.userId, req.userId));
  const roleIn = new Map(memberships.map((m) => [m.teamId, m.role]));
  res.json(
    projects.map((p) => ({
      ...p,
      // Same capabilities as the detail route; the list only offers projects
      // the caller may read, so decideProjectAccess answers for each.
      capabilities: projectCapabilities(
        decideProjectAccess(p, req.userId, p.teamId != null ? (roleIn.get(p.teamId) ?? null) : null) ?? {
          isCreator: false,
          shared: true,
          role: "member",
        },
      ),
      counts: {
        open: openBy.get(p.id) ?? 0,
        running: runningBy.get(p.id) ?? 0,
        review: reviewBy.get(p.id) ?? 0,
      },
    })),
  );
});

// --- Create (validates both bindings live) ----------------------------------
router.post("/projects", async (req, res): Promise<void> => {
  const parsed = CreateProjectBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid submission" });
    return;
  }
  const { name, plmProvider, plmProjectKey, repositoryId } = parsed.data;
  const setup = parsed.data.setup ?? DEFAULT_SETUP_CHOICE;
  // A project is created shared in the caller's workspace and binds that
  // workspace's tracker and repository, so creating one is a workspace setting (TA-3).
  if (!(await requireWorkspaceAdmin(req.userId, res, req.teamId ?? null))) return;

  // Duplicate-binding guard (unique on user_id, plm_provider, plm_project_key).
  // Catch it here with a friendly 409 instead of letting the unique index throw
  // a raw constraint error that the global handler would surface as a 500.
  const [existing] = await db
    .select({ id: projectsTable.id })
    .from(projectsTable)
    .where(
      and(
        eq(projectsTable.userId, req.userId),
        eq(projectsTable.plmProvider, plmProvider),
        eq(projectsTable.plmProjectKey, plmProjectKey),
      ),
    )
    .limit(1);
  // One project per tracker project in a workspace (TA-7): a project belongs
  // to its workspace, so another admin's project on the same tracker project
  // is a duplicate too, not just the caller's own.
  const [inWorkspace] =
    existing || req.teamId == null
      ? [undefined]
      : await db
          .select({ id: projectsTable.id })
          .from(projectsTable)
          .where(
            and(
              eq(projectsTable.teamId, req.teamId),
              eq(projectsTable.visibility, "team"),
              eq(projectsTable.plmProvider, plmProvider),
              eq(projectsTable.plmProjectKey, plmProjectKey),
            ),
          )
          .limit(1);
  const duplicate = existing ?? inWorkspace;
  if (duplicate) {
    res.status(409).json({
      error: `A project is already connected to this ${
        plmProvider === "jira" ? "Jira" : "Azure DevOps"
      } project (${plmProjectKey}). Open the existing project or delete it first.`,
      existingProjectId: duplicate.id,
    });
    return;
  }

  // Optional git binding: when a repositoryId is supplied it must belong to this
  // user; it will be adopted into the project via project_id after creation. A
  // project may also be created with no repository and have one connected later.
  if (repositoryId != null) {
    const [repo] = await db
      .select({ id: repositoriesTable.id })
      .from(repositoriesTable)
      .where(and(eq(repositoriesTable.id, repositoryId), eq(repositoriesTable.userId, req.userId)));
    if (!repo) {
      res.status(422).json({ error: "Repository not found or not yours." });
      return;
    }
  }

  // PLM binding: confirm the project is visible with the tracker connection
  // the new project will use (TA-3). Every project is created shared in the
  // caller's workspace (below), so that is the workspace's connection; a
  // caller with no workspace yet gets one created with nothing connected.
  let plmName: string | undefined;
  try {
    const tracker = await resolveProjectCredential(
      { id: 0, userId: req.userId, teamId: req.teamId ?? null, visibility: "team", plmProvider },
      { kind: "tracker" },
      { userId: req.userId },
    );
    const v = await validatePlmProject(tracker, plmProvider, plmProjectKey);
    if (!v.ok) {
      res.status(422).json({
        error: `Project "${plmProjectKey}" was not found in ${
          plmProvider === "jira" ? "Jira" : "Azure DevOps"
        } with your credentials.`,
      });
      return;
    }
    plmName = v.name;
  } catch (err) {
    if (err instanceof PlmError) {
      res.status(424).json({ error: err.message, code: err.code, ...(err.failure ? { failure: err.failure } : {}) });
      return;
    }
    throw err;
  }

  // Every project has an owning team from the moment it exists. A user who
  // reached this endpoint without completing /setup (the redirect is
  // client-side, so a direct call skips it) would otherwise own a team-less
  // project that no admin — not even themselves — could administer.
  // Idempotent: a no-op for the overwhelmingly common case of an existing team.
  const team = await ensureUserHasTeam(req.userId);

  try {
    const [proj] = await db
      .insert(projectsTable)
      .values({
        userId: req.userId,
        name,
        plmProvider,
        plmProjectKey,
        plmProjectName: plmName ?? null,
        // projects.repository_id is deprecated (0020) — the binding lives on
        // repositories.project_id, set below. Left null on create.
        // Team context (0017). req.teamId is the team attached at the start of
        // the request and is stale when we just created one, so use `team`.
        teamId: team.id,
        visibility: "team",
        // The wizard's answer, kept as this project's default so the connect
        // form arrives with it selected (0048).
        setupChoice: setup,
      })
      .returning();
    // Adopt the repository into this project (repositories.project_id is the
    // source of truth). Scoped to the user; a repo belongs to one project.
    if (repositoryId != null) {
      const [adopted] = await db
        .update(repositoriesTable)
        .set({
          projectId: proj.id,
          // The wizard bound a repository, so the choice is an instruction
          // here and not just a default. Only a choice asking for a scan or a
          // review leaves work for the dispatcher; the rest are settled here.
          setupChoice: setup,
          setupCompletedAt: needsDispatch(setup) ? null : new Date(),
        })
        .where(and(eq(repositoriesTable.id, repositoryId), eq(repositoriesTable.userId, req.userId)))
        .returning();
      // Index it, unless asked not to, and unless it already has a graph. A
      // repository reachable by the wizard's picker is one that was unbound by
      // a deleted project, so it may already be indexed, and re-cloning a
      // repository to rebuild a graph that is already there is pure waste.
      if (
        adopted?.url &&
        wantsIndex(setup) &&
        adopted.graphBuiltAt == null &&
        isGraphifyConfigured()
      ) {
        // The new project's own repository connection (TA-3). Without one the
        // index is not started; the repository page offers a rebuild, which
        // says what is missing.
        const creds = await resolveProjectCredential(proj, { kind: "repository", provider: adopted.provider });
        if (!creds.refusal) {
          await triggerRepoIndex({
            repoUrl: adopted.url,
            githubToken: creds.githubToken ?? "",
            repoId: adopted.id,
            triggeredBy: req.userId,
            log: req.log,
          });
        }
      }
    }
    req.log.info({ projectId: proj.id, plmProvider, plmProjectKey }, "Project created");
    // Queue the UI style extraction (0042). A cheap insert, deliberately not
    // the extraction itself: work after the response is not guaranteed to run
    // on Vercel, so the cron dispatcher or the settings page picks this up.
    // ensureProfileRow swallows its own failures — a project must still be
    // created when this does not land.
    await ensureProfileRow(req.userId, proj.id, repositoryId ?? null);
    audit.log({
      userId: req.userId,
      // `team`, not req.teamId: on a user's FIRST project the team was created
      // moments ago in this same request, so req.teamId — attached before the
      // handler ran — is still null. Recording null there would put the wrong
      // fact in the governance trail for precisely the case this guarantee
      // exists to cover.
      teamId: team.id,
      action: "project.created",
      entityType: "project",
      entityId: proj.id,
      metadata: { name: proj.name, plmProvider: proj.plmProvider, setup, teamCreatedForThisProject: req.teamId == null },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
    res.status(201).json(proj);
  } catch (err) {
    // Lost a race with a concurrent create. Drizzle wraps the pg error, so the
    // SQLSTATE lives on err.cause.code (not err.code).
    const code =
      (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (code === "23505") {
      res.status(409).json({ error: "You already have a project bound to that PLM project." });
      return;
    }
    throw err;
  }
});

// --- Backfill (static path — before /:id) -----------------------------------
router.post("/projects/backfill", async (req, res): Promise<void> => {
  const result = await backfillUserProjects(req.userId);
  req.log.info(result, "Project backfill complete");
  res.json(result);
});

// --- PLM project list (wizard helper) ---------------------------------------
router.get("/plm/:provider/projects", async (req, res): Promise<void> => {
  const provider = req.params.provider;
  if (provider !== "jira" && provider !== "azure-devops") {
    res.status(400).json({ error: "Unknown PLM provider" });
    return;
  }
  // The project-creation wizard's list, read with the workspace's tracker: an admin's (TA-3).
  if (!(await requireWorkspaceAdmin(req.userId, res, req.teamId ?? null))) return;
  try {
    // The tracker a project created now would use: the caller's workspace's (TA-3).
    const tracker = await resolveProjectCredential(
      { id: 0, userId: req.userId, teamId: req.teamId ?? null, visibility: "team", plmProvider: provider },
      { kind: "tracker" },
      { userId: req.userId },
    );
    const projects = await listPlmProjects(tracker, provider);
    res.json(projects);
  } catch (err) {
    if (err instanceof PlmError) {
      res.status(424).json({ error: err.message, code: err.code, ...(err.failure ? { failure: err.failure } : {}) });
      return;
    }
    throw err;
  }
});

// --- Detail / update / delete -----------------------------------------------
router.get("/projects/:id", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid project id" });
    return;
  }
  const access = await projectAccess(req.userId, params.data.id);
  if (!access) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  // The caller's role and what the server will accept from them (TA-1), so
  // the page offers no control the server would refuse.
  res.json({
    ...access.project,
    role: access.role,
    capabilities: projectCapabilities(access),
  });
});

router.patch("/projects/:id", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid project id" });
    return;
  }
  const parsed = UpdateProjectBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid submission" });
    return;
  }
  // Project settings are an admin's (TA-3): an admin of the project's own
  // workspace, or the creator of a project that is not shared.
  const access = await requireProjectAdmin(req.userId, res, params.data.id);
  if (!access) return;
  const project = access.project;
  // Changing the repository: the binding is adopted via
  // repositories.project_id (0020); projects.repository_id is deprecated and
  // never written.
  const { repositoryId: newRepositoryId, confidenceThreshold, jiraAcField, ...projectUpdates } = parsed.data;
  if (jiraAcField !== undefined && project.plmProvider !== "jira") {
    res.status(400).json({ error: "Only a Jira project reads acceptance criteria from a custom field." });
    return;
  }
  // numeric column takes a string.
  const setValues: Partial<typeof projectsTable.$inferInsert> = { ...projectUpdates };
  if (jiraAcField !== undefined) {
    setValues.jiraAcFieldId = jiraAcField?.id ?? null;
    setValues.jiraAcFieldName = jiraAcField?.name ?? null;
  }
  if (confidenceThreshold != null) setValues.confidenceThreshold = String(confidenceThreshold);
  // Normalize an empty pin to null (unpin) so we never store "" as a model.
  if (setValues.pinnedClaudeModel === "") setValues.pinnedClaudeModel = null;
  if (setValues.pinnedOpenaiModel === "") setValues.pinnedOpenaiModel = null;
  if (newRepositoryId != null) {
    // A repository the caller administers (TA-7), whoever connected it: one
    // with no project yet that they connected, or one bound to a project of
    // this project's own workspace. Never one from another workspace.
    const found = await repositoryAccess(req.userId, newRepositoryId);
    const sameWorkspace =
      found != null &&
      (found.access == null
        ? true
        : administersProject(found.access) && found.access.project.teamId === project.teamId && found.access.project.teamId != null);
    if (!found || !sameWorkspace) {
      res.status(400).json({ error: "Repository not found" });
      return;
    }
    // Stored under the project's creator id, because the binding resolves by
    // it (getProjectRepository); the audit log records who made the change.
    await db
      .update(repositoriesTable)
      .set({ projectId: project.id, userId: project.userId })
      .where(eq(repositoriesTable.id, newRepositoryId));
  }
  // A PATCH that only moves the repository has nothing to set on the project
  // row, and an UPDATE with an empty SET is an error: read the row instead.
  const [proj] =
    Object.keys(setValues).length > 0
      ? await db.update(projectsTable).set(setValues).where(eq(projectsTable.id, project.id)).returning()
      : await db.select().from(projectsTable).where(eq(projectsTable.id, project.id));

  // Audit a confidence-threshold change specifically (Phase Reporting §3.2) —
  // only when the PATCH actually touched it and the value moved, to avoid noise
  // from unrelated project edits (name/repo).
  if (confidenceThreshold != null) {
    const from = Number(project.confidenceThreshold);
    if (from !== confidenceThreshold) {
      audit.log({
        userId: req.userId,
        teamId: project.teamId ?? null,
        action: "project.updated",
        entityType: "project",
        entityId: project.id,
        metadata: { confidenceThreshold: { from, to: confidenceThreshold } },
        ipAddress: audit.getIp(req),
        userAgent: req.headers["user-agent"],
      });
    }
  }

  // Audit a model-pin change (governance item 2) — who pinned/unpinned which
  // provider's model, when. Only when the value actually moved.
  for (const [key, provider] of [
    ["pinnedClaudeModel", "claude"],
    ["pinnedOpenaiModel", "openai"],
  ] as const) {
    if (key in setValues && setValues[key] !== project[key]) {
      audit.log({
        userId: req.userId,
        teamId: project.teamId ?? null,
        action: "project.updated",
        entityType: "project",
        entityId: project.id,
        metadata: { pinnedModel: { provider, from: project[key] ?? null, to: setValues[key] ?? null } },
        ipAddress: audit.getIp(req),
        userAgent: req.headers["user-agent"],
      });
    }
  }

  // Audit a segregation-of-duties toggle (governance item 6).
  if (parsed.data.requireSecondApprover != null && parsed.data.requireSecondApprover !== project.requireSecondApprover) {
    audit.log({
      userId: req.userId,
      teamId: project.teamId ?? null,
      action: "project.updated",
      entityType: "project",
      entityId: project.id,
      metadata: { requireSecondApprover: { from: project.requireSecondApprover, to: parsed.data.requireSecondApprover } },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
  }
  res.json(proj);
});

router.delete("/projects/:id", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid project id" });
    return;
  }
  // Any admin of the project's workspace, whoever created it; the creator of
  // a project that is not shared (TA-3, TA-7). Members never.
  const access = await requireProjectAdmin(req.userId, res, params.data.id);
  if (!access) return;
  const project = access.project;
  // The name typed in the dialog. The server checks it too: a disabled button
  // is never the only protection.
  const confirm = DeleteProjectBody.safeParse(req.body ?? {});
  if (!confirm.success || confirm.data.confirmName.trim() !== project.name.trim()) {
    sendFailure(res, 400, "project_name_mismatch");
    return;
  }
  const result = await deleteProject(project.id);
  if (!result.ok) {
    if (result.documentsRemoved > 0) {
      req.log.warn({ projectId: project.id, documentsRemoved: result.documentsRemoved, code: result.code }, "Project delete stopped part way");
    }
    sendFailure(res, result.status, result.code);
    return;
  }
  audit.log({
    userId: req.userId,
    teamId: project.teamId ?? null,
    action: "project.deleted",
    entityType: "project",
    entityId: project.id,
    metadata: {
      name: project.name,
      documentsRemoved: result.documentsRemoved,
      repositoriesRemoved: result.repositoriesRemoved,
    },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.sendStatus(204);
});

// --- Hierarchy sync (Phase 2) -----------------------------------------------
// ---------------------------------------------------------------------------
// GET /projects/:id/jira-fields — the custom fields a Jira project's acceptance
// criteria could be read from (0057), for the picker in project settings.
// Jira's GET /rest/api/3/field needs only a signed-in user, unlike
// /field/search, which needs Jira admin. The list is site-wide: Jira has no
// per-project field list short of one create-screen request per issue type.
// Same rule as PATCH /projects/:id, since its only use is to make that change.
// ---------------------------------------------------------------------------
router.get("/projects/:id/jira-fields", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid project id" });
    return;
  }
  // A settings read that calls the tracker: the same admins as PATCH (TA-3).
  const access = await requireProjectAdmin(req.userId, res, params.data.id);
  if (!access) return;
  const project = access.project;
  if (project.plmProvider !== "jira") {
    res.status(400).json({ error: "Only a Jira project reads acceptance criteria from a custom field." });
    return;
  }
  const current = project.jiraAcFieldId ? { id: project.jiraAcFieldId, name: project.jiraAcFieldName ?? project.jiraAcFieldId } : null;
  // The project's own Jira connection (TA-3), never the caller's.
  const tracker = await resolveProjectCredential(project, { kind: "tracker" }, { userId: req.userId });
  if (tracker.refusal || !tracker.jira) {
    const failure = tracker.refusal!;
    res.status(424).json({ error: failure.sentence, failure, current });
    return;
  }
  const c = tracker.jira;
  const unreadable = "Kandryn could not read the field list from Jira. Check the Jira connection in Settings and try again.";
  try {
    const auth = `Basic ${Buffer.from(`${c.email}:${c.token}`).toString("base64")}`;
    const r = await fetch(`${normalizeJiraDomain(c.domain)}/rest/api/3/field`, {
      headers: { Authorization: auth, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) {
      req.log.warn({ projectId: project.id, status: r.status }, "Jira field list request failed");
      res.status(502).json({ error: unreadable, current });
      return;
    }
    res.json({ fields: pickCriteriaFields(await r.json()), current });
  } catch (err) {
    req.log.warn({ projectId: project.id, err }, "Jira field list request threw");
    res.status(502).json({ error: unreadable, current });
  }
});

router.post("/projects/:id/sync", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid project id" });
    return;
  }
  // Any member of the project's workspace (TA-4); the project's own tracker
  // connection is used whoever presses Sync.
  const access = await requireProjectWork(req.userId, res, params.data.id);
  if (!access) return;
  try {
    const summary = await syncProject(req.userId, access.project.id);
    audit.outbound(req, access.project, "project.synced", { type: "project", id: access.project.id }, {
      itemsSynced: summary.created + summary.updated,
      ...summary,
    });
    res.json(summary);
  } catch (err) {
    if (err instanceof PlmError) {
      res.status(err.code === "not_connected" ? 424 : 502).json({ error: err.message, ...(err.failure ? { failure: err.failure } : {}) });
      return;
    }
    throw err;
  }
});

// --- Work items (flat, project-scoped) --------------------------------------
// Phase 1: flat list for the board. Phase 2 extends this with tree/filter params
// and full hierarchy sync. Returns raw rows (incl. project_id, item_type,
// parent_id, plm_url, plm_status) — unlike GET /api/tasks which strips them.
router.get("/projects/:id/work-items", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid project id" });
    return;
  }
  const access = await projectAccess(req.userId, params.data.id);
  if (!access) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  // Read by project (TA-1): the board shows every item, whoever synced it.
  const items = await db
    .select()
    .from(tasksTable)
    .where(eq(tasksTable.projectId, access.project.id))
    .orderBy(tasksTable.createdAt);
  // The run in flight on each item, and who started it (TA-5), so the board
  // can say "Running now, started by <name>" and hold Run, Schedule and Retry.
  // Display names only; the server refuses a second run whatever the page shows.
  const active = await db
    .select({
      id: runsTable.id,
      workItemId: runsTable.workItemId,
      status: runsTable.status,
      userId: runsTable.userId,
      runByUserId: runsTable.runByUserId,
    })
    .from(runsTable)
    .where(and(eq(runsTable.projectId, access.project.id), inArray(runsTable.status, ["queued", "running"])));
  const activeByItem = new Map<number, { runId: number; status: string; startedBy: string; startedByMe: boolean }>();
  for (const r of active) {
    if (activeByItem.has(r.workItemId)) continue;
    const starter = r.runByUserId ?? r.userId;
    activeByItem.set(r.workItemId, {
      runId: r.id,
      status: r.status,
      startedBy: await displayName(starter),
      startedByMe: starter === req.userId,
    });
  }
  // Files this item's runs share with other runs on the same repository.
  // Information only, from what Kandryn stores; a failure leaves the board as it was.
  let overlaps = new Map<number, BoardItemOverlaps>();
  try {
    overlaps = await boardOverlaps(req.userId, access.project.id);
  } catch (err) {
    req.log.warn({ err, projectId: access.project.id }, "Board file overlap check failed");
  }
  res.json(
    items.map((t) => ({
      ...t,
      activeRun: activeByItem.get(t.id) ?? null,
      overlaps: overlaps.get(t.id)?.shown ?? [],
      moreOverlaps: overlaps.get(t.id)?.more ?? 0,
    })),
  );
});

// --- Create a work item (Phase 4) -------------------------------------------
// pushToPlm=true creates it in Jira/ADO first, then stores the returned
// key/URL locally. pushToPlm=false is a local-only ("manual") item.
const CreateWorkItemBody = z.object({
  itemType: z.enum(["epic", "story", "task", "bug"]),
  title: z.string().min(1).max(200),
  description: z.string().max(20000).optional(),
  acceptanceCriteria: z.string().max(20000).optional(),
  parentId: z.coerce.number().int().positive().optional(),
  priority: z.enum(["low", "medium", "high", "critical"]).optional().default("medium"),
  pushToPlm: z.boolean().optional().default(false),
});

router.post("/projects/:id/work-items", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid project id" });
    return;
  }
  const parsed = CreateWorkItemBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid submission" });
    return;
  }
  // Any member of the project's workspace (TA-4).
  const access = await requireProjectWork(req.userId, res, params.data.id);
  if (!access) return;
  const project = access.project;

  const { itemType, title, description, acceptanceCriteria, parentId, priority, pushToPlm } = parsed.data;

  // Resolve the parent (must belong to the same project) for hierarchy linkage.
  let parent: typeof tasksTable.$inferSelect | undefined;
  if (parentId != null) {
    [parent] = await db
      .select()
      .from(tasksTable)
      .where(
        // By project, whoever synced the parent (TA-4).
        and(eq(tasksTable.id, parentId), eq(tasksTable.projectId, project.id)),
      );
    if (!parent) {
      res.status(422).json({ error: "Parent work item not found in this project." });
      return;
    }
  }

  let externalId: string | null = null;
  let plmUrl: string | null = null;
  let plmStatus: string | null = null;
  let source = "manual";

  if (pushToPlm) {
    try {
      // The project's own tracker connection (TA-3), never the caller's
      // active workspace's.
      const result = await createPlmWorkItem(
        project,
        { itemType, title, description, acceptanceCriteria, parentExternalId: parent?.externalId ?? null },
        { userId: req.userId },
      );
      externalId = result.externalId;
      plmUrl = result.plmUrl;
      plmStatus = result.plmStatus;
      source = project.plmProvider;
    } catch (err) {
      if (err instanceof PlmError) {
        res.status(err.code === "not_connected" ? 424 : 502).json({ error: err.message, ...(err.failure ? { failure: err.failure } : {}) });
        return;
      }
      throw err;
    }
  }

  // Mirror the item onto the project's repository (resolved via project_id, 0020).
  const ownedRepo = await getProjectRepository(project.id, project.userId);
  const [item] = await db
    .insert(tasksTable)
    .values({
      // The project creator's id, the owner every path reads items by (TA-4).
      // Who created it is the audit entry below.
      userId: project.userId,
      projectId: project.id,
      repositoryId: ownedRepo?.id ?? null,
      externalId,
      source,
      type: itemType,
      itemType,
      title,
      description: description ?? null,
      acceptanceCriteria: acceptanceCriteria ?? null,
      acceptanceCriteriaSource: acceptanceCriteria?.trim() ? "kandryn" : null,
      priority,
      status: "open",
      parentId: parent?.id ?? null,
      plmUrl,
      plmStatus,
    })
    .returning();

  req.log.info({ workItemId: item.id, projectId: project.id, pushToPlm }, "Work item created");
  audit.outbound(req, project, "work_item.created", { type: "work_item", id: item.id }, { itemType, pushToPlm });
  if (pushToPlm) {
    audit.outbound(req, project, "work_item.pushed_to_plm", { type: "work_item", id: item.id }, { externalId });
  }
  res.status(201).json(item);
});

export default router;
