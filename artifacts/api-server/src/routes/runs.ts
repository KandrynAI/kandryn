import { Router, type IRouter } from "express";
import { and, asc, desc, eq, gt, inArray, lte, or, sql } from "drizzle-orm";
import { db, runsTable, runEventsTable, tasksTable, suggestionsTable, projectsTable } from "@workspace/db";
import { z } from "zod/v4";
import { executeRun, commitFromSuggestion, reviseAndRegenerate, regenerateCurrentPlan, approvePlan, rejectPlan, RunError } from "../services/runService.js";
import { kandrynRunsToday, dailyRunCap } from "../services/modelKey.js";
import { credentialProjectForRun, loadCredentialProject, resolveProjectCredential } from "../services/projectCredentials.js";
import { loadRunPlanDTO } from "../services/planningService.js";
import { GitService } from "../services/gitService.js";
import { runVeriaReview, buildVeriaRemediationDraft, VeriaError } from "../services/veriaService.js";
import { AegisModelUnavailableError, carryForwardFindings, runAegisScan } from "../services/aegisService.js";
import {
  createAegisPlmTicket,
  ensureFindingTask,
  buildRemediationPrompt,
  getAegisIssueTypePref,
  resolveIssueType,
} from "../services/aegisPlmService.js";
import { postSecurityStatus } from "../services/securityStatus.js";
import { getProjectRepository, getRunRepository } from "../services/repoResolver.js";
import { overrideSecurityGate, listOverridesForRun, getOverridePolicy } from "../services/aegisOverrideService.js";
import { suggestionPrimaryFile, loadFilesForSuggestions, loadSuggestionFiles } from "../services/suggestionFiles.js";
import { syncProject } from "../services/syncService.js";
import type { PlmProvider } from "../services/plmWrite.js";
import type { AegisScanResult } from "../../../../shared/types/aegisResult.js";
import type { DiffHunk } from "../../../../shared/types/codeSuggestion.js";
import { gateSummary, normalizeAegisScan, originLabel, scanAgainRefusal } from "../../../../shared/types/aegisCounts.js";
import { runNarratia } from "../services/narratiaService.js";
import { pushAsMarkdown, pushToConfluence, pushToNotion } from "../services/narratiaPushService.js";
import type { RunbookTarget } from "../../../../shared/types/narratiaResult.js";
import * as audit from "../services/auditService.js";
import { evaluateGate, recordOverrideOutcome, type SequenceBlock } from "../services/sequenceGate.js";
import { sequenceOverridesTable } from "@workspace/db";
import { OVERRIDE_REASON_CATEGORIES } from "../../../../shared/types/sequence.js";
import { createRunEmitter } from "../services/runEvents.js";
import { runbookSectionCode } from "../services/runEventCore.js";
import {
  classifyAgentFailure,
  describeApplyReason,
  describePathRepair,
  type PathRepairCopy,
  describeFailure,
  forKeySource,
  publicRun,
  type FailureCode,
} from "../services/failureCopy.js";
import {
  claimReviewSql,
  claimRunbookSql,
  claimSecuritySql,
  NARRATIA_AGENT,
  REVIEW_CLAIM_STALE_MS,
  VERIA_AGENT,
  withAgentFailure,
} from "../services/postCommitClaim.js";
import { rowCount } from "../services/preview/detailClaim.js";
import { publicPreviewDetail, requestScreenMockup } from "../services/preview/mockupService.js";
import { publicBehaviorPreview, requestBehaviorTable } from "../services/preview/behaviorTableService.js";
import { splitCriteria } from "../services/preview/behaviorTableCore.js";
import { activeViewProjectIds, projectAccess, projectActorFor, runAccess, workItemAccess } from "../services/access.js";
import { cancelsRun, runCapabilities, runStarter } from "../services/accessCore.js";
import { requireRunWork, requireWorkItemWork } from "../services/projectWork.js";
import {
  busyMap,
  claimRunAction,
  displayName,
  recordRunAction,
  releaseRunAction,
  releaseRunActionAny,
} from "../services/runClaims.js";
import { runOverlaps, type OverlapView } from "../services/overlapService.js";
import { actionBusyFailure, runActiveFailure, runScheduledSoonFailure } from "../services/failureCopy.js";
import { SCHEDULED_ACTIVE_LEAD_MINUTES } from "../services/scheduledDispatchCore.js";
import { isBeingDeleted } from "../services/projectDelete.js";
import { namesFor } from "../services/reportPeople.js";
import { refuseMGeneration, refuseMGenerationForRun } from "../services/mGate.js";
import { mChangeViewFor } from "../services/mGen/mRunContext.js";
import { M_EARLY_ACCESS } from "../services/mGen/personChecks.js";
import { mStandardsRunbookLines, storedMStandards } from "../services/mGen/standardsChecks.js";
import { isMProfile, mStackLabel } from "../../../../shared/types/stack.js";
import { mConfidenceReason } from "../services/confidenceScore.js";
import type { MRunPackages } from "../../../../shared/types/mPackages.js";
import { mRunPackages } from "../services/mGen/runPackages.js";
import { canRunMGeneration } from "../services/edition.js";
import { mPackageRunbookLines } from "../services/mGen/packagesCore.js";
import { mIndexRefusal } from "../services/mGen/indexReady.js";

const router: IRouter = Router();

const IdParam = z.object({ id: z.coerce.number().int().positive() });
const WorkItemIdParam = z.object({ id: z.coerce.number().int().positive() });

const MAX_SCHEDULE_DAYS = 30;

/** POST /runs/:id/security. `again` replaces a finished scan ("Scan again", SEC-1). */
const SecurityScanBody = z.object({ again: z.boolean().optional() });
const MAX_PENDING_SCHEDULED = 20;

const CreateRunBody = z.object({
  refinePrompt: z.string().max(2000).optional(),
  autoCommit: z.boolean().optional().default(false),
  // ISO-8601 UTC instant; only present for scheduled runs.
  scheduledAt: z.string().datetime({ offset: true }).optional(),
  // Remediation re-run: links the new run to the source run whose review it
  // addresses. `triggerContext` is restricted to "remediation" from clients —
  // the other contexts are set server-side only.
  parentRunId: z.coerce.number().int().positive().optional(),
  triggerContext: z.enum(["remediation"]).optional(),
  // Sequence Guard (0038). Present only when the user has been shown the
  // run-order dialog and chose to go ahead regardless. Everything in it is
  // re-verified server-side; none of it is taken on trust.
  sequence: z
    .object({
      checkId: z.coerce.number().int().positive(),
      decision: z.literal("override"),
      reasonCategory: z.enum(OVERRIDE_REASON_CATEGORIES),
      reasonText: z.string().max(1000).optional(),
      acknowledgedFindingIds: z.array(z.string().max(32)).max(50),
      acknowledgedImpact: z.boolean(),
    })
    .optional(),
});

const CommitRunBody = z.object({
  suggestionId: z.coerce.number().int().positive(),
  commitMessage: z.string().min(1).max(500).optional(),
  // Commit a coherence-failed suggestion anyway (Phase 3). The UI sends this
  // only after the user confirms the failed-coherence warning.
  override: z.boolean().optional(),
});

const ListRunsQuery = z.object({
  projectId: z.coerce.number().int().positive().optional(),
  workItemId: z.coerce.number().int().positive().optional(),
  status: z
    .enum(["scheduled", "queued", "running", "awaiting_review", "held", "succeeded", "failed", "canceled"])
    .optional(),
  // Cap aligned with the endpoint's own default (200) for project-scoped
  // listing — capping an explicit limit lower than the default made a valid
  // request (e.g. the right-panel's limit=200) 400, which callers swallowed.
  limit: z.coerce.number().int().positive().max(200).optional(),
  trigger: z.string().optional(), // filters runs.trigger_context (e.g. "remediation")
  parentRunId: z.coerce.number().int().positive().optional(),
});

/** Timeline cursor (0044). `since_seq` is exclusive; 0 means "from the start". */
const RunEventsQuery = z.object({
  since_seq: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().positive().max(500).optional(),
});
const RUN_EVENTS_DEFAULT_LIMIT = 200;

