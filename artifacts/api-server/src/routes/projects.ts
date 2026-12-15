import { Router, type IRouter } from "express";
import { and, eq, isNull, inArray, or, sql } from "drizzle-orm";
import { db, projectsTable, repositoriesTable, tasksTable, runsTable } from "@workspace/db";
import { z } from "zod/v4";
import { listPlmProjects, validatePlmProject, PlmError, normalizeJiraDomain } from "../services/plmProjects.js";
import { getConfigs } from "../services/configService.js";
import { isCustomFieldId, pickCriteriaFields } from "../services/acceptanceCriteria.js";
import { syncProject } from "../services/syncService.js";
import { getProjectRepository } from "../services/repoResolver.js";
import { createPlmWorkItem } from "../services/plmWrite.js";
import * as audit from "../services/auditService.js";
import { ensureProfileRow } from "../services/uiStyleService.js";
import { isGraphifyConfigured, triggerRepoIndex } from "../services/graphifyService.js";
import { resolveGitCreds } from "../services/gitToken.js";
import {
  DEFAULT_SETUP_CHOICE,
  REPO_SETUP_CHOICES,
  needsDispatch,
  wantsIndex,
} from "../../../../shared/types/repoSetup.js";
import { canAdminister } from "../services/resourceAdmin.js";
import { ensureUserHasTeam } from "../services/teamService.js";
import { projectAccess, readableProjectCondition } from "../services/access.js";
import { projectCapabilities } from "../services/accessCore.js";

const router: IRouter = Router();