// ---------------------------------------------------------------------------
// POST /work-items/:id/runs — create a run (inline or scheduled)
// ---------------------------------------------------------------------------
// No scheduledAt → run inline in this request, respond with the completed run
// + suggestions. With scheduledAt → persist a scheduled run, respond 202 with
// the run id; the cron dispatcher picks it up when due (spec §3.3).
router.post("/work-items/:id/runs", async (req, res): Promise<void> => {
  const params = WorkItemIdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid work item id" });
    return;
  }
  const parsed = CreateRunBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid submission" });
    return;
  }

  // Anyone who works on the item's project (TA-5): every member of a shared
  // project's workspace, or the creator of one that is not shared. Anyone
  // else is told the item does not exist.
  const work = await requireWorkItemWork(req.userId, res, params.data.id);
  if (!work) return;
  const workItem = work.item;
  const project = work.access.project;

  // One run at a time on an item (TA-5). Checked here so a busy item does not
  // open the run-order dialog, and again inside the transaction below, which
  // is the check that holds.
  const active = await activeRunOn(workItem.id);
  if (active) {
    const failure = await activeRunFailure(active);
    res.status(409).json({ error: failure.sentence, failure, activeRunId: active.id });
    return;
  }

  // Snapshot the project's repository onto the run so execution and commit act on
  // one fixed repo (0020). A project with no repo can't run. Bound repositories
  // carry the project creator's id (TA-3), so it is looked up by that.
  const runRepo = await getProjectRepository(project.id, project.userId);
  if (!runRepo) {
    res.status(400).json({ error: "No repository is connected to this project. Connect one on the board first." });
    return;
  }
  // M generation gate (M-1): no run on an M repository until M generation is on.
  if (await refuseMGeneration(res, project.id, runRepo.stackProfile, "generation")) return;

  const { refinePrompt, autoCommit, scheduledAt, parentRunId, triggerContext } = parsed.data;

  // An M run needs its routine index built (M-3c). A run starting now is
  // refused here; a scheduled one is checked again when it is dispatched.
  if (!scheduledAt && isMProfile(runRepo.stackProfile)) {
    const indexRefusal = await mIndexRefusal(runRepo);
    if (indexRefusal) {
      const failure = describeFailure(indexRefusal);
      res.status(409).json({ error: failure.sentence, failure });
      return;
    }
  }

  // A remediation link must point at a run in the same project (multi-tenancy).
  if (parentRunId != null) {
    const [parent] = await db
      .select({ id: runsTable.id })
      .from(runsTable)
      .where(and(eq(runsTable.id, parentRunId), eq(runsTable.projectId, project.id)));
    if (!parent) {
      res.status(404).json({ error: "Parent run not found." });
      return;
    }
  }

  // --- Schedule validation (before the gate, so a bad time fails fast) ------
  let when: Date | null = null;
  if (scheduledAt) {
    when = new Date(scheduledAt);
    const now = Date.now();
    if (when.getTime() <= now) {
      res.status(422).json({ error: "scheduledAt must be in the future." });
      return;
    }
    if (when.getTime() > now + MAX_SCHEDULE_DAYS * 24 * 60 * 60 * 1000) {
      res.status(422).json({ error: `scheduledAt cannot be more than ${MAX_SCHEDULE_DAYS} days out.` });
      return;
    }

    const [{ pending }] = await db
      .select({ pending: sql<number>`count(*)::int` })
      .from(runsTable)
      .where(and(eq(runsTable.runByUserId, req.userId), inArray(runsTable.status, ["scheduled", "queued"])));
    if (pending >= MAX_PENDING_SCHEDULED) {
      res.status(429).json({ error: `You already have ${MAX_PENDING_SCHEDULED} pending runs. Wait for some to finish.` });
      return;
    }
  }

  // --- Credentials -----------------------------------------------------------
  // Generation never pre-checked a key: it started, both agents failed at the
  // provider, and the run ended "No agent produced a suggestion" with no clue
  // what to do. Refusing here means the run dialog shows the remedy and no
  // empty run row is created. The in-run failure path stays as a backstop for
  // a key that is revoked between this check and the call.
  //
  // Resolved from the PROJECT (TA-3): a shared project spends its workspace's
  // connections and nothing else, whoever starts the run.
  const credProject = await loadCredentialProject(project.id);
  if (!credProject) {
    res.status(404).json({ error: "Work item not found" });
    return;
  }
  const runKeys = await resolveProjectCredential(credProject, { kind: "model" }, { userId: req.userId });
  if (runKeys.refusal) {
    res.status(424).json({ error: runKeys.refusal.sentence, failure: runKeys.refusal });
    return;
  }
  const runGit = await resolveProjectCredential(
    credProject,
    { kind: "repository", provider: runRepo.provider },
    { userId: req.userId },
  );
  if (runGit.refusal) {
    res.status(424).json({ error: runGit.refusal.sentence, failure: runGit.refusal });
    return;
  }

  // Kandryn-funded runs spend the platform's money, so the brake exists from
  // the start even though it is off by default (KANDRYN_AGENTS_DAILY_RUN_CAP).
  // Counted against the project's workspace, the one that chose to spend it.
  if (runKeys.source === "kandryn") {
    const used = await kandrynRunsToday(req.userId, credProject.teamId);
    const cap = dailyRunCap();
    if (used != null && cap > 0 && used >= cap) {
      res.status(429).json({
        error: "You have reached today's limit for runs on Kandryn Agents. Add your own credentials in Settings, or try again tomorrow.",
      });
      return;
    }
  }

  // --- Run-order gate (Sequence Guard, 0038) --------------------------------
  // An Aegis remediation is exempt: it exists to fix something already on the
  // default branch, so making it wait behind the ordinary queue would leave a
  // live security finding unfixed for the sake of tidiness.
  const sequenceExempt = triggerContext === "remediation";
  const gate = sequenceExempt
    ? ({ outcome: "proceed" } as const)
    : await evaluateGate({
        workItemId: workItem.id,
        actor: { userId: req.userId, teamId: req.teamId ?? null, teamRole: req.teamRole ?? null },
        sequence: parsed.data.sequence as SequenceBlock | undefined,
        scheduledAt: when,
        ipAddress: audit.getIp(req),
        userAgent: req.headers["user-agent"],
      });

  if (gate.outcome === "reject") {
    res.status(gate.status).json({ error: gate.message, code: gate.code, check: gate.check });
    return;
  }

  const scheduled = when !== null;

  // The run and the decision that authorises it are written together. The
  // decision is a record, not a log: if it cannot be stored, the run it would
  // have authorised must not start.
  //
  // The item row is locked first and the active-run check repeated under the
  // lock, so of two people starting a run on one item at once, one run is
  // created and the other request is told who started it (TA-5).
  const created_ = await db.transaction(async (tx) => {
    // The project row first, under a share lock (TA-8): a delete marks the row
    // under an update lock, so either this sees the mark and stops, or the run
    // is committed before the delete checks for runs in flight. Project before
    // item, the order the delete's cascade takes, so the two cannot deadlock.
    const [owning] = await tx
      .select({ deletingAt: projectsTable.deletingAt })
      .from(projectsTable)
      .where(eq(projectsTable.id, workItem.projectId!))
      .for("share");
    if (!owning || isBeingDeleted(owning.deletingAt)) return { deleting: true as const, busy: null, run: null, overrideId: null };
    await tx.select({ id: tasksTable.id }).from(tasksTable).where(eq(tasksTable.id, workItem.id)).for("update");
    const [busy] = await tx
      .select()
      .from(runsTable)
      .where(activeOnItem(workItem.id))
      .limit(1);
    if (busy) return { busy, run: null, overrideId: null };
    const [created] = await tx
      .insert(runsTable)
      .values({
        userId: req.userId,
        projectId: workItem.projectId!,
        workItemId: workItem.id,
        repositoryId: runRepo.id,
        status: scheduled ? "scheduled" : "queued",
        trigger: scheduled ? "scheduled" : "manual",
        refinePrompt: refinePrompt ?? null,
        autoCommit,
        scheduledAt: when,
        runByUserId: req.userId,
        // Whose credentials this run will spend. Recorded at creation so cost
        // reporting can separate Kandryn-funded work later, and so a change of
        // preference mid-flight cannot rewrite history. The source only.
        agentKeySource: runKeys.source,
        // The git token this run will commit with, resolved and stamped beside
        // the model source. Both are the source only, never a credential.
        githubSource: runGit.source,
        parentRunId: parentRunId ?? null,
        triggerContext: triggerContext ?? null,
      })
      .returning();

    if (gate.outcome !== "override") return { run: created, overrideId: null as number | null };

    // scheduledAt is held on the draft as an ISO string because that is the
    // form the record hash covers; the column wants a Date, so it is supplied
    // separately rather than spread.
    const { scheduledAt: _hashedScheduledAt, ...draft } = gate.override;
    const [ov] = await tx
      .insert(sequenceOverridesTable)
      .values({
        ...draft,
        workItemId: workItem.id,
        projectId: workItem.projectId,
        runId: created.id,
        checkId: gate.check.checkId,
        scheduledAt: when,
      })
      .returning({ id: sequenceOverridesTable.id });
    return { run: created, overrideId: ov.id };
  });
  if ("deleting" in created_) {
    res.status(409).json({ error: describeFailure("project_deleting").sentence, failure: describeFailure("project_deleting") });
    return;
  }
  if (created_.busy) {
    const failure = await activeRunFailure(created_.busy);
    res.status(409).json({ error: failure.sentence, failure, activeRunId: created_.busy.id });
    return;
  }
  const { run, overrideId } = created_;
  if (!run) throw new Error("run insert returned no row");

  req.log.info(
    { runId: run.id, workItemId: workItem.id, scheduled, overrideId },
    scheduled ? "Run scheduled" : "Run started inline",
  );
  audit.log({
    userId: req.userId,
    teamId: project.teamId ?? null,
    action: scheduled ? "run.scheduled" : "run.triggered",
    entityType: "run",
    entityId: run.id,
    metadata: {
      workItemId: workItem.id,
      trigger: "manual",
      scheduledAt: when?.toISOString() ?? null,
      hasRefinePrompt: Boolean(refinePrompt),
      ...(sequenceExempt ? { sequenceExempt: "aegis_remediation" } : {}),
    },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });

  if (gate.outcome === "override" && overrideId != null) {
    audit.log({
      userId: req.userId,
      teamId: project.teamId ?? null,
      action: "sequence.override_confirmed",
      entityType: "run",
      entityId: run.id,
      metadata: {
        overrideId,
        runId: run.id,
        workItemId: workItem.id,
        findingIds: gate.check.findings.map((f) => f.id),
        verdict: gate.check.verdict,
        reasonCategory: gate.override.reasonCategory,
        impactSource: gate.impact.source,
      },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
  }

  // Both paths answer 202 with the run row. A scheduled run waits for the
  // dispatcher; a manual one waits for the client's own POST /runs/:id/execute,
  // which it fires without awaiting so it can open the timeline at once.
  //
  // This used to `await executeRun(run.id)` here and answer 201 with the
  // finished run and its suggestions. The response was therefore held for the
  // length of the whole run, and the client — which only learns the run id from
  // this body — could not reach the run page until there was nothing left to
  // watch. Every validation, the Sequence Guard gate, the pending-run cap and
  // the transaction still happen before this response, so the dialog surfaces
  // the same refusals it always did.
  res.status(202).json(publicRun(run));
});

/**
 * A run counts as active on its item while it is queued or running (TA-5),
 * and a scheduled run from 15 minutes before its time
 * (SCHEDULED_ACTIVE_LEAD_MINUTES), so nobody starts a run that the
 * dispatcher would then have to hold.
 */
function activeOnItem(workItemId: number) {
  return and(
    eq(runsTable.workItemId, workItemId),
    or(
      inArray(runsTable.status, ["queued", "running"]),
      and(
        eq(runsTable.status, "scheduled"),
        lte(runsTable.scheduledAt, sql`now() + make_interval(mins => ${SCHEDULED_ACTIVE_LEAD_MINUTES})`),
      ),
    ),
  );
}

/** The active run on an item, if any. */
async function activeRunOn(workItemId: number): Promise<typeof runsTable.$inferSelect | null> {
  const [run] = await db.select().from(runsTable).where(activeOnItem(workItemId)).limit(1);
  return run ?? null;
}

/** The refusal for an active run: running now, or scheduled to start soon. */
async function activeRunFailure(run: typeof runsTable.$inferSelect) {
  const name = await displayName(runStarter(run));
  return run.status === "scheduled" ? runScheduledSoonFailure(name) : runActiveFailure(name);
}

/** A refused claim, answered in failureCopy's words with the holder's name. */
async function sendBusy(res: import("express").Response, userId: string): Promise<void> {
  const failure = actionBusyFailure(await displayName(userId));
  res.status(409).json({ error: failure.sentence, failure });
}

// ---------------------------------------------------------------------------
// GET /runs — list runs (optionally filtered by project / status)
// ---------------------------------------------------------------------------
router.get("/runs", async (req, res): Promise<void> => {
  const query = ListRunsQuery.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: query.error.issues[0]?.message ?? "Invalid query" });
    return;
  }
  // Scoped to a project, a work item or a parent run, the list is that
  // project's runs, whoever started them, behind the shared check (TA-1).
  // Unscoped, it is the caller's own history, as before.
  const conds = [];
  if (query.data.projectId != null) {
    if (!(await projectAccess(req.userId, query.data.projectId))) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    conds.push(eq(runsTable.projectId, query.data.projectId));
  } else if (query.data.workItemId != null) {
    if (!(await workItemAccess(req.userId, query.data.workItemId))) {
      res.json([]);
      return;
    }
  } else if (query.data.parentRunId != null) {
    if (!(await runAccess(req.userId, query.data.parentRunId))) {
      res.json([]);
      return;
    }
  } else {
    // The caller's own runs, in their active workspace's view (TA-8).
    conds.push(eq(runsTable.userId, req.userId));
    const view = await activeViewProjectIds(req.userId, req.teamId ?? null);
    if (view.length === 0) {
      res.json([]);
      return;
    }
    conds.push(inArray(runsTable.projectId, view));
  }
  if (query.data.workItemId != null) conds.push(eq(runsTable.workItemId, query.data.workItemId));
  if (query.data.status) conds.push(eq(runsTable.status, query.data.status));
  if (query.data.trigger) conds.push(eq(runsTable.triggerContext, query.data.trigger));
  if (query.data.parentRunId != null) conds.push(eq(runsTable.parentRunId, query.data.parentRunId));

  // An explicit ?limit wins (capped at 50 by the schema); otherwise a per-item
  // lookup wants a short recent history and the broad list keeps 200.
  const limit = query.data.limit ?? (query.data.workItemId != null ? 10 : 200);
  const runs = await db
    .select()
    .from(runsTable)
    .where(and(...conds))
    .orderBy(desc(runsTable.createdAt))
    .limit(limit);
  // Who started each run, by display name (TA-8). The user ids stay as the
  // handle the page compares with the viewer (cancel), never drawn.
  const names = await namesFor(runs.map((r) => runStarter(r)));
  res.json(runs.map((r) => ({ ...publicRun(r), startedByName: names.get(runStarter(r)) ?? "Another member" })));
});

// ---------------------------------------------------------------------------
// GET /runs/:id — a run with its suggestions
// ---------------------------------------------------------------------------
router.get("/runs/:id", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  // The shared check on the run's project (TA-1): a member of a shared
  // project's workspace, or the creator of one that is not shared. Anyone
  // else is told the run does not exist.
  const found = await runAccess(req.userId, params.data.id);
  if (!found) {
    res.status(404).json({ error: "Run not found" });
    return;
  }
  const { run, access } = found;
  // Only the current revision's suggestions (superseded ones from an earlier
  // plan revision are retained but not shown — Phase 2 PR3).
  const suggestions = await db
    .select()
    .from(suggestionsTable)
    .where(and(eq(suggestionsTable.runId, run.id), eq(suggestionsTable.superseded, false)))
    .orderBy(desc(suggestionsTable.score), asc(suggestionsTable.id));

  // Minimal work-item summary so the client can gate PLM actions (e.g. pushing
  // test cases) on the item's real PLM-link state instead of assuming it.
  const [item] = await db
    .select({ userId: tasksTable.userId, externalId: tasksTable.externalId, source: tasksTable.source, acceptanceCriteria: tasksTable.acceptanceCriteria })
    .from(tasksTable)
    .where(eq(tasksTable.id, run.workItemId));
  // Whether the item has acceptance criteria, as the behavior table numbers
  // them, so the card can say so before a table is prepared. Never the text.
  const workItem = item
    ? { externalId: item.externalId, source: item.source, hasAcceptanceCriteria: splitCriteria(item.acceptanceCriteria).criteria.length > 0 }
    : undefined;

  const detailFiles = await loadFilesForSuggestions(suggestions.map((s) => s.id));
  const plan = await loadRunPlanDTO(run.id);
  // M runs (M-3a): the person checks, the needed list and the notes for each
  // suggestion, from what the server stored. Null for every other language.
  const mProfile = (await getRunRepository(run))?.stackProfile;
  const mRepo = isMProfile(mProfile);
  const mViews = new Map(
    mRepo
      ? await Promise.all(
          suggestions.map(async (s) => [s.id, await mChangeViewFor(run.projectId, s.mNeeded, detailFiles[s.id] ?? [])] as const),
        )
      : [],
  );
  // M-3d: which packages the plan and each candidate touch, from the routine
  // index. Only where M generation is on for the project's workspace; a
  // failure leaves the page without the lines.
  let mPackages: MRunPackages | null = null;
  if (mRepo && (await canRunMGeneration(run.projectId))) {
    try {
      mPackages = await mRunPackages(run);
    } catch (err) {
      req.log.warn({ err, runId: run.id }, "Reading the M packages failed");
    }
  }
  // Other runs on the same repository that name the same files (information
  // only, never a gate). A failure leaves the page as it was.
  let overlaps: OverlapView[] = [];
  try {
    overlaps = await runOverlaps(req.userId, run);
  } catch (err) {
    req.log.warn({ err, runId: run.id }, "Run file overlap check failed");
  }
  res.json({
    run: {
      ...publicRun(run),
      // M (M-3e): "VistA · M" or "M", also for runs stored before the fix
      // with the detector's "unknown" fields in their stack line.
      ...(mRepo ? { stackDesc: mStackLabel(mProfile) } : {}),
      // Who approved a parked plan, by display name (TA-8).
      approvedByName: run.approvedByUserId ? await displayName(run.approvedByUserId) : null,
    },
    suggestions: suggestions.map((s) => ({
      ...s,
      files: withApplyReasonCopy(detailFiles[s.id] ?? []),
      // A suggestion that was produced but did not apply cleanly carries the
      // same fixed copy an agent failure does, so its tab can say why.
      applyFailure:
        mRepo && (detailFiles[s.id] ?? []).length === 0
          ? null
          : suggestionApplies(detailFiles[s.id] ?? []) ? null : describeFailure("did_not_apply"),
      // M (M-3c): the agent (or the planner) proposed no routine change; its
      // reason is `explanation` and what is needed is `mView.needed`.
      mDeclined: mRepo && (detailFiles[s.id] ?? []).length === 0,
      // Who declined: the planner's row carries no model, an agent's does.
      mDeclinedBy: mRepo && (detailFiles[s.id] ?? []).length === 0 ? (s.model == null ? "planner" : "agent") : null,
      // M (M-3c): a change ranking never scored is never committed.
      // A change that did not apply was never a candidate for scoring (M-3e).
      mNotScored:
        mRepo && (detailFiles[s.id] ?? []).length > 0 && s.score == null && suggestionApplies(detailFiles[s.id] ?? [])
          ? describeFailure("m_not_scored")
          : null,
      // The change preview (PV-1) is stored jsonb, so it is validated on the
      // way out as well as on the way in: a row written by another version, or
      // edited by hand, must not be able to break the run page.
      // A screen mockup's failure is served as the fixed sentence and action,
      // and a drawing claim that went stale reads as timed out. The behavior
      // table is served the same way.
      preview: publicBehaviorPreview(publicPreviewDetail(safePreview(s.preview))),
      previewStatus: safePreviewStatus(s.previewStatus),
      mView: mViews.get(s.id) ?? null,
      // M-3d: packages this candidate changed that the plan did not name.
      mStrays: mPackages?.strays[s.id] ?? null,
    })),
    // The one neutral line every M run carries (M-3a).
    // M-4: the run's new fatal and new standard findings (counts only), as
    // stored for the measurement harness; null before any were recorded.
    // M-3c: `noChange` when the run finished with no code change proposed.
    mRun: mRepo
      ? {
          earlyAccess: M_EARLY_ACCESS,
          // M-3c: the screen mockup and behavior table are refused for M
          // before any model call; the page shows this instead of a button.
          previewUnavailable: describeFailure("m_action_unavailable"),
          standards: storedMStandards(run.contextManifest),
          // M-3d: null where M generation is off or the read failed.
          packages: mPackages
            ? { ...mPackages, unavailable: mPackages.status === "no_index" ? describeFailure("m_packages_unknown") : null }
            : null,
          packageStray: mPackages ? describeFailure("m_package_outside_plan") : null,
          noChange:
            run.status === "succeeded" &&
            suggestions.some((s) => (detailFiles[s.id] ?? []).length === 0) &&
            !suggestions.some((s) => (detailFiles[s.id] ?? []).length > 0 && suggestionApplies(detailFiles[s.id] ?? []))
              ? describeFailure("m_declined")
              : null,
        }
      : null,
    workItem: workItem ?? null,
    // M (M-3e): the review reason is a plain sentence, never raw scores.
    plan: plan && mRepo ? { ...plan, confidenceReason: mConfidenceReason(plan.confidenceSignals) } : plan,
    // What the server will accept from this caller on this run, from the same
    // rules the run routes enforce, so the page shows no button it would refuse.
    // The caller's role is the one in this project's workspace (projectActorFor).
    capabilities: runCapabilities(
      run,
      { teamId: access.project.teamId, requireSecondApprover: access.project.requireSecondApprover },
      await projectActorFor(req.userId, access),
      access,
    ),
    // Who is doing what on this run right now (TA-5), by display name only,
    // so the page can disable a button another person is already pressing.
    busy: await busyMap(run.id, req.userId),
    startedBy: await displayName(runStarter(run)),
    overlaps,
  });
});

/**
 * Each file with the fixed sentence and action for why it did not apply
 * (0058), from `apply_reason`. Null for an applied file, a row from before
 * 0058 and an `other` reason: the page keeps its generic wording for those.
 */
function withApplyReasonCopy<T extends { applyReason: string | null; applyDetail?: unknown }>(
  files: T[],
): Array<T & { applyReasonCopy: ReturnType<typeof describeApplyReason>; pathRepairCopy: PathRepairCopy }> {
  return files.map((f) => ({
    ...f,
    applyReasonCopy: describeApplyReason(f.applyReason, f.applyDetail),
    pathRepairCopy: describePathRepair(f.applyDetail, f.applyReason),
  }));
}

/** Same rule as the app's `isValid`: committable only when every file applied. */
function suggestionApplies(files: Array<{ applyStatus: string | null }>): boolean {
  return files.length > 0 && files.every((f) => f.applyStatus === "applied");
}

/**
 * `suggestions.preview` as it must look to reach a browser (PV-1).
 *
 * Deliberately loose on the parts later PRs own (`detail` is `unknown`) and
 * strict on the parts the card reads. A row that does not parse is served as
 * null, which renders no card — never a half-read preview.
 */
const PreviewOut = z.object({
  version: z.literal(1),
  generatedAt: z.string(),
  kinds: z.array(
    z.object({
      kind: z.enum(["behavior", "api", "database", "ui", "query", "integration", "config"]),
      files: z.array(
        z.object({
          path: z.string(),
          op: z.enum(["create", "edit", "delete"]),
          rule: z.string(),
          weak: z.boolean().optional(),
        }),
      ),
      detail: z.unknown().nullish(),
    }),
  ),
  ignored: z.array(z.object({ path: z.string(), reason: z.string() })),
  unclassified: z.array(z.string()),
  failure: z.object({ code: z.string(), message: z.string() }).optional(),
});

function safePreview(value: unknown): z.infer<typeof PreviewOut> | null {
  if (value == null) return null;
  const parsed = PreviewOut.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const PREVIEW_STATUSES = ["not_applicable", "preparing", "ready", "partial", "failed"] as const;

/** `preview_status` is free text in the database, so it is checked on the way out too. */
function safePreviewStatus(value: unknown): (typeof PREVIEW_STATUSES)[number] | null {
  return typeof value === "string" && (PREVIEW_STATUSES as readonly string[]).includes(value)
    ? (value as (typeof PREVIEW_STATUSES)[number])
    : null;
}

// ---------------------------------------------------------------------------
// GET /runs/:id/events — the live run timeline (0044)
//
// Polled with `?since_seq=N` while a run is active, and read once with
// since_seq=0 to replay a finished one. Authorized exactly like GET /runs/:id:
// the shared check on the run's project (TA-1), else 404. `run_events` carries
// its own `user_id`, but the run's rule is the one that decides — a second
// source of truth here could disagree with it.
// ---------------------------------------------------------------------------
router.get("/runs/:id/events", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  const query = RunEventsQuery.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: query.error.issues[0]?.message ?? "Invalid query" });
    return;
  }

  const found = await runAccess(req.userId, params.data.id);
  if (!found) {
    res.status(404).json({ error: "Run not found" });
    return;
  }
  const { run } = found;

  const sinceSeq = query.data.since_seq ?? 0;
  const limit = query.data.limit ?? RUN_EVENTS_DEFAULT_LIMIT;
  const rows = await db
    .select()
    .from(runEventsTable)
    .where(and(eq(runEventsTable.runId, run.id), gt(runEventsTable.seq, sinceSeq)))
    // One more than asked for, so `hasMore` is answered without a count query.
    .limit(limit + 1)
    .orderBy(asc(runEventsTable.seq));

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  res.json({
    events: page.map((r) => ({
      id: r.id,
      seq: Number(r.seq),
      agent: r.agent,
      type: r.type,
      status: r.status,
      summary: r.summary,
      data: r.data,
      createdAt: r.createdAt,
      durationMs: r.durationMs,
    })),
    // The cursor to send next. Unchanged from `since_seq` on an empty page, so
    // a poll that finds nothing does not move it.
    nextSeq: page.length > 0 ? Number(page[page.length - 1].seq) : sinceSeq,
    hasMore,
    // The run's state travels with the page so a poller can stop without a
    // second request.
    runStatus: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
  });
});

// ---------------------------------------------------------------------------
// Starting a queued run inside the request that asks for it.
//
// The claim is a conditional UPDATE: of any number of requests asking to start
// the same queued run (a double-click, two tabs, an approval and an older
// browser's follow-up), one moves it to `running` and does the work; the rest
// find it no longer queued and do nothing. Shared by /execute, by approving a
// parked plan and by /plan/regenerate and editing a plan, so a run is started
// by exactly one of them.
// ---------------------------------------------------------------------------

/** Claim a queued run and execute it here. False when it was not queued (someone else started it). */
async function startQueuedRun(runId: number): Promise<boolean> {
  const claimed = await db
    .update(runsTable)
    .set({ status: "running", startedAt: new Date() })
    .where(and(eq(runsTable.id, runId), eq(runsTable.status, "queued")))
    .returning({ approvedByUserId: runsTable.approvedByUserId });
  if (claimed.length === 0) return false;
  // An approved run resumes its parked plan: generate against exactly what the
  // human approved, without re-planning and without re-entering the gate it just
  // came out of. `approvedByUserId` is set only by a plan decision, and nothing
  // returns a run to `queued` afterwards, so it cannot mis-fire on a fresh run.
  await executeRun(runId, { reusePlan: claimed[0].approvedByUserId != null });
  return true;
}

/**
 * Claim a queued regeneration (a revised plan) and run it here, then release
 * the regeneration claim the edit took (TA-5). `started` is false when it was
 * not queued: whoever started it releases the claim.
 */
async function startQueuedRegeneration(runId: number): Promise<{ started: boolean; error?: RunError }> {
  const claimed = await db
    .update(runsTable)
    .set({ status: "running", startedAt: new Date() })
    .where(and(eq(runsTable.id, runId), eq(runsTable.status, "queued")))
    .returning({ id: runsTable.id });
  if (claimed.length === 0) return { started: false };
  try {
    await regenerateCurrentPlan(runId);
    return { started: true };
  } catch (err) {
    if (err instanceof RunError) {
      // The claim already moved the row to `running`; end it so the run does
      // not sit there until the stuck sweep reaps it.
      await db
        .update(runsTable)
        .set({ status: "failed", finishedAt: new Date(), error: err.message })
        .where(eq(runsTable.id, runId));
      return { started: true, error: err };
    }
    throw err;
  } finally {
    await releaseRunActionAny(runId, "regenerate");
  }
}