const activeActor = (req: { userId: string; teamId?: number | null; teamRole?: string | null }) => ({
  userId: req.userId,
  teamId: req.teamId ?? null,
  teamRole: req.teamRole ?? null,
});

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

  const actor = activeActor(req);
  res.json(
    projects.map((p) => ({
      ...p,
      // Same capabilities as the detail route; the list only offers projects
      // the caller may read, so being the creator is the whole decision here.
      capabilities: projectCapabilities(p, { isCreator: p.userId === req.userId }, actor),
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
  if (existing) {
    res.status(409).json({
      error: `A project is already connected to this ${
        plmProvider === "jira" ? "Jira" : "Azure DevOps"
      } project (${plmProjectKey}). Open the existing project or delete it first.`,
      existingProjectId: existing.id,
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

  // PLM binding: confirm the project is visible with the user's credentials.
  let plmName: string | undefined;
  try {
    const v = await validatePlmProject(req.userId, plmProvider, plmProjectKey, req.teamId ?? null);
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
      res.status(424).json({ error: err.message, code: err.code });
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
        const creds = await resolveGitCreds(req.userId);
        await triggerRepoIndex({
          repoUrl: adopted.url,
          githubToken: creds.githubToken ?? "",
          repoId: adopted.id,
          triggeredBy: req.userId,
          log: req.log,
        });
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
  try {
    const projects = await listPlmProjects(req.userId, provider, req.teamId ?? null);
    res.json(projects);
  } catch (err) {
    if (err instanceof PlmError) {
      res.status(424).json({ error: err.message, code: err.code });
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
    capabilities: projectCapabilities(access.project, access, activeActor(req)),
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
  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, params.data.id));
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  // The creator, or a team admin of the project's team, may update it (0017).
  if (
    project.userId !== req.userId &&
    !canAdminister(
      { userId: req.userId, teamId: req.teamId ?? null, teamRole: req.teamRole ?? null },
      { ownerUserId: project.userId, teamId: project.teamId },
    )
  ) {
    res.status(403).json({ error: "Only the project owner or a team admin can update this project." });
    return;
  }
  // Changing the repository: it must be one the caller owns. The binding is
  // adopted via repositories.project_id (0020); projects.repository_id is
  // deprecated and never written.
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
    const [repo] = await db
      .select({ id: repositoriesTable.id })
      .from(repositoriesTable)
      .where(and(eq(repositoriesTable.id, newRepositoryId), eq(repositoriesTable.userId, req.userId)));
    if (!repo) {
      res.status(400).json({ error: "Repository not found" });
      return;
    }
    await db
      .update(repositoriesTable)
      .set({ projectId: project.id })
      .where(and(eq(repositoriesTable.id, newRepositoryId), eq(repositoriesTable.userId, req.userId)));
  }
  const [proj] = await db
    .update(projectsTable)
    .set(setValues)
    .where(eq(projectsTable.id, project.id))
    .returning();

  // Audit a confidence-threshold change specifically (Phase Reporting §3.2) —
  // only when the PATCH actually touched it and the value moved, to avoid noise
  // from unrelated project edits (name/repo).
  if (confidenceThreshold != null) {
    const from = Number(project.confidenceThreshold);
    if (from !== confidenceThreshold) {
      audit.log({
        userId: req.userId,
        teamId: req.teamId ?? null,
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
        teamId: req.teamId ?? null,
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
      teamId: req.teamId ?? null,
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
  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, params.data.id));
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  // The creator, or a team admin of the project's team, may delete it (0017).
  if (
    project.userId !== req.userId &&
    !canAdminister(
      { userId: req.userId, teamId: req.teamId ?? null, teamRole: req.teamRole ?? null },
      { ownerUserId: project.userId, teamId: project.teamId },
    )
  ) {
    res.status(403).json({ error: "Only the project owner or a team admin can delete this project." });
    return;
  }
  // FK cascades delete the project's work items and runs; never touches the PLM.
  await db.delete(projectsTable).where(eq(projectsTable.id, project.id));
  audit.log({
    userId: req.userId,
    teamId: req.teamId ?? null,
    action: "project.deleted",
    entityType: "project",
    entityId: project.id,
    metadata: { name: project.name },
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
  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, params.data.id));
  if (
    !project ||
    (project.userId !== req.userId &&
      !canAdminister(
        { userId: req.userId, teamId: req.teamId ?? null, teamRole: req.teamRole ?? null },
        { ownerUserId: project.userId, teamId: project.teamId },
      ))
  ) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  if (project.plmProvider !== "jira") {
    res.status(400).json({ error: "Only a Jira project reads acceptance criteria from a custom field." });
    return;
  }
  const current = project.jiraAcFieldId ? { id: project.jiraAcFieldId, name: project.jiraAcFieldName ?? project.jiraAcFieldId } : null;
  const c = await getConfigs(req.userId, ["JIRA_DOMAIN", "JIRA_EMAIL", "JIRA_API_TOKEN"], project.teamId);
  if (!c.JIRA_DOMAIN || !c.JIRA_EMAIL || !c.JIRA_API_TOKEN) {
    res.status(424).json({ error: "Jira is not connected. Add your Jira credentials in Settings.", current });
    return;
  }
  const unreadable = "Kandryn could not read the field list from Jira. Check the Jira connection in Settings and try again.";
  try {
    const auth = `Basic ${Buffer.from(`${c.JIRA_EMAIL}:${c.JIRA_API_TOKEN}`).toString("base64")}`;
    const r = await fetch(`${normalizeJiraDomain(c.JIRA_DOMAIN)}/rest/api/3/field`, {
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
  const [proj] = await db
    .select({ id: projectsTable.id })
    .from(projectsTable)
    .where(and(eq(projectsTable.id, params.data.id), eq(projectsTable.userId, req.userId)));
  if (!proj) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  try {
    const summary = await syncProject(req.userId, params.data.id);
    audit.log({
      userId: req.userId,
      teamId: req.teamId ?? null,
      action: "project.synced",
      entityType: "project",
      entityId: params.data.id,
      metadata: { itemsSynced: summary.created + summary.updated, ...summary },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
    res.json(summary);
  } catch (err) {
    if (err instanceof PlmError) {
      res.status(err.code === "not_connected" ? 424 : 502).json({ error: err.message });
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
  res.json(items);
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
  const [project] = await db
    .select()
    .from(projectsTable)
    .where(and(eq(projectsTable.id, params.data.id), eq(projectsTable.userId, req.userId)));
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }

  const { itemType, title, description, acceptanceCriteria, parentId, priority, pushToPlm } = parsed.data;

  // Resolve the parent (must belong to the same project) for hierarchy linkage.
  let parent: typeof tasksTable.$inferSelect | undefined;
  if (parentId != null) {
    [parent] = await db
      .select()
      .from(tasksTable)
      .where(
        and(
          eq(tasksTable.id, parentId),
          eq(tasksTable.userId, req.userId),
          eq(tasksTable.projectId, project.id),
        ),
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
      const result = await createPlmWorkItem(
        req.userId,
        { plmProvider: project.plmProvider, plmProjectKey: project.plmProjectKey },
        { itemType, title, description, acceptanceCriteria, parentExternalId: parent?.externalId ?? null },
        req.teamId ?? null,
      );
      externalId = result.externalId;
      plmUrl = result.plmUrl;
      plmStatus = result.plmStatus;
      source = project.plmProvider;
    } catch (err) {
      if (err instanceof PlmError) {
        res.status(err.code === "not_connected" ? 424 : 502).json({ error: err.message });
        return;
      }
      throw err;
    }
  }

  // Mirror the item onto the project's repository (resolved via project_id, 0020).
  const ownedRepo = await getProjectRepository(project.id, req.userId);
  const [item] = await db
    .insert(tasksTable)
    .values({
      userId: req.userId,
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
  res.status(201).json(item);
});

export default router;