// ---------------------------------------------------------------------------
// POST /runs/:id/execute — execute a queued run
//
// A manual run used to be awaited inside POST /work-items/:id/runs, which held
// the response for the whole run (minutes) and meant the client only reached
// the run page once there was nothing left to watch. The creating request now
// answers 202 with the run row and the client calls this without awaiting it,
// so it can navigate to the timeline immediately.
//
// The claim is a conditional UPDATE: a double-click, a retry or two tabs
// produce one execution and one 202, not two runs over the same work item.
// ---------------------------------------------------------------------------
router.post("/runs/:id/execute", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  const runId = params.data.id;

  // Anyone who works on the run's project (TA-5). This is also what lets the
  // second approver start a plan they approved: owner-only, their client's
  // start call was refused and the approved run sat in `queued`.
  const found = await requireRunWork(req.userId, res, runId);
  if (!found) return;
  // M generation gate (M-1): before anything that could reach a model.
  if (await refuseMGenerationForRun(res, found.run, "generation")) return;
  const { run } = found;

  if (!(await startQueuedRun(runId))) {
    // Already running, already finished, scheduled, parked or canceled. Not an
    // error: the caller wanted it executed and it is being, or has been.
    res.status(202).json({ status: run.status });
    return;
  }

  const [finished] = await db.select().from(runsTable).where(eq(runsTable.id, runId));
  const suggestions = await db
    .select()
    .from(suggestionsTable)
    .where(and(eq(suggestionsTable.runId, runId), eq(suggestionsTable.superseded, false)))
    .orderBy(desc(suggestionsTable.score), asc(suggestionsTable.id));
  const files = await loadFilesForSuggestions(suggestions.map((s) => s.id));
  res.status(200).json({
    run: publicRun(finished),
    suggestions: suggestions.map((s) => ({ ...s, files: withApplyReasonCopy(files[s.id] ?? []) })),
  });
});

// ---------------------------------------------------------------------------
// GET /runs/:id/tree — repository path list, for plan-edit autocomplete (§3.2)
// ---------------------------------------------------------------------------
router.get("/runs/:id/tree", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  // Calls the repository host, so TA-1 kept it the run owner's. It is the
  // file list for editing a plan, which anyone who works on the project may
  // now do (TA-5), with the project's own repository connection.
  const found = await requireRunWork(req.userId, res, params.data.id);
  if (!found) return;
  const { run } = found;
  const repo = await getRunRepository(run);
  if (!repo?.url) {
    res.json({ paths: [] });
    return;
  }
  const creds = await resolveProjectCredential(
    await credentialProjectForRun(run),
    { kind: "repository", provider: repo.provider },
    { userId: req.userId },
  );
  if (creds.refusal) {
    res.status(424).json({ error: creds.refusal.sentence, failure: creds.refusal });
    return;
  }
  const git = await GitService.forRepo(repo.id, creds);
  const paths = await git.fetchFilePaths();
  res.json({ paths });
});

// ---------------------------------------------------------------------------
// POST /runs/:id/plan/revise — apply plan edits → new revision → regenerate (§3.2)
// ---------------------------------------------------------------------------
const RevisePlanBody = z.object({
  files: z
    .array(
      z.object({
        op: z.enum(["create", "edit", "delete"]),
        path: z.string().min(1),
        rationale: z.string().min(1),
        symbols: z.array(z.string()).optional(),
        addedByUser: z.boolean().optional(),
        addedSource: z.enum(["autocomplete", "manual"]).optional(),
      }),
    )
    .min(1),
});
router.post("/runs/:id/plan/revise", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  const body = RevisePlanBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "A plan needs at least one file, each with a path and rationale." });
    return;
  }
  const found = await requireRunWork(req.userId, res, params.data.id);
  if (!found) return;
  // M generation gate (M-1): before anything that could reach a model.
  if (await refuseMGenerationForRun(res, found.run, "generation")) return;
  const teamId = found.access.project.teamId ?? null;
  try {
    const result = await reviseAndRegenerate(
      params.data.id,
      { userId: req.userId, teamId: req.teamId ?? null, teamRole: req.teamRole ?? null },
      body.data.files,
      { teamId, ipAddress: audit.getIp(req) },
    );
    // Editing a parked plan is the decision to go ahead with it (TA-5), so it
    // is recorded as one, with the same segregation-of-duties facts.
    if (result.approved) {
      audit.log({
        userId: req.userId,
        teamId,
        action: "run.plan_approved",
        entityType: "run",
        entityId: params.data.id,
        metadata: {
          triggeredBy: result.approved.triggeredBy,
          approvedBy: req.userId,
          secondApprover: result.approved.secondApproverRequired,
          distinct: result.approved.triggeredBy !== req.userId,
          via: "edit",
        },
        ipAddress: audit.getIp(req),
        userAgent: req.headers["user-agent"],
      });
    }
    // The edit starts the regeneration itself, inside this request (run
    // safety 2, item a): a browser closed after saving no longer leaves the
    // run queued for a second request that never comes. An older browser's
    // follow-up /plan/regenerate finds it running and does nothing.
    const regen = await startQueuedRegeneration(params.data.id);
    if (regen.error) {
      res.status(regen.error.status).json({ error: regen.error.message, planId: result.planId, revision: result.revision });
      return;
    }
    if (!regen.started) {
      res.status(202).json({ planId: result.planId, revision: result.revision });
      return;
    }
    const [after] = await db.select({ status: runsTable.status }).from(runsTable).where(eq(runsTable.id, params.data.id));
    res.status(200).json({ planId: result.planId, revision: result.revision, status: after?.status });
  } catch (err) {
    if (err instanceof RunError) {
      res.status(err.status).json({ error: err.message, ...(err.failure ? { failure: err.failure } : {}) });
      return;
    }
    throw err;
  }
});

// ---------------------------------------------------------------------------
// POST /runs/:id/plan/regenerate — run the regeneration /plan/revise queued
//
// /plan/revise now starts the regeneration itself (run safety 2), so the
// current app no longer calls this. It stays for a browser still running the
// older app, which follows a revise with this call: the claim is conditional,
// so it finds the run already started and does nothing.
// ---------------------------------------------------------------------------
router.post("/runs/:id/plan/regenerate", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  const runId = params.data.id;

  // Anyone who works on the run's project, matching /execute (TA-5).
  const found = await requireRunWork(req.userId, res, runId);
  if (!found) return;
  // M generation gate (M-1): before anything that could reach a model.
  if (await refuseMGenerationForRun(res, found.run, "generation")) return;
  const { run } = found;

  const regen = await startQueuedRegeneration(runId);
  if (!regen.started) {
    res.status(202).json({ status: run.status });
    return;
  }
  if (regen.error) {
    res.status(regen.error.status).json({ error: regen.error.message });
    return;
  }

  const [finished] = await db.select({ status: runsTable.status }).from(runsTable).where(eq(runsTable.id, runId));
  res.status(200).json({ status: finished.status });
});

// ---------------------------------------------------------------------------
// Confidence-gate exits (Phase 4). A run parked in awaiting_review has three
// exits: approve (generate as-is), edit-then-approve (reuse /plan/revise), and
// reject (end the run, no suggestions).
// ---------------------------------------------------------------------------
router.post("/runs/:id/plan/approve", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  // Outsiders are told the run does not exist (TA-5); who may decide is the
  // plan rule in runService, second approver included.
  const found = await requireRunWork(req.userId, res, params.data.id);
  if (!found) return;
  // M generation gate (M-1): before anything that could reach a model.
  if (await refuseMGenerationForRun(res, found.run, "generation")) return;
  try {
    const result = await approvePlan(params.data.id, {
      userId: req.userId!,
      teamId: req.teamId ?? null,
      teamRole: req.teamRole ?? null,
    });
    audit.log({
      userId: req.userId!,
      teamId: found.access.project.teamId ?? null,
      action: "run.plan_approved",
      entityType: "run",
      entityId: params.data.id,
      // Segregation-of-duties fact: who triggered vs. who approved, and whether
      // the second-approver rule was in force for this run.
      metadata: {
        triggeredBy: result.triggeredBy,
        approvedBy: result.approvedBy,
        secondApprover: result.secondApproverRequired,
        distinct: result.triggeredBy != null && result.triggeredBy !== result.approvedBy,
      },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
  } catch (err) {
    if (err instanceof RunError) {
      res.status(err.status).json({ error: err.message, ...(err.failure ? { failure: err.failure } : {}) });
      return;
    }
    throw err;
  }
  // Approval is the instruction to proceed, so the server starts the run here,
  // in the request that recorded it (run safety 2, item a). The browser used
  // to send a second request for the start, and a tab closed in between left
  // the run queued until the dispatcher released it ten minutes later. The
  // claim is conditional, so a second approval (refused above) or an older
  // browser's follow-up /execute cannot start it again. If this invocation
  // dies between the decision and the claim, the dispatcher's release of
  // decided runs nobody started is still the backstop.
  if (!(await startQueuedRun(params.data.id))) {
    res.status(202).json({ status: "generating" });
    return;
  }
  const [after] = await db.select({ status: runsTable.status }).from(runsTable).where(eq(runsTable.id, params.data.id));
  res.status(200).json({ status: after?.status });
});

router.post("/runs/:id/plan/reject", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  const found = await requireRunWork(req.userId, res, params.data.id);
  if (!found) return;
  try {
    await rejectPlan(params.data.id, {
      userId: req.userId!,
      teamId: req.teamId ?? null,
      teamRole: req.teamRole ?? null,
    });
    audit.log({
      userId: req.userId!,
      teamId: found.access.project.teamId ?? null,
      action: "run.plan_rejected",
      entityType: "run",
      entityId: params.data.id,
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
    res.status(200).json({ status: "canceled" });
  } catch (err) {
    if (err instanceof RunError) {
      res.status(err.status).json({ error: err.message, ...(err.failure ? { failure: err.failure } : {}) });
      return;
    }
    throw err;
  }
});

// ---------------------------------------------------------------------------
// POST /runs/:id/cancel — cancel a scheduled/queued run
// ---------------------------------------------------------------------------
// Only pending runs can be canceled; a running/finished run is left as-is.
router.post("/runs/:id/cancel", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  // The person who started the run, or an admin of its project (TA-5).
  // Another member reads it and is told why they cannot cancel it.
  const found = await requireRunWork(req.userId, res, params.data.id);
  if (!found) return;
  const { run } = found;
  if (!cancelsRun(run, found.access, req.userId)) {
    const failure = describeFailure("cancel_not_allowed");
    res.status(403).json({ error: failure.sentence, failure });
    return;
  }
  if (run.status !== "scheduled" && run.status !== "queued") {
    res.status(409).json({ error: `A ${run.status} run cannot be canceled.` });
    return;
  }
  const [updated] = await db
    .update(runsTable)
    .set({ status: "canceled", finishedAt: new Date() })
    .where(and(eq(runsTable.id, run.id), inArray(runsTable.status, ["scheduled", "queued"])))
    .returning();
  if (!updated) {
    // Lost the race to the dispatcher — it's already running.
    res.status(409).json({ error: "Run is already in progress." });
    return;
  }
  req.log.info({ runId: run.id }, "Run canceled");
  recordOverrideOutcome(run.id, "canceled");
  audit.log({
    userId: req.userId,
    teamId: found.access.project.teamId ?? null,
    action: "run.canceled",
    entityType: "run",
    entityId: run.id,
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.json(publicRun(updated));
});

// ---------------------------------------------------------------------------
// POST /runs/:id/commit — commit a persisted suggestion from this run
// ---------------------------------------------------------------------------
router.post("/runs/:id/commit", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  const parsed = CommitRunBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid submission" });
    return;
  }

  // Anyone who works on the run's project (TA-5).
  const found = await requireRunWork(req.userId, res, params.data.id);
  if (!found) return;
  const teamId = found.access.project.teamId ?? null;

  // Enforce a single commit per run. (Commit is signalled by
  // committedSuggestionId — this codebase has no dedicated "committed" status;
  // a committed run stays "succeeded".) The commit claim (TA-5) is taken under
  // the run row's lock: of two commits at once, one commits and opens the
  // pull request, and the other is told who is committing. A run still
  // generating, or being regenerated, cannot be committed.
  const claim = await claimRunAction(params.data.id, "commit", req.userId, {
    precondition: (r) =>
      r.committedSuggestionId !== null ? "committed" : r.status !== "succeeded" ? "not_ready" : null,
  });
  if (!claim.ok) {
    if (claim.kind === "missing") {
      res.status(404).json({ error: "Run not found" });
    } else if (claim.kind === "held") {
      await sendBusy(res, claim.heldBy.userId);
    } else if (claim.refusal === "committed") {
      const failure = describeFailure("already_committed");
      res.status(409).json({
        error: failure.sentence,
        failure,
        committedSuggestionId: claim.run.committedSuggestionId,
        prUrl: claim.run.prUrl ?? null,
      });
    } else {
      const failure = describeFailure("run_not_ready");
      res.status(409).json({ error: failure.sentence, failure });
    }
    return;
  }

  // The claim is released BEFORE any answer is sent, so a retry the moment a
  // refusal arrives finds the run free instead of the caller's own hold
  // ("<your name> is doing this now"). Safe to call more than once.
  let released = false;
  const release = async (): Promise<void> => {
    if (released) return;
    released = true;
    await releaseRunAction(params.data.id, "commit", req.userId, claim.claimedAt);
  };

  try {
    const result = await commitFromSuggestion(
      claim.run.userId,
      params.data.id,
      parsed.data.suggestionId,
      parsed.data.commitMessage,
      parsed.data.override,
      { userId: req.userId },
    );
    req.log.info({ runId: params.data.id, ...result }, "Run suggestion committed");
    const [committedSuggestion] = await db
      .select({
        agent: suggestionsTable.agent,
        score: suggestionsTable.score,
        coherenceStatus: suggestionsTable.coherenceStatus,
        coherenceFindings: suggestionsTable.coherenceFindings,
      })
      .from(suggestionsTable)
      .where(eq(suggestionsTable.id, parsed.data.suggestionId));
    const committedPrimary = await suggestionPrimaryFile(parsed.data.suggestionId);
    audit.log({
      userId: req.userId,
      teamId,
      action: "run.committed",
      entityType: "run",
      entityId: params.data.id,
      metadata: {
        agent: committedSuggestion?.agent,
        score: committedSuggestion?.score,
        filePath: committedPrimary?.filePath ?? null,
        prUrl: result.prUrl,
      },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
    // Separately audit an override commit — a suggestion that FAILED the
    // coherence gate but was committed anyway via the explicit override
    // (Reporting §3.2). Only fires when both conditions hold.
    if (parsed.data.override && committedSuggestion?.coherenceStatus === "failed") {
      const findings = committedSuggestion.coherenceFindings ?? [];
      const errors = findings.filter((f) => f.severity === "error").length;
      const warnings = findings.filter((f) => f.severity === "warning").length;
      const checks = [...new Set(findings.map((f) => f.check))].join(", ");
      audit.log({
        userId: req.userId,
        teamId,
        action: "run.override_committed",
        entityType: "run",
        entityId: params.data.id,
        metadata: {
          suggestionId: parsed.data.suggestionId,
          findingsSummary: `${errors} error(s), ${warnings} warning(s)${checks ? ` (${checks})` : ""}`,
          errorCount: errors,
          warningCount: warnings,
        },
        ipAddress: audit.getIp(req),
        userAgent: req.headers["user-agent"],
      });
    }
    await release();
    res.json(result);
  } catch (err) {
    await release();
    if (err instanceof RunError) {
      res.status(err.status).json({
        error: err.message,
        ...(err.failure ? { failure: err.failure } : {}),
        ...(err.details ?? {}),
      });
      return;
    }
    throw err;
  } finally {
    await release();
  }
});

// ---------------------------------------------------------------------------
// POST /runs/:id/review — Veria reviews the committed code against the AC.
// A committed run is signalled by committedSuggestionId (there is no dedicated
// "committed" status; the run stays "succeeded").
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// POST /runs/:runId/suggestions/:suggestionId/screen-mockup
//
// One agent call, on request, drawing an ILLUSTRATION of the screens a
// suggestion changes. Never inside a run, never a commit gate, no effect on
// ranking. Owner-only to generate, as Veria is; the result is read back
// through GET /runs/:id under that route's rule. 200 with a stored drawing
// (or the one this request just drew), 202 while another request is drawing.
// `{ redraw: true }` replaces a stored drawing.
// ---------------------------------------------------------------------------
const MockupParams = z.object({
  runId: z.coerce.number().int().positive(),
  suggestionId: z.coerce.number().int().positive(),
});
const MockupBody = z.object({ redraw: z.boolean().optional() });

router.post("/runs/:runId/suggestions/:suggestionId/screen-mockup", async (req, res): Promise<void> => {
  const params = MockupParams.safeParse(req.params);
  const body = MockupBody.safeParse(req.body ?? {});
  if (!params.success || !body.success) {
    res.status(400).json({ error: "Invalid request." });
    return;
  }
  // Anyone who works on the run's project (TA-5); anyone else, 404.
  const found = await requireRunWork(req.userId, res, params.data.runId, "Run not found.");
  if (!found) return;
  // M generation gate (M-1): before anything that could reach a model.
  if (await refuseMGenerationForRun(res, found.run, "screen_mockup")) return;
  const result = await requestScreenMockup({
    runId: params.data.runId,
    suggestionId: params.data.suggestionId,
    userId: req.userId,
    mayAct: true,
    redraw: body.data.redraw === true,
  });
  if (result.status === 200) {
    audit.log({
      userId: req.userId,
      teamId: found.access.project.teamId ?? null,
      action: "run.mockup_requested",
      entityType: "run",
      entityId: params.data.runId,
      metadata: { suggestionId: params.data.suggestionId, redraw: body.data.redraw === true },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
  }
  res.status(result.status).json(result.body);
});

// ---------------------------------------------------------------------------
// POST /runs/:runId/suggestions/:suggestionId/behavior-table
//
// One agent call, on request: a table of scenarios with the result before and
// after the change, read from the code against the acceptance criteria.
// Nothing is run. Never inside a run, never a commit gate, no effect on
// ranking. Owner-only to prepare; read back through GET /runs/:id under that
// route's rule. 200 with a stored table (or the one this request prepared),
// 202 while another request is preparing one. `{ redo: true }` replaces it.
// ---------------------------------------------------------------------------
const BehaviorBody = z.object({ redo: z.boolean().optional() });

router.post("/runs/:runId/suggestions/:suggestionId/behavior-table", async (req, res): Promise<void> => {
  const params = MockupParams.safeParse(req.params);
  const body = BehaviorBody.safeParse(req.body ?? {});
  if (!params.success || !body.success) {
    res.status(400).json({ error: "Invalid request." });
    return;
  }
  const found = await requireRunWork(req.userId, res, params.data.runId, "Run not found.");
  if (!found) return;
  // M generation gate (M-1): before anything that could reach a model.
  if (await refuseMGenerationForRun(res, found.run, "behavior_table")) return;
  const result = await requestBehaviorTable({
    runId: params.data.runId,
    suggestionId: params.data.suggestionId,
    userId: req.userId,
    mayAct: true,
    redo: body.data.redo === true,
  });
  if (result.status === 200) {
    audit.log({
      userId: req.userId,
      teamId: found.access.project.teamId ?? null,
      action: "run.behavior_table_requested",
      entityType: "run",
      entityId: params.data.runId,
      metadata: { suggestionId: params.data.suggestionId, redo: body.data.redo === true },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
  }
  res.status(result.status).json(result.body);
});

router.post("/runs/:id/review", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  const runId = params.data.id;

  // Anyone who works on the run's project (TA-5).
  const found = await requireRunWork(req.userId, res, runId, "Run not found.");
  if (!found) return;
  // M generation gate (M-1): before anything that could reach a model.
  if (await refuseMGenerationForRun(res, found.run, "review")) return;
  const { run } = found;

  if (run.committedSuggestionId == null) {
    res.status(409).json({ error: "Veria requires a committed run. Commit a suggestion first." });
    return;
  }
  if (run.reviewStatus === "done" && run.review) {
    res.status(200).json({ review: run.review });
    return;
  }
  if (run.reviewStatus === "running") {
    res.status(202).json({ message: "Veria is already running on this run." });
    return;
  }

  // Claim before the AI call (B4): one conditional UPDATE, so of two requests
  // racing here only one calls the model. A claim over five minutes old (or a
  // "running" row with no claim time) may be taken again.
  const claimedAt = new Date();
  const staleBefore = new Date(claimedAt.getTime() - REVIEW_CLAIM_STALE_MS);
  if (rowCount(await db.execute(claimReviewSql(runId, run.userId, claimedAt.toISOString(), staleBefore.toISOString()))) !== 1) {
    res.status(202).json({ message: "Veria is already running on this run." });
    return;
  }
  // Who holds it, for other viewers (TA-5); released whatever the outcome.
  await recordRunAction(runId, "review", req.userId, claimedAt);
  // The review failed: the claim's time is cleared and the code is kept, so
  // the sentence and action beside Retry survive a reload (B3).
  const reviewFailed = async (code: FailureCode | null) => {
    await db
      .update(runsTable)
      .set({ reviewStatus: "failed", review: null, agentFailures: withAgentFailure(VERIA_AGENT, code) })
      .where(eq(runsTable.id, runId));
    await releaseRunAction(runId, "review", req.userId, claimedAt);
  };

  const [suggestion] = await db
    .select()
    .from(suggestionsTable)
    .where(eq(suggestionsTable.id, run.committedSuggestionId));
  if (!suggestion) {
    await reviewFailed(null);
    res.status(404).json({ error: "Committed suggestion record not found." });
    return;
  }

  const [workItem] = await db.select().from(tasksTable).where(eq(tasksTable.id, run.workItemId));

  // acceptance_criteria is a single newline-separated text column → string[].
  const acceptanceCriteria = workItem?.acceptanceCriteria
    ? workItem.acceptanceCriteria.split(/\n/).map((s) => s.trim()).filter(Boolean)
    : [];

  // The project's own agent credentials (TA-3), whoever presses the button.
  const agentKey = await resolveProjectCredential(
    await credentialProjectForRun(run),
    { kind: "model", need: "anthropic" },
    { userId: req.userId },
  );
  if (agentKey.refusal) {
    await reviewFailed(agentKey.refusal.code);
    res.status(424).json({ error: agentKey.refusal.sentence, failure: agentKey.refusal });
    return;
  }

  // Veria judges the whole committed change set in one context so it can catch
  // cross-file incoherence (interface/impl/caller/DTO disagreement).
  const veriaFiles = (await loadSuggestionFiles(suggestion.id)).map((f) => ({
    filePath: f.filePath,
    op: f.op,
    code: f.content,
  }));
  // Timeline (0044). Observe-only and best-effort; `close()` is the last flush.
  const emitter = createRunEmitter({ runId, userId: run.userId, projectId: run.projectId });
  const reviewStart = Date.now();
  emitter.emit({ agent: "veria", type: "stage.started", data: { stage: "review" } });
  try {
    const review = await runVeriaReview(
      {
        itemTitle: workItem?.title ?? "Untitled work item",
        itemType: workItem?.itemType ?? workItem?.type ?? "task",
        acceptanceCriteria,
        suggestionAgent: suggestion.agent,
        files: veriaFiles,
        // M (M-3a): the review is asked in M's terms.
        mRepository: isMProfile((await getRunRepository(run))?.stackProfile),
      },
      { anthropicApiKey: agentKey.anthropic! },
    );

    await db
      .update(runsTable)
      .set({ review, reviewStatus: "done", agentFailures: withAgentFailure(VERIA_AGENT, null) })
      .where(eq(runsTable.id, runId));
    await releaseRunAction(runId, "review", req.userId, claimedAt);
    audit.log({
      userId: req.userId,
      teamId: found.access.project.teamId ?? null,
      action: "veria.review_run",
      entityType: "run",
      entityId: runId,
      metadata: { findings: review.findings.length },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
    // One event per finding: its TYPE, its severity and its file path — the
    // path already validated against the real change set by
    // `validateFindingPaths`. Never `title` or `detail`, both model prose.
    for (const f of review.findings) {
      emitter.emit({
        agent: "veria",
        type: "check.result",
        status: f.type === "strength" ? "ok" : f.severity === "high" ? "warn" : "info",
        data: { check: "veria", category: f.type, outcome: f.severity, path: f.filePath },
      });
    }
    emitter.emit({
      agent: "veria",
      type: "stage.completed",
      data: { stage: "review" },
      durationMs: Date.now() - reviewStart,
    });
    await emitter.close();
    req.log.info({ runId }, "Veria review completed");
    res.status(200).json({ review });
  } catch (err) {
    req.log.error({ err, runId }, "Veria review failed");
    // The only VeriaError the review throws is the output-ceiling one.
    const code = err instanceof VeriaError ? "output_too_large" : forKeySource(classifyAgentFailure(err), agentKey.source);
    await reviewFailed(code);
    emitter.emit({
      agent: "veria",
      type: "stage.failed",
      data: { stage: "review", reason: "agent_failed" },
      durationMs: Date.now() - reviewStart,
    });
    await emitter.close();
    // A VeriaError carries a sentence Kandryn wrote. Anything else is a
    // provider or runtime error: the fixed sentence and action go to the
    // browser, the raw text stays in the log line above.
    if (err instanceof VeriaError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const failure = describeFailure(code);
    res.status(502).json({ error: failure.sentence, failure });
  }
});

// ---------------------------------------------------------------------------
// POST /runs/:id/remediation-draft — model-assisted: turn this run's Veria
// review into an editable refinement prompt for a remediation re-run. Read-only;
// creates nothing. The client pre-fills the run panel with the returned draft.
// ---------------------------------------------------------------------------
router.post("/runs/:id/remediation-draft", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  const runId = params.data.id;

  const found = await requireRunWork(req.userId, res, runId, "Run not found.");
  if (!found) return;
  // M generation gate (M-1): before anything that could reach a model.
  if (await refuseMGenerationForRun(res, found.run, "remediation")) return;
  const { run } = found;
  if (run.reviewStatus !== "done" || !run.review) {
    res.status(409).json({ error: "Run Veria on this run before drafting a remediation prompt." });
    return;
  }

  const agentKey = await resolveProjectCredential(
    await credentialProjectForRun(run),
    { kind: "model", need: "anthropic" },
    { userId: req.userId },
  );
  if (agentKey.refusal) {
    res.status(424).json({ error: agentKey.refusal.sentence, failure: agentKey.refusal });
    return;
  }

  const [workItem] = await db.select({ title: tasksTable.title }).from(tasksTable).where(eq(tasksTable.id, run.workItemId));

  try {
    const draft = await buildVeriaRemediationDraft(
      { itemTitle: workItem?.title ?? "Untitled work item", review: run.review },
      { anthropicApiKey: agentKey.anthropic! },
    );
    res.status(200).json({ draft });
  } catch (err) {
    req.log.error({ err, runId: run.id }, "Remediation draft failed");
    if (err instanceof VeriaError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const failure = describeFailure(forKeySource(classifyAgentFailure(err), agentKey.source));
    res.status(502).json({ error: failure.sentence, failure });
  }
});

// ---------------------------------------------------------------------------
// POST /runs/:id/security — Aegis scans the committed code for vulnerabilities,
// files PLM tickets for High/Critical findings, posts a GitHub commit status
// check, and records the stop-gate decision. A committed run is signalled by
// committedSuggestionId (no dedicated "committed" status). Mirrors the Veria
// route's guard/lifecycle.
// ---------------------------------------------------------------------------
router.post("/runs/:id/security", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  const runId = params.data.id;

  // Anyone who works on the run's project (TA-5). Scan again keeps its own
  // refusal below, unchanged.
  const found = await requireRunWork(req.userId, res, runId, "Run not found.");
  if (!found) return;
  // M generation gate (M-1): before anything that could reach a model.
  if (await refuseMGenerationForRun(res, found.run, "security_scan")) return;
  const { run } = found;
  if (run.committedSuggestionId == null) {
    res.status(409).json({ error: "Aegis requires a committed run. Commit a suggestion first." });
    return;
  }
  // "Scan again" (SEC-1): a finished scan is replaced only when asked for.
  const again = SecurityScanBody.safeParse(req.body ?? {}).data?.again === true;
  // A gate an admin overrode, or one a critical or high finding blocks, is not
  // scanned again: a blocked result is cleared only by the audited override.
  // The claim below refuses the same rows, so a scan that finishes between
  // this read and the claim cannot slip through.
  const refuseScanAgain = (row: Pick<typeof run, "securityScanStatus" | "securityGate" | "securityScan">): boolean => {
    if (!again || row.securityScanStatus !== "done") return false;
    const refusal = scanAgainRefusal(row);
    if (!refusal) return false;
    const failure = describeFailure(refusal === "overridden" ? "scan_again_overridden" : "scan_again_blocked");
    res.status(409).json({ error: failure.sentence, failure });
    return true;
  };
  if (refuseScanAgain(run)) return;

  // Claim before any model call: one conditional UPDATE, so of two requests
  // racing here exactly one scans (SEC-1; the review's claim pattern). The row
  // it returns still holds the previous result on a scan again.
  const claimedAt = new Date();
  const staleBefore = new Date(claimedAt.getTime() - REVIEW_CLAIM_STALE_MS);
  const claim = await db.execute(
    claimSecuritySql(runId, run.userId, again, claimedAt.toISOString(), staleBefore.toISOString()),
  );
  const claimRows = (Array.isArray(claim) ? claim : (claim as { rows?: unknown[] }).rows ?? []) as Array<{
    securityScan: (AegisScanResult & { claimedAt?: string }) | null;
    securityGate: "approved" | "blocked" | "pending" | null;
  }>;
  if (claimRows.length !== 1) {
    const [now] = await db.select().from(runsTable).where(eq(runsTable.id, runId));
    if (now && refuseScanAgain(now)) return;
    if (now?.securityScanStatus === "done" && now.securityScan) {
      res.status(200).json({ scan: normalizeAegisScan(now.securityScan) });
      return;
    }
    res.status(202).json({ message: "Aegis is already scanning." });
    return;
  }
  // Who holds it, for other viewers (TA-5); released whatever the outcome.
  await recordRunAction(runId, "security", req.userId, claimedAt);
  const releaseScan = () => releaseRunAction(runId, "security", req.userId, claimedAt);
  // The previous result, without the claim's time; null on a first scan.
  const previous: AegisScanResult | null = (() => {
    const stored = claimRows[0].securityScan;
    if (!stored || typeof stored.gateDecision !== "string") return null;
    const { claimedAt: _c, ...rest } = stored;
    return rest as AegisScanResult;
  })();
  const previousGate = claimRows[0].securityGate;
  // A scan that did not finish: a first scan leaves no result and no gate, as
  // before; a scan again keeps the previous result and its gate.
  const scanFailed = async () => {
    await db
      .update(runsTable)
      .set(
        previous
          ? { securityScanStatus: "done", securityScan: previous, securityGate: previousGate }
          : { securityScanStatus: "failed", securityScan: null, securityGate: null },
      )
      .where(eq(runsTable.id, runId));
    await releaseScan();
  };

  const [suggestion] = await db
    .select()
    .from(suggestionsTable)
    .where(eq(suggestionsTable.id, run.committedSuggestionId));
  if (!suggestion) {
    await scanFailed();
    res.status(404).json({ error: "Committed suggestion record not found." });
    return;
  }

  const [workItem] = await db.select().from(tasksTable).where(eq(tasksTable.id, run.workItemId));
  const acceptanceCriteria = workItem?.acceptanceCriteria
    ? workItem.acceptanceCriteria.split(/\n/).map((s) => s.trim()).filter(Boolean)
    : [];

  const project = found.access.project;
  // Resolve the run's repo via the snapshot / project_id (0020), not the
  // deprecated projects.repository_id.
  const repo = await getRunRepository(run);

  // The project's own connections (TA-3). The repository one only posts the
  // commit status, which is best effort, so it is not refused here.
  const credProject = await credentialProjectForRun(run);
  const creds = await resolveProjectCredential(credProject, { kind: "repository", provider: repo?.provider ?? null });
  const agentKey = await resolveProjectCredential(credProject, { kind: "model", need: "anthropic" }, { userId: req.userId });
  if (agentKey.refusal) {
    await scanFailed();
    res.status(424).json({ error: agentKey.refusal.sentence, failure: agentKey.refusal });
    return;
  }

  // Every changed file is scanned independently (fail-closed gate). Deletions
  // have no content to scan and are excluded from coverage. Non-code files are
  // scanned too. The op and the stored diff say which lines the change added,
  // which is what the scanner is shown and what each finding is placed against.
  const scanFiles = (await loadSuggestionFiles(suggestion.id))
    .filter((f) => f.op !== "delete" && f.content)
    .map((f) => ({
      filePath: f.filePath,
      code: f.content,
      op: f.op === "create" ? ("create" as const) : ("edit" as const),
      diff: (f.diff ?? null) as DiffHunk[] | null,
    }));

  const aegisEmitter = createRunEmitter({ runId, userId: run.userId, projectId: run.projectId });
  const aegisStart = Date.now();
  aegisEmitter.emit({ agent: "aegis", type: "stage.started", data: { stage: "security" } });
  try {
    const fresh = await runAegisScan(
      {
        itemTitle: workItem?.title ?? "Untitled work item",
        itemType: workItem?.itemType ?? workItem?.type ?? "task",
        acceptanceCriteria,
        files: scanFiles,
        stackDesc: run.stackDesc ?? undefined,
        // Picks the language rule packs (SD-2); the file's own extension does too.
        stackLanguage: (repo?.stackProfile as { language?: string } | null | undefined)?.language ?? null,
      },
      { anthropicApiKey: agentKey.anthropic! },
    );
    // On a scan again, findings that already have a ticket or a remediation
    // run keep them, so the loop below files no ticket twice.
    const scan: AegisScanResult = previous
      ? { ...fresh, findings: carryForwardFindings(normalizeAegisScan(previous).findings, fresh.findings) }
      : fresh;

    // File PLM tickets for High/Critical findings (best-effort; never fatal).
    const canFilePlm =
      workItem?.externalId &&
      (project?.plmProvider === "jira" || project?.plmProvider === "azure-devops") &&
      project.plmProjectKey;
    // Filed with the project's own tracker connection (TA-3); with none, the
    // scan still saves and the findings can be pushed once it is connected.
    const tracker =
      canFilePlm && project ? await resolveProjectCredential(project, { kind: "tracker" }, { userId: req.userId }) : null;
    if (canFilePlm && workItem && project && tracker && !tracker.refusal) {
      const issueTypePref = getAegisIssueTypePref(tracker);
      for (const finding of scan.findings) {
        if (finding.severity !== "critical" && finding.severity !== "high") continue;
        if (finding.plmTicketKey) continue;
        const ticket = await createAegisPlmTicket({
          finding,
          parentExternalId: workItem.externalId as string,
          parentTitle: workItem.title,
          project: { ...project, plmProvider: project.plmProvider as PlmProvider },
          actor: { userId: req.userId },
          // The mirrored task carries the project creator's id, like every
          // item on the board (TA-4); who filed it is the actor above.
          userId: project.userId,
          projectId: project.id,
          repositoryId: repo?.id ?? null,
          parentTaskId: workItem.id,
          issueType: resolveIssueType(issueTypePref, finding.severity),
        });
        if (ticket) {
          finding.plmTicketUrl = ticket.ticketUrl;
          finding.plmTicketKey = ticket.ticketKey;
        }
      }
    }

    await db
      .update(runsTable)
      .set({ securityScan: scan, securityScanStatus: "done", securityGate: scan.gateDecision })
      .where(eq(runsTable.id, runId));
    await releaseScan();

    // Timeline (0044). One event per finding — the OWASP category's ID only,
    // because the full label carries a space and the timeline's `token` kind
    // (deliberately) refuses anything with whitespace. Never `title`, `detail`,
    // `remediation` or `lineRef`.
    for (const f of scan.findings) {
      aegisEmitter.emit({
        agent: "aegis",
        type: "check.result",
        status: f.severity === "critical" || f.severity === "high" ? "warn" : "info",
        data: { check: "aegis", path: f.filePath, category: f.owasp.split(":")[0], outcome: f.severity },
      });
    }
    // A file that could not be scanned is why the gate fails closed, so it is
    // on the timeline as loudly as a finding.
    for (const path of scan.unscannedFiles) {
      aegisEmitter.emit({
        agent: "aegis",
        type: "check.result",
        status: "warn",
        data: { check: "aegis", path, outcome: "unscanned" },
      });
    }
    aegisEmitter.emit({
      agent: "aegis",
      type: "gate.result",
      status: scan.gateDecision === "blocked" ? "warn" : "ok",
      data: {
        gate: "security",
        outcome: scan.gateDecision,
        blocking: scan.criticalCount + scan.highCount + scan.unscannedFiles.length,
      },
    });
    aegisEmitter.emit({
      agent: "aegis",
      type: "stage.completed",
      data: { stage: "security", model: scan.model },
      durationMs: Date.now() - aegisStart,
    });
    await aegisEmitter.close();

    // Post the GitHub commit status check (the stop-gate signal). An unscanned
    // file blocks and its paths go in the check output — never a silent pass.
    // Re-posted on a scan again, so the pull request reads the newest result.
    if (repo && repo.url && run.commitHash) {
      const unscannedNames = scan.unscannedFiles.map((p) => p.split("/").pop()).join(", ");
      // Worded from the gate decision the scan made (SEC-1): new findings and
      // findings already in the file, never informational notes.
      const gateDesc =
        scan.gateDecision === "blocked" && scan.unscannedFiles.length > 0
          ? `Blocked: could not scan ${scan.unscannedFiles.length}/${scan.filesTotal} file(s): ${unscannedNames}`
          : gateSummary(scan);
      const posted = await postSecurityStatus({
        repoUrl: repo.url,
        commitHash: run.commitHash,
        prUrl: run.prUrl,
        runId: run.id,
        gate: scan.gateDecision,
        details: gateDesc,
        creds,
      });
      if (!posted.posted) {
        // The scan itself stands; only the external signal is missing. Logged
        // rather than surfaced, because the gate decision is already on the run.
        req.log.warn({ runId, reason: posted.reason }, "Aegis status check not posted");
      }
    }

    req.log.info(
      { runId, gate: scan.gateDecision, findings: scan.findings.length, filesScanned: scan.filesScanned, filesTotal: scan.filesTotal, unscanned: scan.unscannedFiles.length },
      "Aegis scan completed",
    );
    // Coverage is auditable after the fact: filesScanned/filesTotal prove the
    // control ran on every changed file, not just asserted in the moment.
    audit.log({
      userId: req.userId,
      teamId: project.teamId ?? null,
      action: "aegis.scan_run",
      entityType: "run",
      entityId: run.id,
      metadata: {
        gateDecision: scan.gateDecision,
        // A scan again replaces a decision; the one it replaced is kept here.
        ...(previous ? { rescan: true, previousGateDecision: previous.gateDecision, previousGate } : {}),
        partiallyScannedFiles: (scan.partialFiles ?? []).map((p) => p.filePath),
        criticalCount: scan.criticalCount,
        highCount: scan.highCount,
        filesScanned: scan.filesScanned,
        filesTotal: scan.filesTotal,
        unscannedFiles: scan.unscannedFiles,
        model: scan.model,
        modelFallbackReason: scan.modelFallbackReason,
      },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
    res.status(200).json({ scan: normalizeAegisScan(scan) });
  } catch (err) {
    // A model the organisation cannot reach is a configuration problem, not a
    // security judgement. Writing a blocked gate here would post a red check to
    // the pull request and tell the customer their code could not be scanned,
    // when the truth is the scan never started. Same shape as the missing-key
    // 424 above, and deliberately no gate state and no status check.
    if (err instanceof AegisModelUnavailableError) {
      req.log.warn({ runId }, "Aegis unavailable: models are retention-gated for this organisation");
      await scanFailed();
      // No gate event: the scan never started, so there is no decision to
      // record. Same reasoning as the deliberate absence of a status check.
      aegisEmitter.emit({
        agent: "aegis",
        type: "stage.failed",
        data: { stage: "security", reason: "model_unavailable" },
        durationMs: Date.now() - aegisStart,
      });
      await aegisEmitter.close();
      // The fixed failure copy, never the provider's name or the retention
      // detail: the log line above carries that for whoever investigates.
      const failure = describeFailure("model_unavailable");
      res.status(424).json({ error: failure.sentence, failure });
      return;
    }
    req.log.error({ err }, "Aegis scan failed");
    await scanFailed();
    aegisEmitter.emit({
      agent: "aegis",
      type: "stage.failed",
      data: { stage: "security", reason: "agent_failed" },
      durationMs: Date.now() - aegisStart,
    });
    await aegisEmitter.close();
    res.status(502).json({ error: "Aegis could not complete the scan. Try again." });
  }
});

// ---------------------------------------------------------------------------
// POST /runs/:id/runbook — Narratia generates an operational runbook from the
// committed run and pushes it to the chosen target (markdown → PR branch /
// confluence / notion). Committed run signalled by committedSuggestionId.
// ---------------------------------------------------------------------------
const RunbookBody = z.object({
  target: z.enum(["markdown", "confluence", "notion"]).default("markdown"),
});

router.post("/runs/:id/runbook", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  const parsedBody = RunbookBody.safeParse(req.body ?? {});
  if (!parsedBody.success) {
    res.status(400).json({ error: "target must be markdown, confluence, or notion" });
    return;
  }
  const runId = params.data.id;
  const target: RunbookTarget = parsedBody.data.target;

  // Anyone who works on the run's project (TA-5).
  const found = await requireRunWork(req.userId, res, runId, "Run not found.");
  if (!found) return;
  // M generation gate (M-1): before anything that could reach a model.
  if (await refuseMGenerationForRun(res, found.run, "runbook")) return;
  const { run } = found;
  if (run.committedSuggestionId == null) {
    res.status(409).json({ error: "Narratia requires a committed run." });
    return;
  }
  if (run.runbookStatus === "done" && run.runbook && run.runbookTarget === target) {
    res.status(200).json({ runbook: run.runbook, url: run.runbookUrl, target });
    return;
  }
  if (run.runbookStatus === "running") {
    res.status(202).json({ message: "Narratia is already generating." });
    return;
  }

  // The same conditional claim as Veria's (B4), with its time in
  // runs.runbook_started_at: a claim over five minutes old (or a "running"
  // row with no time) may be taken again.
  const runbookClaimedAt = new Date();
  const runbookStaleBefore = new Date(runbookClaimedAt.getTime() - REVIEW_CLAIM_STALE_MS);
  if (
    rowCount(
      await db.execute(
        claimRunbookSql(runId, run.userId, target, runbookClaimedAt.toISOString(), runbookStaleBefore.toISOString()),
      ),
    ) !== 1
  ) {
    res.status(202).json({ message: "Narratia is already generating." });
    return;
  }
  // Who holds it, for other viewers (TA-5); released whatever the outcome.
  await recordRunAction(runId, "runbook", req.userId, runbookClaimedAt);
  const runbookFailed = async (code: FailureCode | null) => {
    await db
      .update(runsTable)
      .set({ runbookStatus: "failed", agentFailures: withAgentFailure(NARRATIA_AGENT, code) })
      .where(eq(runsTable.id, runId));
    await releaseRunAction(runId, "runbook", req.userId, runbookClaimedAt);
  };

  const [suggestion] = await db
    .select()
    .from(suggestionsTable)
    .where(eq(suggestionsTable.id, run.committedSuggestionId));
  if (!suggestion) {
    await runbookFailed(null);
    res.status(404).json({ error: "Committed suggestion record not found." });
    return;
  }

  const [workItem] = await db.select().from(tasksTable).where(eq(tasksTable.id, run.workItemId));
  const acceptanceCriteria = workItem?.acceptanceCriteria
    ? workItem.acceptanceCriteria.split(/\n/).map((s) => s.trim()).filter(Boolean)
    : [];

  // Resolve the run's repo via the snapshot / project_id (0020), not the
  // deprecated projects.repository_id.
  const repo = await getRunRepository(run);

  // The project's own connections (TA-3), checked before the model call so a
  // missing one is refused in words rather than discovered after spending it.
  const credProject = await credentialProjectForRun(run);
  const agentKey = await resolveProjectCredential(credProject, { kind: "model", need: "anthropic" }, { userId: req.userId });
  const creds = await resolveProjectCredential(
    credProject,
    { kind: "repository", provider: repo?.provider ?? null, write: target === "markdown" },
    { userId: req.userId },
  );
  const docs =
    target === "confluence" || target === "notion"
      ? await resolveProjectCredential(credProject, { kind: "documentation", target }, { userId: req.userId })
      : null;
  const refusal = agentKey.refusal ?? (target === "markdown" ? creds.refusal : null) ?? docs?.refusal ?? null;
  if (refusal) {
    await runbookFailed(refusal.code);
    res.status(424).json({ error: refusal.sentence, failure: refusal });
    return;
  }

  // Enrichment from the other agents.
  const veriaFindings: string[] = [];
  run.review?.findings?.forEach((f) => {
    if (f.type === "gap" || f.type === "risk") veriaFindings.push(`${f.type.toUpperCase()}: ${f.title} — ${f.detail}`);
  });
  const aegisFindings: string[] =
    // Informational notes are not findings (SEC-1); each finding says whether
    // the change introduced it or it was already in the file.
    (run.securityScan ? normalizeAegisScan(run.securityScan).findings : []).map((f) => {
      const where = originLabel(f.origin);
      return `${f.severity.toUpperCase()} (${f.owasp}): ${f.title}${where ? ` [${where.toLowerCase()}]` : ""}${f.plmTicketKey ? ` → ${f.plmTicketKey}` : ""}`;
    });
  const testCases = (suggestion.testCases ?? []).map((t) => ({
    title: t.title,
    given: t.given,
    when: t.when,
    then: t.then,
    assertion: t.assertion,
  }));

  const itemKey = workItem?.externalId ?? `RUN-${runId}`;
  const branchName = `task/${run.workItemId}`;

  // The runbook documents the whole committed change set, not just one file.
  const narratiaRows = await loadSuggestionFiles(suggestion.id);
  const narratiaFiles = narratiaRows.map((f) => ({
    filePath: f.filePath,
    op: f.op,
    code: f.content,
  }));
  // M (M-3a): the components Kandryn did not make become manual steps and
  // the person checks follow them, both written by the server.
  const mView =
    repo && isMProfile(repo.stackProfile) ? await mChangeViewFor(run.projectId, suggestion.mNeeded, narratiaRows) : null;

  const narratiaEmitter = createRunEmitter({ runId, userId: run.userId, projectId: run.projectId });
  const narratiaStart = Date.now();
  narratiaEmitter.emit({ agent: "narratia", type: "stage.started", data: { stage: "runbook" } });
  try {
    const result = await runNarratia(
      {
        itemKey,
        itemTitle: workItem?.title ?? "Untitled work item",
        itemType: workItem?.itemType ?? workItem?.type ?? "task",
        itemDescription: workItem?.description ?? undefined,
        acceptanceCriteria,
        files: narratiaFiles,
        stackDesc: run.stackDesc ?? undefined,
        branchName,
        prUrl: run.prUrl ?? undefined,
        commitHash: run.commitHash ?? undefined,
        veriaFindings: veriaFindings.length ? veriaFindings : undefined,
        aegisFindings: aegisFindings.length ? aegisFindings : undefined,
        aegisGate: run.securityScan?.gateDecision ?? undefined,
        testCases: testCases.length ? testCases : undefined,
        target,
        m: mView
          ? {
              manualSteps: mView.needed,
              personChecks: mView.checks,
              beforeInstall: mStandardsRunbookLines(narratiaRows),
              // M-3d: the packages the plan and this change touch, from the index.
              packages: await mRunPackages(run, { onlySuggestion: suggestion.id })
                .then(mPackageRunbookLines)
                .catch((err) => {
                  req.log.warn({ err, runId }, "Reading the M packages for the runbook failed");
                  return [] as string[];
                }),
            }
          : undefined,
      },
      { anthropicApiKey: agentKey.anthropic! },
    );

    let pushedUrl: string | null = null;
    if (target === "markdown" && repo && repo.url) {
      const push = await pushAsMarkdown({
        markdown: result.markdown,
        filePath: `docs/runbooks/${itemKey.toLowerCase()}.md`,
        branchName,
        repoId: repo.id,
        repoUrl: repo.url,
        creds,
      });
      pushedUrl = push?.url ?? null;
    } else if (target === "confluence" && docs?.confluence) {
      pushedUrl = (await pushToConfluence(docs.confluence, result))?.url ?? null;
    } else if (target === "notion" && docs?.notion) {
      pushedUrl = (await pushToNotion(docs.notion, result))?.url ?? null;
    }

    await db
      .update(runsTable)
      .set({
        runbook: result.markdown,
        runbookStatus: "done",
        runbookTarget: target,
        runbookUrl: pushedUrl,
        agentFailures: withAgentFailure(NARRATIA_AGENT, null),
      })
      .where(eq(runsTable.id, runId));
    await releaseRunAction(runId, "runbook", req.userId, runbookClaimedAt);

    // A section "name" is the model's own `## ` heading, so it is MATCHED
    // against the eight known sections rather than passed through;
    // anything else becomes `other`, which says the model drifted.
    result.sections.forEach((s, i) => {
      narratiaEmitter.emit({
        agent: "narratia",
        type: "runbook.section",
        data: { section: runbookSectionCode(s.title), index: i + 1 },
      });
    });
    narratiaEmitter.emit({
      agent: "narratia",
      type: "stage.completed",
      data: { stage: "runbook" },
      durationMs: Date.now() - narratiaStart,
    });
    await narratiaEmitter.close();

    req.log.info({ runId, target, pushed: pushedUrl != null }, "Narratia runbook generated");
    audit.log({
      userId: req.userId,
      teamId: found.access.project.teamId ?? null,
      action: "narratia.runbook_generated",
      entityType: "run",
      entityId: run.id,
      metadata: { target, pushedUrl },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
    res.status(200).json({ runbook: result.markdown, url: pushedUrl, target, sections: result.sections.map((s) => s.title) });
  } catch (err) {
    req.log.error({ err, runId }, "Narratia generation failed");
    const code = forKeySource(classifyAgentFailure(err), agentKey.source);
    await runbookFailed(code);
    narratiaEmitter.emit({
      agent: "narratia",
      type: "stage.failed",
      data: { stage: "runbook", reason: "agent_failed" },
      durationMs: Date.now() - narratiaStart,
    });
    await narratiaEmitter.close();
    const failure = describeFailure(code);
    res.status(502).json({ error: failure.sentence, failure });
  }
});

// ---------------------------------------------------------------------------
// POST /runs/:id/security/remediate — close the Aegis loop for one finding.
// action 'push': file the PLM ticket (if not already) + mirror a board task +
// sync. action 'remediate-now': the same, then start a remediation run (Raptia
// + Fovea) on the new task with a fix-only refinement prompt.
// ---------------------------------------------------------------------------
const RemediateBody = z.object({
  findingId: z.string().min(1),
  action: z.enum(["push", "remediate-now"]),
  // Optional per-finding override; falls back to the team preference.
  issueType: z.enum(["bug", "subtask"]).optional(),
});

router.post("/runs/:id/security/remediate", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  const parsed = RemediateBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "findingId and action are required." });
    return;
  }
  const runId = params.data.id;
  const { findingId, action } = parsed.data;

  // Anyone who works on the run's project (TA-5).
  const found = await requireRunWork(req.userId, res, runId, "Run not found.");
  if (!found) return;
  // M generation gate (M-1): before anything that could reach a model.
  if (await refuseMGenerationForRun(res, found.run, "remediation")) return;
  const { run } = found;
  if (!run.securityScan) {
    res.status(409).json({ error: "No security scan found on this run." });
    return;
  }
  // A scan again replaces the stored findings when it finishes (SEC-1); a
  // ticket filed against them in the meantime would be written to a result
  // that is about to be replaced.
  if (run.securityScanStatus === "running") {
    res.status(409).json({ error: "A security scan is running on this run. Try again when it finishes." });
    return;
  }
  const scan = run.securityScan as AegisScanResult;
  const finding = scan.findings.find((f) => f.id === findingId);
  if (!finding) {
    res.status(404).json({ error: `Finding ${findingId} not found.` });
    return;
  }

  const project = found.access.project;
  // No new ticket or run on a project an admin is deleting (TA-8).
  if (action === "remediate-now" && isBeingDeleted(project.deletingAt)) {
    res.status(409).json({ error: describeFailure("project_deleting").sentence, failure: describeFailure("project_deleting") });
    return;
  }
  // The run's repository via snapshot / project_id (0020).
  const repo = await getRunRepository(run);
  if (project.plmProvider !== "jira" && project.plmProvider !== "azure-devops") {
    res.status(409).json({ error: "This project's tracker doesn't support ticket creation." });
    return;
  }
  const [workItem] = await db.select().from(tasksTable).where(eq(tasksTable.id, run.workItemId));

  // STEP A: ensure a PLM ticket + mirrored board task exist for this finding.
  let ticketKey: string;
  let ticketUrl: string | undefined;
  let internalTaskId: number;
  try {
    if (finding.plmTicketKey) {
      // Filed already (during the scan, for high/critical). Reuse it; just make
      // sure the board task exists so we can run against it.
      ticketKey = finding.plmTicketKey;
      ticketUrl = finding.plmTicketUrl;
      internalTaskId = await ensureFindingTask({
        // The project creator's id, like every item on the board (TA-4).
        userId: project.userId,
        projectId: project.id,
        repositoryId: repo?.id ?? null,
        parentTaskId: workItem?.id ?? null,
        finding,
        ticketKey,
        ticketUrl: ticketUrl ?? "",
        plmProvider: project.plmProvider as PlmProvider,
      });
    } else {
      // The project's own tracker connection (TA-3), or a refusal in words.
      const tracker = await resolveProjectCredential(project, { kind: "tracker" }, { userId: req.userId });
      if (tracker.refusal) {
        res.status(424).json({ error: tracker.refusal.sentence, failure: tracker.refusal });
        return;
      }
      // Remediate Now is always a standalone Bug; a plain push honours the
      // per-finding override, else the team preference (smart by default).
      const issueType: "bug" | "subtask" =
        action === "remediate-now"
          ? "bug"
          : parsed.data.issueType ?? resolveIssueType(getAegisIssueTypePref(tracker), finding.severity);
      const ticket = await createAegisPlmTicket({
        finding,
        parentExternalId: workItem?.externalId ?? "",
        parentTitle: workItem?.title ?? "",
        project: { ...project, plmProvider: project.plmProvider as PlmProvider },
        actor: { userId: req.userId },
        userId: project.userId,
        projectId: project.id,
        repositoryId: repo?.id ?? null,
        parentTaskId: workItem?.id ?? null,
        issueType,
      });
      if (!ticket) {
        res.status(502).json({ error: "Could not create PLM ticket. Check your tracker credentials." });
        return;
      }
      ticketKey = ticket.ticketKey;
      ticketUrl = ticket.ticketUrl;
      internalTaskId = ticket.internalTaskId;
    }
  } catch (err) {
    req.log.error({ err, findingId }, "Failed to create PLM ticket for finding");
    res.status(502).json({ error: "Could not create PLM ticket. Check your tracker credentials." });
    return;
  }

  // Reflect the ticket on the stored scan finding.
  const mark = (patch: Partial<typeof finding>) => {
    const updated = scan.findings.map((f) => (f.id === findingId ? { ...f, ...patch } : f));
    return { ...scan, findings: updated };
  };
  let updatedScan = mark({ plmTicketKey: ticketKey, plmTicketUrl: ticketUrl, pushedToBoard: true });
  await db.update(runsTable).set({ securityScan: updatedScan }).where(eq(runsTable.id, runId));

  audit.log({
    userId: req.userId,
    teamId: project.teamId ?? null,
    action: "aegis.finding_pushed",
    entityType: "run",
    entityId: runId,
    metadata: { findingId, ticketKey, severity: finding.severity, internalTaskId },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });

  // STEP B: sync the board so the new ticket appears (non-fatal).
  try {
    await syncProject(req.userId, project.id);
  } catch (syncErr) {
    req.log.warn({ syncErr }, "Board sync after remediation ticket creation failed");
  }

  // STEP C: for remediate-now, start a remediation run on the new task.
  let newRunId: number | null = null;
  if (action === "remediate-now") {
    try {
      const [newRun] = await db
        .insert(runsTable)
        .values({
          userId: req.userId,
          // Started by whoever pressed Remediate now (TA-5): the run and its
          // emails are theirs.
          runByUserId: req.userId,
          projectId: project.id,
          workItemId: internalTaskId,
          // Scheduled for immediate pickup by the cron dispatcher, which runs it
          // inline within its own (awaited) request — reliable on serverless,
          // unlike a fire-and-forget executeRun after this response returns.
          status: "scheduled",
          scheduledAt: new Date(),
          trigger: "scheduled",
          triggerContext: "remediation",
          // Same stamp as an ordinary run: the project's own agent source (TA-3).
          agentKeySource: (await resolveProjectCredential(project, { kind: "model" })).source,
          parentRunId: runId,
          refinePrompt: buildRemediationPrompt(finding),
          autoCommit: false,
        })
        .returning();
      newRunId = newRun.id;

      updatedScan = mark({
        plmTicketKey: ticketKey,
        plmTicketUrl: ticketUrl,
        pushedToBoard: true,
        remediationRunId: newRun.id,
        remediationStatus: "pending",
      });
      await db.update(runsTable).set({ securityScan: updatedScan }).where(eq(runsTable.id, runId));

      audit.log({
        userId: req.userId,
        teamId: project.teamId ?? null,
        action: "aegis.remediation_started",
        entityType: "run",
        entityId: newRun.id,
        metadata: { findingId, ticketKey, parentRunId: runId },
        ipAddress: audit.getIp(req),
        userAgent: req.headers["user-agent"],
      });

      // The cron dispatcher (/api/internal/dispatch-runs, every 5 min) claims this
      // scheduled row and runs executeRun inline within its own request.
    } catch (runErr) {
      req.log.error({ runErr, findingId }, "Failed to create remediation run");
      // Non-fatal — ticket exists; the run can be started from the board.
    }
  }

  res.status(200).json({
    ticketKey,
    ticketUrl,
    newRunId,
    action,
    message:
      action === "remediate-now"
        ? `Ticket ${ticketKey} created. Remediation run ${newRunId ? `#${newRunId} ` : ""}queued — it starts automatically within a few minutes.`
        : `Ticket ${ticketKey} created and synced to board.`,
  });
});

/**
 * Override a blocked Aegis security gate (0034). Admin-only, mandatory reason.
 *
 * The gate is a GitHub commit status, not a Kandryn-side block — Aegis runs
 * after the commit — so this endpoint's real effect is re-posting that status
 * as success. Where it cannot (Azure Repos, no GitHub token) the override is
 * still recorded and `statusReposted` comes back false; the UI must say so
 * rather than implying the merge was unblocked.
 *
 * Segregation of duties is enforced here only when the project opts in via
 * require_second_approver. With it off a sole operator may clear their own
 * run — recorded with sameActor true and flagged in admin reporting.
 */
const OverrideBody = z.object({
  // Trimmed non-empty: whitespace-only is rejected at the API, not just the UI.
  reason: z.string().trim().min(1, "A reason is required.").max(2000),
});
// No requireAdmin here on purpose. overrideSecurityGate evaluates the SAME
// policy the GET below publishes, and it is resource-aware in a way a
// middleware cannot be (admin of THIS run's team, or the owner of a personal
// project). A middleware on top would make the POST stricter than the policy
// the client was told to expect — exactly the drift centralising this was meant
// to prevent.
router.post("/runs/:id/security/override", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  const body = OverrideBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "A reason is required to override a security gate." });
    return;
  }
  // Outside the run's project the run does not exist (TA-5): 404, not the
  // policy's 403. Who may override inside it is the policy, unchanged.
  const readable = await runAccess(req.userId, params.data.id);
  if (!readable) {
    res.status(404).json({ error: "Run not found" });
    return;
  }
  try {
    const result = await overrideSecurityGate(params.data.id, body.data.reason, {
      userId: req.userId,
      teamId: req.teamId ?? null,
      teamRole: req.teamRole ?? null,
    });
    const o = result.override;
    // Self-contained on purpose: an auditor must be able to reconstruct what was
    // waved through without joining back to the run, whose scan can be overwritten.
    audit.log({
      userId: req.userId,
      teamId: readable.access.project.teamId ?? null,
      action: "aegis.gate_overridden",
      entityType: "run",
      entityId: params.data.id,
      metadata: {
        projectId: o.projectId,
        suggestionId: o.suggestionId,
        reason: o.reason,
        gateReason: o.gateReason,
        criticalCount: o.criticalCount,
        highCount: o.highCount,
        unscannedCount: o.unscannedCount,
        unscannedFiles: o.unscannedFiles,
        // filePath is optional on legacy single-file scan rows; drop the blanks
        // rather than recording an empty entry in the audit metadata.
        findingFiles: [...new Set(o.findingsSnapshot.map((f) => f.filePath).filter(Boolean))],
        triggeredBy: o.triggeredBy,
        overriddenBy: o.overriddenBy,
        sameActor: o.sameActor,
        secondApproverRequired: o.secondApproverRequired,
        statusReposted: o.statusReposted,
      },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
    res.status(201).json({ ...result, override: (await namedOverrides([result.override]))[0] });
  } catch (err) {
    if (err instanceof RunError) {
      res.status(err.status).json({ error: err.message, ...(err.failure ? { failure: err.failure } : {}) });
      return;
    }
    throw err;
  }
});

/**
 * Overrides recorded against a run, plus whether this caller may add one.
 * The policy comes from the same function the write path enforces, so the UI
 * cannot offer a button the API will refuse. Readable by any team member;
 * `policy.canOverride` is what gates the action.
 */
/**
 * An override as a page shows it (TA-8): who cleared the gate and who started
 * the run, by display name. The user ids are not sent; `sameActor` already
 * says whether they were one person.
 */
async function namedOverrides<T extends { overriddenBy: string; triggeredBy: string | null }>(rows: T[]) {
  const names = await namesFor(rows.flatMap((o) => [o.overriddenBy, o.triggeredBy].filter((x): x is string => x != null)));
  return rows.map(({ overriddenBy, triggeredBy, ...o }) => ({
    ...o,
    overriddenByName: names.get(overriddenBy) ?? "Another member",
    triggeredByName: triggeredBy ? (names.get(triggeredBy) ?? "Another member") : null,
  }));
}

router.get("/runs/:id/security/overrides", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  if (!(await runAccess(req.userId, params.data.id))) {
    res.status(404).json({ error: "Run not found" });
    return;
  }
  try {
    const policy = await getOverridePolicy(
      params.data.id,
      { userId: req.userId, teamId: req.teamId ?? null, teamRole: req.teamRole ?? null },
      { readChecked: true },
    );
    res.json({ overrides: await namedOverrides(await listOverridesForRun(params.data.id)), policy });
  } catch (err) {
    if (err instanceof RunError) {
      res.status(err.status).json({ error: err.message, ...(err.failure ? { failure: err.failure } : {}) });
      return;
    }
    throw err;
  }
});

export default router;
