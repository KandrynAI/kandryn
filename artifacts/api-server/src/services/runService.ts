import { and, eq, sql } from "drizzle-orm";
import { mGenerationRefusal } from "./edition.js";
import { mApplyContextFor } from "./mGen/mRunContext.js";
import { mStandardsTotals } from "./mGen/standardsChecks.js";
import { loadRunForPackages, mRunPackages, recordMPackages } from "./mGen/runPackages.js";
import { mPackageRunbookLines } from "./mGen/packagesCore.js";
import type { MRunPackages } from "../../../../shared/types/mPackages.js";
import { isMProfile, mStackLabel } from "../../../../shared/types/stack.js";
import { assembleMPlanContext } from "./mGen/context.js";
import { scrubMClaims, scrubMScoreBreakdown } from "./mGen/claims.js";
import { clerkClient } from "@clerk/express";
import {
  db,
  runsTable,
  tasksTable,
  suggestionsTable,
  suggestionFilesTable,
  projectsTable,
  changePlansTable,
} from "@workspace/db";
import * as audit from "./auditService.js";
import { GitService, type RepoTree } from "./gitService.js";
import { buildRepoPathBlock, selectRepoPaths } from "./repoPaths.js";
import { getRunRepository } from "./repoResolver.js";
import { loadSuggestionFiles } from "./suggestionFiles.js";
import { previewSuggestions, refreshPreviewAfterCommit } from "./preview/previewService.js";
import { STALE_BRANCH_MESSAGE, type ReappliedEdit } from "./commitResolver.js";
import { commitAtHead, committedFileUpdate } from "./pinnedCommit.js";
import {
  AIOrchestrator,
  SynthesisEngine,
  makeExistsCheck,
  pickAutoCommit,
  type AgentFailure,
  type ApplyContext,
  type FileReader,
} from "./aiService.js";
import { checkCoherence, buildRepoSymbolIndex, coherenceSupported, sameCoherenceLanguage, type RepoSymbolIndex } from "./coherence/index.js";
import { isGraphServable, queueRepoIndex } from "./graphifyService.js";
import { CODE_INDEX_CONTEXT_FILES, candidatesFromFinder, findRoutinesForRun, plannerCatalogBlock } from "./codeIndexRetrieval.js";
import { decidesPlan, worksOnProject } from "./accessCore.js";
import { projectAccess, projectActorFor } from "./access.js";
import { claimRunAction, displayName, releaseRunAction } from "./runClaims.js";
import { PR_TITLE_PREFIX } from "../../../../shared/types/branding.js";
import {
  runPlanning,
  assemblePlanContext,
  findSibling,
  PLAN_CONTEXT_CHAR_BUDGET,
  recordContextTruncation,
  loadCurrentPlanRow,
  loadPlanFiles,
  createPlanRevision,
  type RevisionFileInput,
  type PlanningSummary,
  type PlanDecline,
} from "./planningService.js";
import { describeStack } from "./stackPromptBuilder.js";
import type { GraphifyGraph } from "../../../../shared/types/graphifyGraph.js";
import type { ChangePlan } from "../../../../shared/types/changePlan.js";
import type { CodeSuggestion } from "../../../../shared/types/codeSuggestion.js";
import type { DevCopilotTask } from "../../../../shared/types/task.js";
import { gitWriteRefusal } from "./gitToken.js";
import {
  ConnectionMissingError,
  credentialProjectForRun,
  resolveProjectCredential,
  type CredentialActor,
} from "./projectCredentials.js";
import { pullRequestBody } from "./prAttribution.js";
import { requesterName } from "./requester.js";
import { sendRunCompleted, sendRunFailed, sendRunParked } from "./emailService.js";
import { actionBusyFailure, classifyRunError, describeFailure, storedFailures, type FailureCopy } from "./failureCopy.js";
import { confidenceReason } from "./confidence.js";
import { mConfidenceReason } from "./confidenceScore.js";
import { recordOverrideOutcome } from "./sequenceGate.js";
import { extractKeywords, dbTaskToDevCopilotTask } from "../routes/taskActions.js";
import { buildRunContextPack } from "./contextService.js";
import type { ContextManifest } from "./contextPack.js";
import { buildStyleGuideBlock, decideInjection, mergeUiStyleManifest } from "./uiStyle/styleGuide.js";
import { loadProfileForRun, markStaleIfStyling } from "./uiStyleService.js";
import type { StackProfile } from "../stack/detector.js";
import { createRunEmitter, NULL_EMITTER, type RunEventEmitter } from "./runEvents.js";
import { mIndexRefusal } from "./mGen/indexReady.js";
import { declineRunbook, type DeclineEntry } from "./mGen/decline.js";
import { failureReason } from "./runEventCore.js";
import { logger } from "../lib/logger.js";
import { readableGraph } from "../../../../shared/types/neverReadLists.js";

export class RunError extends Error {
  constructor(
    message: string,
    public status = 400,
    /** The fixed refusal copy when a connection is missing (TA-3). */
    public failure: FailureCopy | null = null,
    /** Extra fields for the response, never raw error text: the file a stale commit stopped on. */
    public details: { path?: string } | null = null,
  ) {
    super(message);
    this.name = "RunError";
  }
}

/**
 * The address a scheduled run's email goes to, or null when the person can no
 * longer read the project (TA-7): someone removed from the workspace while
 * their run was in flight is told nothing more about that workspace's work.
 */
async function primaryEmail(userId: string, projectId: number): Promise<string | null> {
  if (!(await projectAccess(userId, projectId))) return null;
  try {
    const user = await clerkClient.users.getUser(userId);
    return user.primaryEmailAddress?.emailAddress ?? user.emailAddresses[0]?.emailAddress ?? null;
  } catch {
    return null;
  }
}

// Cap on how many unchanged sibling files the coherence checker reads for its
// repo context — a change is coherent with the code around it, and reading the
// whole repo per run would be both slow and unnecessary.
const COHERENCE_CONTEXT_CAP = 40;

/**
 * Build the coherence checker's repo context: the UNCHANGED files that sit in
 * the same directories as a suggestion's changed files AND are in the same
 * coherence language (Phase 3; multi-language). These hold the sibling
 * interfaces/services/DTOs a multi-file change must stay coherent with. Bounded
 * and best-effort — any read failure just yields a smaller index (the checker
 * skips what it cannot resolve, never guesses).
 */
async function buildCoherenceRepoContext(
  suggestions: CodeSuggestion[],
  git: { fetchFilePaths: () => Promise<string[]>; fetchFileWithSha: FileReader },
): Promise<RepoSymbolIndex> {
  const changed = new Set<string>();
  for (const s of suggestions) for (const f of s.files) changed.add(f.filePath);
  const changedSupported = [...changed].filter(coherenceSupported);
  if (changedSupported.length === 0) return buildRepoSymbolIndex([]);

  const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/") + 1);

  let tree: string[];
  try {
    tree = await git.fetchFilePaths();
  } catch {
    return buildRepoSymbolIndex([]);
  }
  const siblings = tree
    .filter(
      (p) =>
        coherenceSupported(p) &&
        !changed.has(p) &&
        changedSupported.some((c) => dirOf(c) === dirOf(p) && sameCoherenceLanguage(c, p)),
    )
    .slice(0, COHERENCE_CONTEXT_CAP);

  const read = await Promise.all(
    siblings.map(async (p) => {
      const f = await git.fetchFileWithSha(p).catch(() => null);
      return f ? { filePath: p, content: f.content } : null;
    }),
  );
  return buildRepoSymbolIndex(read.filter((f): f is { filePath: string; content: string } => f !== null));
}

/**
 * Run the static coherence checker over each valid multi-file suggestion and
 * attach the result to `s.coherence` (Phase 3). Mutates in place — the caller
 * has already filtered to valid suggestions, which are references into `raw`, so
 * the result rides through synthesis and persistence. Single-file / non-C# /
 * repo-context-less runs are clean passes handled inside checkCoherence.
 */
async function attachCoherence(
  suggestions: CodeSuggestion[],
  git: { fetchFilePaths: () => Promise<string[]>; fetchFileWithSha: FileReader },
): Promise<void> {
  if (suggestions.length === 0) return;
  const repoContext = await buildCoherenceRepoContext(suggestions, git);
  for (const s of suggestions) s.coherence = checkCoherence(s.files, repoContext);
}

/**
 * The UI style guide for this run's generation prompt, or null (0042, PR-B).
 *
 * Compiled HERE rather than beside the part-1 context pack, because the
 * decision needs the change plan: the block only earns its 700 tokens when the
 * change actually touches interface files. That is also why the planner never
 * sees it — the plan is an input to this decision, not an output of it.
 *
 * Best-effort throughout. A profile that cannot be read, or a block that
 * cannot be built, leaves the run with exactly the prompt it had before the
 * feature existed.
 */
async function resolveStyleGuide(params: {
  runId: number;
  projectId: number;
  userId: string;
  /** Paths the plan will touch, or null when planning produced no plan. */
  plannedPaths: string[] | null;
  stackFrontend: string | null | undefined;
  workItemText: string;
  baseManifest: ContextManifest | null;
}): Promise<string | null> {
  const { runId, projectId, userId, plannedPaths, stackFrontend, workItemText, baseManifest } = params;
  try {
    const profile = await loadProfileForRun(projectId, userId);
    const decision = decideInjection({ profile, plannedPaths, stackFrontend, workItemText });
    if (!decision.inject || !profile) {
      logger.info({ runId, reason: decision.reason }, "UI style guide not injected");
      return null;
    }

    const block = buildStyleGuideBlock({
      framework: profile.framework,
      tokens: profile.tokens,
      components: profile.components,
      conventions: profile.conventions,
      exemplars: profile.exemplars,
    });
    if (!block.text) {
      logger.info({ runId, reason: "empty_profile" }, "UI style guide not injected");
      return null;
    }

    await db
      .update(runsTable)
      .set({
        contextManifest: mergeUiStyleManifest(baseManifest, {
          profileId: profile.id,
          revision: profile.revision,
          injected: true,
          approxTokens: block.approxTokens,
        }),
      })
      .where(eq(runsTable.id, runId))
      .catch((err) => logger.warn({ runId, err }, "Recording the UI style manifest failed"));

    logger.info(
      { runId, reason: decision.reason, revision: profile.revision, approxTokens: block.approxTokens, stale: profile.stale },
      "UI style guide injected",
    );
    return block.text;
  } catch (err) {
    logger.warn({ runId, err }, "UI style guide could not be built; generating without it");
    return null;
  }
}

/**
 * Run both agents (optionally against a change plan), rank the valid ones, and
 * persist every suggestion (invalid ones too, so the UI can show why) with its
 * change set. Shared by the initial run and the plan-revision regeneration.
 * New rows are non-superseded; the caller decides commit/all-invalid handling.
 */
/** The repository tree, fetched once and shared by everything in a run that needs it. */
function treeOnce(load: () => Promise<RepoTree>): () => Promise<RepoTree> {
  let tree: Promise<RepoTree> | null = null;
  return () => (tree ??= load());
}

/**
 * The "Files in this repository" block both generation prompts carry (Edit
 * reliability 2). Null when the tree cannot be read: the agents then get the
 * prompt they had before, and an edit to a missing path still fails safely.
 */
async function repoPathBlock(
  runId: number,
  loadTree: (() => Promise<RepoTree>) | undefined,
  plannedPaths: string[] | null,
  title: string,
  keywords: string[],
): Promise<string | null> {
  if (!loadTree) return null;
  try {
    const tree = await loadTree();
    const list = selectRepoPaths({ tree: tree.paths, treeTruncated: tree.truncated, plannedPaths, title, keywords });
    logger.info(
      { runId, shown: list.shownFiles, eligible: list.eligibleFiles, lines: list.lines.length, partial: list.partial, treeTruncated: tree.truncated },
      "Repository path list for generation",
    );
    return buildRepoPathBlock(list, plannedPaths !== null);
  } catch (err) {
    logger.warn({ runId, err }, "Repository path list unavailable — generating without it");
    return null;
  }
}

/**
 * The per-file generation context for a plan: the shared assembler for every
 * stack, or for an M run (M-3a) the M one, which adds the called labels and
 * the callers' lines inside the same budget and marks a cut with an M comment.
 */
async function assembleForPlan(
  plan: ChangePlan,
  fileReader: FileReader,
  tree: string[],
  mRun: Awaited<ReturnType<typeof mApplyContextFor>> | null,
): Promise<{ context: string; related: string | null; truncated: string[]; filesRead: number }> {
  if (!mRun) return { ...(await assemblePlanContext(plan, fileReader, tree)), related: null };
  return assembleMPlanContext(plan, fileReader, tree, await mRun.relatedFor(plan), findSibling, PLAN_CONTEXT_CHAR_BUDGET);
}

async function generateAndPersistSuggestions(params: {
  runId: number;
  /** The run OWNER, for the preview step's entitlement check — never the actor. */
  ownerUserId: string;
  /** The run's project, for the preview step's UI style profile. */
  projectId: number;
  orchestrator: AIOrchestrator;
  synth: SynthesisEngine;
  devTask: DevCopilotTask;
  codeContext: string;
  stack: StackProfile;
  fileReader?: FileReader;
  planInput?: { plan: ChangePlan; context: string; related?: string | null };
  contextPack?: string | null;
  styleGuide?: string | null;
  coherenceGit?: { fetchFilePaths: () => Promise<string[]>; fetchFileWithSha: FileReader };
  /** Timeline emitter (0044). Defaults to the identity emitter. */
  emitter?: RunEventEmitter;
  /** Path existence and which files the agents saw only in part (0058). */
  applyContext?: ApplyContext;
  /** The "Files in this repository" block (Edit reliability 2), or null. */
  fileList?: string | null;
}): Promise<{
  raw: CodeSuggestion[];
  ranked: CodeSuggestion[];
  validRaw: CodeSuggestion[];
  inserted: (typeof suggestionsTable.$inferSelect)[];
  failures: AgentFailure[];
}> {
  const { runId, ownerUserId, projectId, orchestrator, synth, devTask, codeContext, stack, fileReader, planInput, contextPack, styleGuide, coherenceGit, applyContext } =
    params;
  const emitter = params.emitter ?? NULL_EMITTER;
  const emit = emitter.emit.bind(emitter);

  const { suggestions: raw, failures } = await orchestrator.generateSuggestions(
    devTask,
    codeContext,
    stack,
    fileReader,
    planInput,
    contextPack,
    styleGuide,
    emit,
    applyContext,
    params.fileList,
  );

  // Only valid (cleanly-applied) suggestions reach Synthesia (1.4).
  const validRaw = raw.filter((s) => s.valid);
  // Static coherence check BEFORE ranking (Phase 3) — Synthesia folds it into
  // the weighted score and a failed check excludes a suggestion from being
  // Recommended. Best-effort: a checker/read failure leaves coherence unset,
  // which the scorer treats as neutral.
  if (coherenceGit) {
    const coherenceStart = Date.now();
    emit({ agent: "system", type: "stage.started", data: { stage: "coherence" } });
    try {
      await attachCoherence(validRaw, coherenceGit);
      for (const s of validRaw) {
        if (!s.coherence) continue;
        emit({
          agent: "system",
          type: "check.result",
          status: s.coherence.status === "failed" ? "warn" : "ok",
          data: { check: "coherence", outcome: s.coherence.status, findings: s.coherence.findings?.length },
        });
      }
      emit({
        agent: "system",
        type: "stage.completed",
        data: { stage: "coherence" },
        durationMs: Date.now() - coherenceStart,
      });
    } catch (err) {
      logger.warn({ runId, err }, "Coherence check failed — proceeding without it");
      emit({
        agent: "system",
        type: "stage.failed",
        data: { stage: "coherence", reason: "check_failed" },
        durationMs: Date.now() - coherenceStart,
      });
    }
  }
  const rankStart = Date.now();
  if (validRaw.length > 0) emit({ agent: "synthesia", type: "stage.started", data: { stage: "rank" } });
  const { suggestions: ranked, failure: rankFailure } =
    validRaw.length > 0
      ? await synth.synthesize(validRaw, stack, { title: devTask.title, acceptanceCriteria: devTask.acceptanceCriteria }, emit)
      : { suggestions: [], failure: null };
  // A failed rank already emitted its own stage.failed.
  if (validRaw.length > 0 && !rankFailure) {
    emit({
      agent: "synthesia",
      type: "stage.completed",
      data: { stage: "rank" },
      durationMs: Date.now() - rankStart,
    });
  }

  // Which agents dropped out (0039), and whether ranking did. Written HERE,
  // on every path that generates (the first run and a regeneration against a
  // revised plan alike), and written every time: a regeneration replaces the
  // previous attempt's list, so an agent that succeeded this time loses its
  // Failed tab instead of showing the last attempt's reason.
  // Only the CODE is stored. The raw message can quote a SQL statement, a
  // user id or a key fragment back, so it goes to the log with the run id
  // and nowhere else.
  const allFailures = rankFailure ? [...failures, rankFailure] : failures;
  for (const f of allFailures) {
    logger.error({ runId, agent: f.agent, code: f.code, message: f.message }, "Agent produced no suggestion");
  }
  await db.update(runsTable).set({ agentFailures: storedFailures(allFailures) }).where(eq(runsTable.id, runId));

  // Persist ALL suggestions, merging scores back onto the ranked/valid ones by
  // agent. Rows are index-aligned with `raw`.
  const scoreByAgent = new Map(ranked.map((r) => [r.agent, r]));
  const mStack = isMProfile(stack);
  let inserted: (typeof suggestionsTable.$inferSelect)[] = [];
  if (raw.length > 0) {
    inserted = await db
      .insert(suggestionsTable)
      .values(
        raw.map((s) => {
          const sc = scoreByAgent.get(s.agent);
          return {
            runId,
            agent: s.agent,
            // Exact generation model (governance item 2), from the orchestrator.
            model: s.model ?? null,
            explanation: s.explanation,
            language: s.language,
            score: sc?.score != null ? Math.round(sc.score) : null,
            recommendation: sc?.recommendation ?? null,
            // An M suggestion's ranking prose never calls it compliant,
            // correct or safe (M-3a).
            scoreBreakdown: mStack ? scrubMScoreBreakdown(sc?.scoreBreakdown ?? null) : (sc?.scoreBreakdown ?? null),
            scoreNarrative: mStack && sc?.scoreNarrative ? scrubMClaims(sc.scoreNarrative) : (sc?.scoreNarrative ?? null),
            // Static coherence (Phase 3). numeric column → store the 0–1 score
            // as a string; findings mirror the shared CoherenceFinding shape.
            coherenceScore: sc?.coherence ? String(sc.coherence.score) : null,
            coherenceStatus: sc?.coherence?.status ?? null,
            coherenceFindings: sc?.coherence?.findings ?? null,
            // Needed, not made by Kandryn (M-3a): M runs only.
            mNeeded: s.mNeeded ?? null,
          };
        }),
      )
      .returning();

    // Persist each suggestion's change set (0022/0023/0024/0026).
    const fileRows = inserted.flatMap((row, i) =>
      (raw[i]?.files ?? []).map((f) => ({
        suggestionId: row.id,
        seq: f.seq,
        op: f.op,
        filePath: f.filePath,
        content: f.content,
        hunks: (f.hunks ?? null) as typeof suggestionFilesTable.$inferInsert.hunks,
        sourceBlobSha: f.sourceBlobSha ?? null,
        diff: (f.diff ?? null) as typeof suggestionFilesTable.$inferInsert.diff,
        resolved: f.resolved,
        applyStatus: f.applyStatus,
        applyError: f.applyError ?? null,
        applyReason: f.applyReason ?? null,
        applyDetail: f.applyDetail ?? null,
        deviationReason: f.deviationReason ?? null,
        linesAdded: f.linesAdded,
        linesRemoved: f.linesRemoved,
      })),
    );
    if (fileRows.length > 0) await db.insert(suggestionFilesTable).values(fileRows);
  }
  // M (M-4): new fatal and new standard findings per candidate, for the
  // measurement harness. Advice only; nothing that commits reads it.
  if (mStack) await recordMStandards(runId, raw);
  // M (M-3d): the packages the plan and the candidates touch, for the harness.
  if (mStack) await recordMPackages(runId);

  // Change preview (PV-1): classify each suggestion's change set and store it.
  // Deliberately INSIDE this function rather than at each call site: every
  // suggestion row in the product is inserted above, so this is the one place a
  // future third caller cannot miss. Best effort — it never throws, never
  // rejects and never touches the run row.
  if (inserted.length > 0) {
    await previewSuggestions(
      inserted.map((r) => r.id),
      ownerUserId,
      stack,
      { projectId },
    );
  }

  return { raw, ranked, validRaw, inserted, failures };
}

/**
 * Finish an M run with no code change proposed (M-3c): a valid result, not a
 * failure. A planner decline is stored as one suggestion with no files (the
 * planner's call is a Claude one), so the page reads every decline the same
 * way; an agent's decline is already stored by generateAndPersistSuggestions.
 * The runbook is written here from the reasons and the needed list, with no
 * model call, and there is nothing to commit.
 */
async function finishDeclinedRun(params: {
  runId: number;
  emit: RunEventEmitter["emit"];
  runStart: number;
  usedGraphContext?: boolean;
  plannerDecline?: PlanDecline;
  agentDeclines?: CodeSuggestion[];
}): Promise<void> {
  const { runId, emit } = params;
  const entries: DeclineEntry[] = [];
  if (params.plannerDecline) {
    await db.insert(suggestionsTable).values({
      runId,
      agent: "claude",
      model: null,
      explanation: params.plannerDecline.reason,
      language: "mumps",
      score: null,
      recommendation: null,
      mNeeded: params.plannerDecline.needed,
    });
    entries.push({ who: "Planner", ...params.plannerDecline });
  }
  for (const s of params.agentDeclines ?? []) {
    entries.push({ who: agentDisplayName(s.agent), reason: s.explanation, needed: s.mNeeded ?? [] });
  }
  // M-3d: the packages the planner looked at, from the routine index. Best
  // effort: a failure leaves the runbook without the line.
  let packages: MRunPackages | null = null;
  try {
    const row = await loadRunForPackages(runId);
    if (row) packages = await mRunPackages(row, { declined: true });
  } catch (err) {
    logger.warn({ runId, err }, "Reading the M packages for a declined run failed");
  }
  await db
    .update(runsTable)
    .set({
      status: "succeeded",
      finishedAt: new Date(),
      ...(params.usedGraphContext !== undefined ? { usedGraphContext: params.usedGraphContext } : {}),
      runbook: declineRunbook(entries, packages ? mPackageRunbookLines(packages) : []),
      runbookStatus: "done",
    })
    .where(eq(runsTable.id, runId));
  // M-3d: the same packages, for the harness.
  if (packages) await recordMPackages(runId, packages);
  emit({
    agent: "system",
    type: "run.completed",
    data: { suggestions: 0, committed: false, declined: true },
    durationMs: Date.now() - params.runStart,
  });
}

/** How the run page names an agent. */
function agentDisplayName(agent: string): string {
  return agent === "claude" || agent === "antigravity" ? "Raptia" : agent === "openai" || agent === "copilot" ? "Fovea" : "Agent";
}

/**
 * Execute a run end-to-end (spec §5.1). Shared by manual (inline) and scheduled
 * (dispatcher) paths. Everything is scoped to run.userId — the dispatcher has no
 * request user. Persists suggestions; optionally auto-commits the top one.
 * Never throws: failures are captured on the run row.
 */
export async function executeRun(runId: number, opts?: { reusePlan?: boolean }): Promise<void> {
  const [run] = await db.select().from(runsTable).where(eq(runsTable.id, runId));
  if (!run) {
    logger.warn({ runId }, "executeRun: run not found");
    return;
  }
  if (run.status === "canceled" || run.status === "succeeded") return;

  const userId = run.userId;
  // Team scope for the plan audit entries + the project confidence threshold.
  const [proj] = run.projectId
    ? await db
        .select({
          teamId: projectsTable.teamId,
          confidenceThreshold: projectsTable.confidenceThreshold,
          pinnedClaudeModel: projectsTable.pinnedClaudeModel,
          pinnedOpenaiModel: projectsTable.pinnedOpenaiModel,
        })
        .from(projectsTable)
        .where(eq(projectsTable.id, run.projectId))
    : [];
  const teamId = proj?.teamId ?? null;
  const confidenceThreshold = proj?.confidenceThreshold != null ? Number(proj.confidenceThreshold) : 0.6;
  await db.update(runsTable).set({ status: "running", startedAt: new Date() }).where(eq(runsTable.id, runId));

  // Timeline (0044). Observe-only and best-effort: `emit` is synchronous and
  // swallows its own errors, so nothing below can fail or slow down because of
  // it. `close()` in the finally is the last flush.
  const emitter = createRunEmitter({ runId, userId, projectId: run.projectId });
  const emit = emitter.emit.bind(emitter);
  const runStart = Date.now();
  emit({
    agent: "system",
    type: "run.started",
    data: {
      trigger: run.trigger,
      triggerContext: run.triggerContext ?? undefined,
      autoCommit: run.autoCommit,
    },
  });
  // Set while the automatic commit is being written, so a failure there is
  // named as the repository host's answer on the timeline (TA-6).
  let inAutoCommit = false;

  try {
    const [workItem] = await db.select().from(tasksTable).where(eq(tasksTable.id, run.workItemId));
    if (!workItem) throw new Error("Work item not found");
    // Resolve the repo from the run's snapshot (runs.repository_id), falling back
    // to the project's binding via repositories.project_id (0020) — never the
    // deprecated projects.repository_id.
    const repo = await getRunRepository(run);
    if (!repo) throw new Error("No repository is connected to this run's project.");
    if (!repo.url) throw new Error("Repository needs reconfiguration — no URL is set. Set a valid repository URL and try again.");

    // M generation gate (M-1), the backstop behind the routes: a scheduled run,
    // a remediation or anything else that reaches here on an M repository
    // stops before any repository read or model call.
    const mRefusal = await mGenerationRefusal(run.projectId, repo.stackProfile, "generation");
    if (mRefusal) throw new ConnectionMissingError(mRefusal);
    const stack = repo.stackProfile as StackProfile;
    // An M run needs its routine index built (M-3c), the backstop behind the
    // route for a scheduled or queued run. Refused before any model call.
    if (isMProfile(stack)) {
      const indexRefusal = await mIndexRefusal(repo);
      if (indexRefusal) throw new RunError(describeFailure(indexRefusal).sentence, 409);
    }
    // M generation (M-3a): the index lookups, release settings and owned
    // packages a change to M routines is checked against. Null elsewhere.
    const mRun = isMProfile(stack) ? await mApplyContextFor(repo, run.projectId) : null;
    // Record the stack this run targets (surfaced in the run info strip) and log
    // it. Persisted early so even a later failure shows which stack was used.
    // M (M-3e): "VistA · M" or "M", never the detector's "unknown" fields.
    const stackDesc = isMProfile(stack) ? mStackLabel(stack) : describeStack(stack);
    logger.info({ runId, workItemId: workItem.id, stackDesc }, "Running agents with stack-aware prompt");
    await db.update(runsTable).set({ stackDesc }).where(eq(runsTable.id, runId));

    const contextStart = Date.now();
    emit({ agent: "system", type: "stage.started", data: { stage: "context" } });
    if (stackDesc) emit({ agent: "system", type: "context.read", data: { kind: "stack_profile" } });

    // Every connection comes from the run's PROJECT (TA-3): a shared project
    // spends its workspace's and nothing else, whoever created, started or
    // approved the run. Scheduled and auto-commit runs included. A missing
    // one stops the run here, before any model call, in failureCopy's words.
    const credProject = await credentialProjectForRun(run);
    const creds = await resolveProjectCredential(credProject, {
      kind: "repository",
      provider: repo.provider,
      write: run.autoCommit === true,
    });
    if (creds.refusal) throw new ConnectionMissingError(creds.refusal);
    const modelKeys = await resolveProjectCredential(credProject, { kind: "model" });
    if (modelKeys.refusal) throw new ConnectionMissingError(modelKeys.refusal);

    const effectiveDescription = run.refinePrompt
      ? `${workItem.description ?? ""}\n\nRefinement request: ${run.refinePrompt}`
      : workItem.description;
    const keywords = extractKeywords(workItem.title, effectiveDescription);
    // The routine index's answer for an M repository (M-2a); null for every
    // other stack, which then takes exactly the path it takes today.
    const routineLookup = await findRoutinesForRun(repo, { title: workItem.title, description: effectiveDescription });
    const foundRoutines = routineLookup?.routines ?? null;

    let codeContext = "";
    let usedGraphContext = false;
    // Files the no-plan context showed only in part (0058).
    let contextTruncated: string[] = [];
    // How many repository files reached the no-plan context (M-1).
    let contextFilesRead = 0;
    try {
      const git = await GitService.forRepo(repo.id, {
        githubToken: creds.githubToken,
        azureReposToken: creds.azureReposToken,
      });
      // Use the Graphify graph for precise, low-token context when one is loaded,
      // current, and its build succeeded (a stale graph — URL changed since the
      // build — is refused); otherwise fetchFileContextWithGraph falls back to
      // keywords.
      const graph =
        repo.graphJson && isGraphServable(repo.graphStatus, repo.graphBuiltAt)
          ? readableGraph(repo.graphJson as unknown as GraphifyGraph)
          : null;
      // An M repository with a routine index reads the routines it found
      // (M-2a); every other repository takes exactly the path it took before.
      const ctx =
        foundRoutines && foundRoutines.length > 0
          ? {
              ...(await git.fetchContextForPaths(foundRoutines.slice(0, CODE_INDEX_CONTEXT_FILES).map((f) => f.path))),
              usedGraph: false,
            }
          : await git.fetchFileContextWithGraph(String(workItem.id), keywords, stack, graph);
      codeContext = ctx.context;
      usedGraphContext = ctx.usedGraph;
      contextTruncated = ctx.truncated;
      contextFilesRead = ctx.filesRead;
      const usedIndex = Boolean(foundRoutines && foundRoutines.length > 0);
      emit({
        agent: "system",
        type: "context.read",
        data: {
          // An M run consults the routine index, never a graph (M-3c), even
          // when the index found nothing and files were read by keyword.
          kind: isMProfile(stack) ? "routine_index" : "repo_graph",
          retrievalMode: usedIndex ? "code_index" : ctx.usedGraph ? "graph" : "keyword",
        },
      });
    } catch (e) {
      // A run that cannot READ its repository is not a run with less context,
      // it is a run generating blind. This used to warn and carry on, so run
      // #42 produced confident suggestions against a repository it had never
      // seen and then reported success; the only trace was one amber timeline
      // event nobody had reason to read. Failing here is the same call 0039
      // made about a run whose every agent failed: better a run that says it
      // could not start than one that invents an answer.
      //
      // Note the distinction this relies on: fetchFileContextWithGraph
      // RETURNS an empty string when nothing matched the keywords, which is
      // normal and not an error. It only THROWS when the provider refused,
      // so reaching this catch means the repository was unreadable.
      logger.error({ runId, err: e }, "Run: repository could not be read");
      emit({
        agent: "system",
        type: "context.read",
        status: "failed",
        data: { kind: isMProfile(stack) ? "routine_index" : "repo_graph", retrievalMode: "unavailable" },
      });
      const refusal = gitWriteRefusal(creds, repo.provider, creds.actorIsAdmin);
      throw new RunError(
        refusal
          ? `Kandryn could not read ${repo.name}. ${refusal}`
          : `Kandryn could not read ${repo.name}. Check that the saved credentials still have access to it.`,
        424,
      );
    }

    // Reader so the orchestrator can apply edit hunks against current source
    // (Phase 1). Best-effort — a missing reader just makes edits fail to resolve.
    let fileReader: FileReader | undefined;
    // Same GitService, reused by the coherence checker to read unchanged sibling
    // files for its repo context (Phase 3).
    let coherenceGit: { fetchFilePaths: () => Promise<string[]>; fetchFileWithSha: FileReader } | undefined;
    // Whether a path exists, for refusing a create over an existing file
    // (0058). The tree is fetched only if a create needs it.
    let fileExists: ((path: string) => Promise<boolean>) | undefined;
    // The tree, fetched at most once for the planner, the path list, the
    // create check and the path repair (Edit reliability 2).
    let loadTree: (() => Promise<RepoTree>) | undefined;
    try {
      const gitRead = await GitService.forRepo(repo.id, {
        githubToken: creds.githubToken,
        azureReposToken: creds.azureReposToken,
      });
      fileReader = (path) => gitRead.fetchFileWithSha(path);
      loadTree = treeOnce(() => gitRead.fetchFileTree());
      fileExists = makeExistsCheck(loadTree, fileReader);
      coherenceGit = { fetchFilePaths: () => gitRead.fetchFilePaths(), fetchFileWithSha: (p) => gitRead.fetchFileWithSha(p) };
    } catch (e) {
      logger.warn({ runId, err: e }, "Run: file reader unavailable — edits cannot be resolved");
    }

    const orchestrator = new AIOrchestrator({
      anthropicApiKey: modelKeys.anthropic,
      openaiApiKey: modelKeys.openai,
      // Per-provider pinned model (governance item 2); undefined → provider default.
      claudeModel: proj?.pinnedClaudeModel ?? undefined,
      openaiModel: proj?.pinnedOpenaiModel ?? undefined,
    });
    const synth = new SynthesisEngine({ anthropicApiKey: modelKeys.anthropic });
    const devTask = dbTaskToDevCopilotTask({ ...workItem, description: effectiveDescription ?? null });

    // Project context (Project Context part 1): the item's ancestor chain,
    // compiled once and given to the planner and both generators, so the plan
    // and the implementation argue from the same background. Best-effort —
    // buildRunContextPack returns an empty pack rather than throwing, and the
    // manifest write is guarded, because background is an improvement to a run
    // and never a precondition for one.
    const contextPack = await buildRunContextPack({
      projectId: run.projectId,
      workItemId: workItem.id,
      fallbackUserId: userId,
      workItem: { title: workItem.title, acceptanceCriteria: devTask.acceptanceCriteria },
    });
    if (contextPack.manifest) {
      await db
        .update(runsTable)
        .set({ contextManifest: contextPack.manifest })
        .where(eq(runsTable.id, runId))
        .catch((err) => logger.warn({ runId, err }, "Recording the context manifest failed"));
    }
    // The manifest is already identifiers and counts only (0040), so the
    // timeline reads straight off it rather than re-deriving anything.
    for (const section of contextPack.manifest?.sections ?? []) {
      emit({
        agent: "system",
        type: "context.read",
        status: section.truncated ? "warn" : "info",
        data: {
          kind: section.kind === "parent_chain" ? "parent" : "document",
          included: section.included,
          available: section.available,
          truncated: section.truncated,
          refs: section.refs,
        },
      });
    }
    emit({
      agent: "system",
      type: "stage.completed",
      data: { stage: "context" },
      durationMs: Date.now() - contextStart,
    });

    // Change plan (Phase 2): plan which files the change touches before
    // generation, then feed the plan + per-file context to BOTH agents so they
    // implement the same plan (§2.1). Tree-primary — the graph only enhances
    // candidate quality when fresh, and its absence is not an error. Best-effort
    // and non-blocking: planning never fails the run; on any failure generation
    // falls back to the Phase 1 single-file path. Needs the Anthropic key (the
    // run would fail at generation without it anyway).
    let planInput: { plan: ChangePlan; context: string; related?: string | null } | undefined;
    let planSummary: PlanningSummary | undefined;
    // Planned files whose content was cut for the context budget (0058).
    let planTruncated: string[] = [];
    // How many repository files reached the plan context (M-1).
    let planFilesRead = 0;
    if (opts?.reusePlan) {
      // Approve path (Phase 4): generate against the already-parked plan without
      // re-planning or re-gating — the human approved this exact plan. Mark it
      // back to `ready` for the record.
      const planRow = await loadCurrentPlanRow(runId);
      if (planRow && fileReader) {
        const planFiles = await loadPlanFiles(planRow.id);
        const plan: ChangePlan = {
          files: planFiles.map((f) => ({ op: f.op, path: f.filePath, rationale: f.rationale, symbols: f.symbols ?? undefined })),
          notes: planRow.notes ?? undefined,
        };
        const tree = loadTree ? (await loadTree()).paths : [];
        const assembled = await assembleForPlan(plan, fileReader, tree, mRun);
        planInput = { plan, context: assembled.context, related: assembled.related };
        planTruncated = assembled.truncated;
        planFilesRead = assembled.filesRead;
        await db.update(changePlansTable).set({ status: "ready" }).where(eq(changePlansTable.id, planRow.id));
      }
    } else if (modelKeys.anthropic) {
      const planStart = Date.now();
      // The change planner is orchestration, not one of the six agents, so its
      // stage is attributed to `system` rather than to Raptia — even though the
      // call underneath is a Claude one.
      emit({ agent: "system", type: "stage.started", data: { stage: "plan" } });
      try {
        const gitPlan = await GitService.forRepo(repo.id, {
          githubToken: creds.githubToken,
          azureReposToken: creds.azureReposToken,
        });
        const repoTree = loadTree ? await loadTree() : await gitPlan.fetchFileTree();
        const tree = repoTree.paths;
        // Pass the RAW graph + its status/build time; runPlanning owns the
        // servability decision (isGraphServable) internally, so a stale graph
        // can never reach candidate retrieval even if a future caller forgets to
        // filter. A 'graph' retrievalMode therefore still means the graph is
        // current — the guarantee is structural, not this caller's convention.
        planSummary = await runPlanning({
          runId,
          projectId: run.projectId,
          userId,
          teamId,
          workItem: {
            title: workItem.title,
            description: effectiveDescription,
            acceptanceCriteria: devTask.acceptanceCriteria,
          },
          keywords,
          stack,
          tree,
          treeTruncated: repoTree.truncated,
          graph: readableGraph(repo.graphJson as unknown as GraphifyGraph | null),
          graphStatus: repo.graphStatus,
          graphBuiltAt: repo.graphBuiltAt,
          contextPack: contextPack.text || null,
          anthropicApiKey: modelKeys.anthropic,
          codeIndexCandidates: foundRoutines ? candidatesFromFinder(foundRoutines) : null,
          routineCatalog: plannerCatalogBlock(routineLookup),
        });
        logger.info({ runId, ...planSummary, plan: undefined, decline: planSummary.decline ? { needed: planSummary.decline.needed.length } : undefined }, "Change plan produced");

        // One event per planned file: the index, the op and the path. Never
        // `rationale`, which is the model's own prose about why.
        const planned = planSummary.plan?.files ?? [];
        planned.forEach((f, i) => {
          emit({
            agent: "system",
            type: "plan.step",
            data: { index: i + 1, total: planned.length, op: f.op, path: f.path },
          });
        });
        emit({
          agent: "system",
          type: planSummary.status === "ready" || planSummary.status === "declined" ? "stage.completed" : "stage.failed",
          data:
            planSummary.status === "ready"
              ? { stage: "plan", model: undefined }
              : planSummary.status === "declined"
                ? { stage: "plan", outcome: "declined" }
                : { stage: "plan", reason: planSummary.status, ...planSummary.detail },
          durationMs: Date.now() - planStart,
        });

        // Assemble the per-file generation context (full content for edits, a
        // convention sibling for creates) and hand the plan to both agents.
        if (planSummary.status === "ready" && planSummary.plan && planSummary.plan.files.length > 0 && fileReader) {
          const assembled = await assembleForPlan(planSummary.plan, fileReader, tree, mRun);
          if (planSummary.planId && assembled.truncated.length > 0) {
            await recordContextTruncation(planSummary.planId, assembled.truncated).catch((err) =>
              logger.warn({ runId, err }, "Recording context truncation failed"),
            );
          }
          planInput = { plan: planSummary.plan, context: assembled.context, related: assembled.related };
          planTruncated = assembled.truncated;
          planFilesRead = assembled.filesRead;
        }
      } catch (e) {
        logger.warn({ runId, err: e }, "Run: change planning failed — proceeding without a plan");
        emit({
          agent: "system",
          type: "stage.failed",
          data: { stage: "plan", reason: "planning_failed" },
          durationMs: Date.now() - planStart,
        });
      }
    }

    // Confidence gate (Phase 4): a freshly-planned `ready` plan whose confidence
    // is below the project threshold PARKS for human review — no generation.
    // Placed outside the planning try so a park-write error can't fall through
    // to generation. Runs with no `ready` plan (planning failed / no key) are
    // NOT gated — they fall to the Phase 1 single-file path (documented limit).
    // The approve path (reusePlan) skips the gate entirely.
    if (
      !opts?.reusePlan &&
      planSummary?.status === "ready" &&
      planSummary.confidenceScore != null &&
      planSummary.confidenceScore < confidenceThreshold
    ) {
      await db
        .update(changePlansTable)
        .set({ status: "awaiting_review" })
        .where(and(eq(changePlansTable.runId, runId), eq(changePlansTable.superseded, false)));
      await db
        .update(runsTable)
        .set({ status: "awaiting_review", usedGraphContext })
        .where(eq(runsTable.id, runId));
      logger.info(
        { runId, confidence: planSummary.confidenceScore, threshold: confidenceThreshold, weakest: planSummary.confidenceSignals?.weakestSignal },
        "Run parked awaiting review — confidence below threshold",
      );
      // The timeline ends here, with no terminal run event: the run has not
      // completed, it is waiting for a person. The score itself is deliberately
      // not emitted — the weights and the 0.6 default are uncalibrated, so a
      // number on a feed would read as more precise than it is.
      emit({
        agent: "system",
        type: "gate.result",
        status: "warn",
        data: {
          gate: "confidence",
          outcome: "parked",
          reason: planSummary.confidenceSignals?.weakestSignal,
        },
      });
      // A scheduled run is unattended, so notify the owner it parked (Phase 4
      // PR3). No auto-approval/retry — it waits for a human. Interactive runs
      // need no email: the user is already on the run page seeing the banner.
      if (run.trigger === "scheduled") {
        const email = await primaryEmail(userId, run.projectId);
        if (email) {
          await sendRunParked(email, {
            itemTitle: workItem.title,
            itemKey: workItem.externalId,
            runId,
            // M (M-3e): a plain sentence with no raw scores.
            reason: isMProfile(stack)
              ? mConfidenceReason(planSummary.confidenceSignals ?? null)
              : planSummary.confidenceSignals ? confidenceReason(planSummary.confidenceSignals) : "Low confidence in the retrieved file set.",
            confidencePct: Math.round(planSummary.confidenceScore * 100),
          }).catch((e) => logger.warn({ runId, err: e }, "Run-parked email failed"));
        }
      }
      return;
    }

    // M (M-3c): no plan, no generation. The planner found no routine change
    // right: the run finishes as "No code change proposed". The planner failed
    // (or could not run): the run stops here, and the page offers Re-run and
    // Edit plan. The generators never run without a plan on M.
    if (isMProfile(stack)) {
      if (planSummary?.decline && !opts?.reusePlan) {
        await finishDeclinedRun({
          runId,
          emit,
          runStart,
          usedGraphContext,
          plannerDecline: planSummary.decline,
        });
        return;
      }
      if (!planInput) throw new RunError(describeFailure("m_plan_failed").sentence, 422);
    }

    // UI style guide (0042): decided AFTER planning, because the plan's file
    // list is what says whether this change touches the interface at all.
    const styleGuide = await resolveStyleGuide({
      runId,
      projectId: run.projectId,
      userId,
      plannedPaths: planInput ? planInput.plan.files.map((f) => f.path) : null,
      stackFrontend: stack.frontend,
      workItemText: [workItem.title, effectiveDescription, devTask.acceptanceCriteria.join(" ")].filter(Boolean).join(" "),
      baseManifest: contextPack.manifest,
    });
    if (styleGuide) emit({ agent: "system", type: "context.read", data: { kind: "ui_style" } });

    // With a plan the agents see the plan context, otherwise the keyword one.
    // Zero files from the repository is recorded, not failed (M-1).
    await recordRepositoryFilesRead(runId, planInput ? planFilesRead : contextFilesRead, emit);

    const fileList = await repoPathBlock(
      runId,
      loadTree,
      planInput ? planInput.plan.files.map((f) => f.path) : null,
      workItem.title,
      keywords,
    );

    const { raw, ranked, validRaw, inserted, failures } = await generateAndPersistSuggestions({
      runId,
      ownerUserId: run.userId,
      projectId: run.projectId,
      orchestrator,
      synth,
      devTask,
      codeContext,
      stack,
      fileReader,
      planInput,
      contextPack: contextPack.text || null,
      styleGuide,
      coherenceGit,
      emitter,
      // With a plan the agents saw the plan context, not the keyword context.
      applyContext: {
        runId,
        exists: fileExists,
        truncatedPaths: new Set(planInput ? planTruncated : contextTruncated),
        m: mRun?.apply,
        tree: loadTree ? () => loadTree!().catch(() => null) : undefined,
      },
      fileList,
    });

    // Agent and ranking failures were recorded inside
    // generateAndPersistSuggestions, on this path and on regeneration alike.

    // No agent answered at all. Previously this fell through to "succeeded"
    // with zero suggestions — a run that did nothing and said it was fine.
    if (raw.length === 0) {
      throw new Error(
        failures.length > 0
          ? `No agent produced a suggestion.\n\n${failures.map((f) => `${f.agent}: ${f.code}`).join("\n")}`
          : "No agent produced a suggestion.",
      );
    }

    // M (M-3c): no candidate proposes a change that applies, and at least one
    // agent declined. A valid result: "No code change proposed".
    if (isMProfile(stack) && validRaw.length === 0 && raw.some((s) => s.mDeclined)) {
      await finishDeclinedRun({ runId, emit, runStart, usedGraphContext, agentDeclines: raw.filter((s) => s.mDeclined) });
      return;
    }

    // Both agents produced changes that could not be applied — fail the run with
    // the specific reasons rather than committing anything (1.4).
    if (raw.length > 0 && validRaw.length === 0) {
      const reasons = raw
        .flatMap((s) => s.files.filter((f) => f.applyStatus === "failed").map((f) => f.applyError))
        .filter(Boolean)
        .join("\n\n");
      throw new Error(`No suggestion could be applied to the repository.\n\n${reasons}`);
    }

    let prUrl: string | null = null;
    let commitHash: string | null = null;
    let committedSuggestionId: number | null = null;
    let autoReapplied: ReappliedEdit[] = [];
    let autoCommittedPaths: string[] = [];
    if (run.autoCommit && ranked.length > 0) {
      // Only the Recommended suggestion is auto-committed. The coherence
      // exclusion rule guarantees a failed suggestion is never Recommended, so
      // when every suggestion failed the check there is no Recommended one and
      // auto-commit is skipped — even in a single-suggestion run (Phase 3). The
      // status re-check below is belt-and-suspenders on that guarantee.
      // An UNSCORED suggestion (ranking failed) is never auto-committed either:
      // the run finishes with its suggestions for a person to review, and the
      // run page says why.
      const top = pickAutoCommit(ranked) ?? undefined;
      // `inserted` is aligned with `raw`; find the persisted row for the chosen agent.
      const insertedIdx = top ? raw.findIndex((s) => s.agent === top.agent) : -1;
      if (top && top.coherence?.status !== "failed") {
        const commitStart = Date.now();
        inAutoCommit = true;
        emit({ agent: "system", type: "stage.started", data: { stage: "commit" } });
        const git = await GitService.forRepo(repo.id, {
          githubToken: creds.githubToken,
          azureReposToken: creds.azureReposToken,
        });
        // Refuse before writing. Without this the client is built
        // unauthenticated and the provider answers 404, which reads as a
        // missing branch rather than a missing credential.
        const autoRefusal = gitWriteRefusal(creds, repo.provider, creds.actorIsAdmin);
        if (autoRefusal) throw new Error(autoRefusal);
        // Every file read at one commit of the default branch and the commit
        // built on exactly that commit (commitAtHead), as on a manual commit.
        const branchName = `task/${workItem.id}`;
        const pinned = await commitAtHead(git, top.files, {
          taskId: String(workItem.id),
          message: `Kandryn: ${workItem.title}`,
          creds,
          provider: repo.provider,
          actorIsAdmin: creds.actorIsAdmin,
          noReapply: isMProfile(repo.stackProfile),
        });
        if (!pinned.ok) {
          if (pinned.code === "git_refused") throw new Error(pinned.message);
          if (pinned.code === "commit_file_changed") {
            throw new Error(
              `${STALE_BRANCH_MESSAGE} ${pinned.path} moved (${pinned.reason}). Re-run to regenerate against the latest code.`,
            );
          }
          // Stored as the run's error, and read back by classifyRunError.
          throw new Error(describeFailure(pinned.code).sentence);
        }
        commitHash = pinned.commitHash;
        autoReapplied = pinned.reapplied;
        autoCommittedPaths = pinned.files.map((f) => f.path);
        prUrl = await git.createPullRequest({
          title: `${PR_TITLE_PREFIX} ${workItem.title}`,
          body: pullRequestBody(
            `Auto-generated by Kandryn (run #${runId}).`,
            commitHash,
            await requesterName(run.runByUserId ?? run.userId),
          ),
          head: branchName,
          base: git.defaultBranch,
        });
        committedSuggestionId = inserted[insertedIdx]?.id ?? null;
        await db.update(tasksTable).set({ status: "review", linkedCommit: commitHash }).where(eq(tasksTable.id, workItem.id));
        if (committedSuggestionId != null) {
          await recordCommittedContent(db, committedSuggestionId, autoReapplied);
          // The preview follows what was committed, as the scan does. Best effort.
          await refreshPreviewAfterCommit(committedSuggestionId, run.projectId, run.userId, autoReapplied.map((e) => e.path));
        }
        // The repo changed — schedule a Graphify re-index so future runs use a
        // fresh graph (Phase 3). QUEUED rather than dispatched now (0048): the
        // graph is read by the NEXT run, minutes or hours away, so an outbound
        // request to the microservice buys this commit nothing and could only
        // delay or fail the response the user is waiting on. The cron
        // dispatcher starts it. Awaited, because the claim it writes is what
        // the duplicate-index guard reads. No-op if indexing is unconfigured.
        await queueRepoIndex(repo.id, run.userId, logger);
        // A committed styling change means the stored UI style profile no
        // longer describes the repository (0042). Fire-and-forget, and never a
        // re-extraction: the tab offers Re-extract and a human decides.
        markStaleIfStyling(run.projectId, autoCommittedPaths);
        inAutoCommit = false;
        emit({
          agent: "system",
          type: "stage.completed",
          data: { stage: "commit" },
          durationMs: Date.now() - commitStart,
        });
      }
    }

    await db
      .update(runsTable)
      .set({ status: "succeeded", finishedAt: new Date(), prUrl, commitHash, committedSuggestionId, usedGraphContext })
      .where(eq(runsTable.id, runId));

    emit({
      agent: "system",
      type: "run.completed",
      data: {
        suggestions: ranked.length,
        topScore: ranked[0]?.score ?? undefined,
        committed: committedSuggestionId != null,
        prUrl: prUrl ?? undefined,
        commitHash: commitHash ?? undefined,
      },
      durationMs: Date.now() - runStart,
    });

    // If this run was authorised past a run-order warning, record how it went.
    // A no-op for the overwhelming majority of runs, which nobody overrode.
    if (committedSuggestionId != null) {
      recordOverrideOutcome(runId, "committed", { autoCommit: true });
      // An auto commit is the act of whoever started the run with auto
      // commit on (TA-5), scheduled or not, as the pull request already says.
      audit.log({
        userId: run.runByUserId ?? run.userId,
        teamId,
        action: "run.committed",
        entityType: "run",
        entityId: runId,
        metadata: { autoCommit: true, prUrl },
      });
    }

    if (run.trigger === "scheduled") {
      const email = await primaryEmail(userId, run.projectId);
      if (email) {
        await sendRunCompleted(email, {
          itemTitle: workItem.title,
          itemKey: workItem.externalId,
          runId,
          agentCount: ranked.length,
          topScore: ranked[0]?.score ?? null,
          prUrl,
        }).catch((e) => logger.warn({ runId, err: e }, "Run-completed email failed"));
      }
    }
  } catch (err) {
    // Drizzle wraps the driver error and its message is just "Failed query: …";
    // append the underlying cause (e.g. the pg message) so the run error is
    // actually diagnosable in the UI.
    const base = err instanceof Error ? err.message : String(err);
    const cause = err instanceof Error && err.cause instanceof Error ? ` — ${err.cause.message}` : "";
    const msg = `${base}${cause}`.slice(0, 1000);
    logger.error({ runId, err }, "Run failed");
    await db.update(runsTable).set({ status: "failed", finishedAt: new Date(), error: msg }).where(eq(runsTable.id, runId));
    // A reason CODE, never `msg`: that string concatenates
    // `suggestion_files.apply_error`, which embeds the model's own failed
    // search text. The full message stays on the run row, where the error
    // panel already renders it under identical authorization.
    emit({
      agent: "system",
      type: "run.failed",
      data: inAutoCommit
        ? { reason: failureReason(err, { duringCommit: true }), stage: "commit" }
        : { reason: failureReason(err) },
      durationMs: Date.now() - runStart,
    });
    recordOverrideOutcome(runId, "failed");
    if (run.trigger === "scheduled") {
      const [wi] = await db.select({ title: tasksTable.title }).from(tasksTable).where(eq(tasksTable.id, run.workItemId));
      const email = await primaryEmail(run.userId, run.projectId);
      if (email) {
        // The fixed sentence and action for this failure, never `msg`: it can
        // carry SQL, a user id or a provider's reply.
        const failure = describeFailure(classifyRunError(msg));
        await sendRunFailed(email, { itemTitle: wi?.title ?? "work item", runId, failure }).catch((e) =>
          logger.warn({ runId, err: e }, "Run-failed email failed"),
        );
      }
    }
  } finally {
    // The last flush, on every exit: success, failure, and the park that
    // returns from inside the try. `close()` resolves even when the write
    // failed, so this cannot turn a finished run into a rejected promise.
    await emitter.close();
  }
}

// ---------------------------------------------------------------------------
// Confidence-gate exits (Phase 4). Edit-then-approve reuses reviseAndRegenerate.
// ---------------------------------------------------------------------------

/**
 * Approve a parked (awaiting_review) run: generate against the already-scored
 * plan exactly as a `ready` plan would, without re-planning or re-gating.
 * Validates state synchronously (throws RunError for the route), then runs
 * generation in the background (executeRun never throws).
 */
/** Who is acting on an awaiting_review run (from the request). */
export interface ReviewActor {
  userId: string;
  teamId: number | null;
  teamRole: "admin" | "member" | null;
}
export interface ApprovalResult {
  triggeredBy: string | null;
  approvedBy: string;
  secondApproverRequired: boolean;
}

/**
 * Who may decide this parked run (TA-5). Decided from the run's PROJECT: a
 * caller who cannot read it is told the run does not exist. With the
 * project's second approver rule off, anyone who works on the project; with
 * it on, unchanged (`decidesPlan`). Throws RunError 404 for an outsider.
 */
async function reviewContext(run: typeof runsTable.$inferSelect, actor: ReviewActor) {
  const access = await projectAccess(actor.userId, run.projectId);
  if (!access) throw new RunError("Run not found", 404);
  // The role is the caller's in the PROJECT's workspace, whatever workspace
  // they last joined.
  return decidesPlan(
    run,
    { teamId: access.project.teamId, requireSecondApprover: access.project.requireSecondApprover },
    await projectActorFor(actor.userId, access),
    worksOnProject(access),
  );
}

/** The second approver rule's refusal, or null (shared by approve and edit-then-approve). */
function secondApproverRefusal(
  ctx: { authorized: boolean; requireSecond: boolean; triggeredBy: string | null },
  actor: ReviewActor,
  verb: "approve" | "reject",
): RunError | null {
  if (!ctx.authorized) return new RunError(`You are not authorized to ${verb} this run.`, 403);
  if (verb === "approve" && ctx.requireSecond && ctx.triggeredBy && ctx.triggeredBy === actor.userId) {
    return new RunError("This run was triggered by you; a different approver is required.", 403);
  }
  return null;
}

export async function approvePlan(runId: number, actor: ReviewActor): Promise<ApprovalResult> {
  const [run] = await db.select().from(runsTable).where(eq(runsTable.id, runId));
  if (!run) throw new RunError("Run not found", 404);
  if (run.status !== "awaiting_review") throw new RunError("This run is not awaiting review.", 409);

  const ctx = await reviewContext(run, actor);
  const { requireSecond, triggeredBy } = ctx;
  const refusal = secondApproverRefusal(ctx, actor, "approve");
  if (refusal) throw refusal;

  // Record the approver and leave the run `queued`; the approve route then
  // claims and starts it in the same request (run safety 2). `queued` is
  // already the "claimed, not yet started" status and the run page counts it
  // as in progress, so the parked banner clears on the next refetch.
  //
  // Generation is deliberately NOT started here. This was a fire-and-forget
  // `void executeRun(...)` after the response, which does not survive on
  // serverless: the invocation ends when the route answers, the container is
  // frozen, and generation died mid-model-call — leaving the run `running`
  // until the dispatcher's 20-minute sweep failed it with a timeout message
  // that described neither the cause nor the remedy. The remediation path
  // already records the same reasoning (routes/runs.ts, STEP C).
  //
  // Conditional on the run still being parked (TA-5): of two people approving
  // at once, one records the decision and the other is told it was taken.
  const approved = await db
    .update(runsTable)
    .set({ status: "queued", approvedByUserId: actor.userId, approvedAt: new Date() })
    .where(and(eq(runsTable.id, runId), eq(runsTable.status, "awaiting_review")))
    .returning({ id: runsTable.id });
  if (approved.length === 0) throw new RunError("Someone has already decided this plan.", 409);
  return { triggeredBy, approvedBy: actor.userId, secondApproverRequired: requireSecond };
}

/**
 * Reject a parked run: it ends cleanly with NO suggestions and no partial state.
 * The run becomes `canceled` (a human declining a plan — distinct from `failed`,
 * a technical error). Nothing downstream (Aegis/Veria/Narratia/tests) runs, as
 * all guard on committedSuggestionId, which is never set. Rejecting is not a
 * conflict of interest, so the trigger-er may reject their own run.
 */
export async function rejectPlan(runId: number, actor: ReviewActor): Promise<void> {
  const [run] = await db.select().from(runsTable).where(eq(runsTable.id, runId));
  if (!run) throw new RunError("Run not found", 404);
  if (run.status !== "awaiting_review") throw new RunError("This run is not awaiting review.", 409);

  const refusal = secondApproverRefusal(await reviewContext(run, actor), actor, "reject");
  if (refusal) throw refusal;

  const rejected = await db
    .update(runsTable)
    .set({ status: "canceled", finishedAt: new Date() })
    .where(and(eq(runsTable.id, runId), eq(runsTable.status, "awaiting_review")))
    .returning({ id: runsTable.id });
  if (rejected.length === 0) throw new RunError("Someone has already decided this plan.", 409);
}

/**
 * Bring a committed suggestion's file rows to what was committed, for the
 * edits the commit re-applied onto newer code (committedFileUpdate). A no-op
 * when nothing was re-applied, which is nearly always.
 */
async function recordCommittedContent(
  exec: Pick<typeof db, "update">,
  suggestionId: number,
  reapplied: ReappliedEdit[],
): Promise<void> {
  for (const edit of reapplied) {
    const u = committedFileUpdate(edit);
    await exec
      .update(suggestionFilesTable)
      .set({ ...u, diff: u.diff as typeof suggestionFilesTable.$inferInsert.diff })
      .where(and(eq(suggestionFilesTable.suggestionId, suggestionId), eq(suggestionFilesTable.filePath, edit.path)));
  }
}

/**
 * Commit a persisted suggestion (spec §3.3 POST /runs/:id/commit). Creates a
 * branch, commits the suggestion, opens a PR, moves the work item to review.
 */
export async function commitFromSuggestion(
  userId: string,
  runId: number,
  suggestionId: number,
  commitMessage?: string,
  override?: boolean,
  /**
   * Who pressed Commit. Only words a refusal (their role in the PROJECT's
   * workspace, TA-3) and names them on the pull request; the connection is
   * always the project's.
   */
  actor?: CredentialActor,
): Promise<{ commitHash: string; prUrl: string }> {
  // Access was decided by the route on the run's project (TA-5), and the
  // route holds the run's commit claim for the length of this call.
  const [run] = await db.select().from(runsTable).where(eq(runsTable.id, runId));
  if (!run) throw new RunError("Run not found", 404);

  const [sug] = await db
    .select()
    .from(suggestionsTable)
    .where(and(eq(suggestionsTable.id, suggestionId), eq(suggestionsTable.runId, runId)));
  if (!sug) throw new RunError("Suggestion not found", 404);
  // A suggestion an edited plan replaced is kept for the record and is never
  // committed: what the reviewer sees is the current revision.
  if (sug.superseded) throw new RunError("That suggestion was replaced when the plan was edited. Choose one of the current suggestions.", 409);
  // The change set lives in suggestion_files (0022), not sug.code/file_path.
  const sugFiles = await loadSuggestionFiles(sug.id);
  if (sugFiles.length === 0) throw new RunError("Suggestion has no files to commit.", 422);
  // An invalid suggestion (an edit that didn't apply) can never be committed (1.4).
  if (sugFiles.some((f) => f.applyStatus === "failed")) {
    throw new RunError("This suggestion could not be applied to the repository and cannot be committed.", 409);
  }
  // A suggestion that FAILED the coherence check can only be committed with an
  // explicit override (Phase 3) — the UI disables the commit button and asks the
  // user to confirm before sending override.
  if (sug.coherenceStatus === "failed" && !override) {
    throw new RunError(
      "This suggestion failed the coherence check. Review the findings, then confirm to commit anyway.",
      409,
    );
  }

  const [workItem] = await db.select().from(tasksTable).where(eq(tasksTable.id, run.workItemId));
  if (!workItem) throw new RunError("Work item not found", 404);
  // Resolve via the run's repository snapshot (0020), not projects.repository_id,
  // so the commit lands in the same repo the code was generated against.
  const repo = await getRunRepository(run);
  if (!repo) throw new RunError("No repository is connected to this run's project.", 422);
  if (!repo.url) throw new RunError("Repository needs reconfiguration — set a valid repository URL and try again.", 400);
  // M (M-3c): a candidate ranking never scored is never committed. Decided
  // from the stored row, so a direct request is refused like the page.
  if (isMProfile(repo.stackProfile) && sug.score == null) {
    const failure = describeFailure("m_not_scored");
    throw new RunError(failure.sentence, 409, failure);
  }

  const creds = await resolveProjectCredential(
    await credentialProjectForRun(run),
    { kind: "repository", provider: repo.provider, write: true },
    actor ?? { userId },
  );
  if (creds.refusal) throw new RunError(creds.refusal.sentence, 424, creds.refusal);
  const git = await GitService.forRepo(repo.id, {
    githubToken: creds.githubToken,
    azureReposToken: creds.azureReposToken,
  });
  const branchName = `task/${workItem.id}`;
  // Read the default branch's head once and every file at that commit, then
  // write on top of exactly that commit (commitAtHead). The strict
  // re-application in resolveCommitFiles is unchanged: a stored edit that no
  // longer matches exactly once is refused, never remapped; a create whose
  // path now exists is refused; nothing is written until every file resolved.
  // Refuse before writing, with the remedy. This is the exact failure seen on
  // run #42: no token resolved, an anonymous client was built, and GitHub
  // answered 404 with a documentation link about git refs.
  const refusal = gitWriteRefusal(creds, repo.provider, creds.actorIsAdmin);
  if (refusal) throw new RunError(refusal, 424);
  const pinned = await commitAtHead(git, sugFiles, {
    taskId: String(workItem.id),
    message: commitMessage ?? `Kandryn: ${workItem.title}`,
    creds,
    provider: repo.provider,
    actorIsAdmin: creds.actorIsAdmin,
    noReapply: isMProfile(repo.stackProfile),
  });
  if (!pinned.ok) {
    if (pinned.code === "git_refused") throw new RunError(pinned.message, 424);
    const failure = describeFailure(pinned.code);
    if (pinned.code === "commit_head_moved") {
      logger.warn({ runId, suggestionId }, "Commit refused: the default branch moved while it was prepared");
      throw new RunError(failure.sentence, 409, failure);
    }
    // The reason is the patch engine's own text: logged with the run id, never sent.
    logger.warn({ runId, suggestionId, path: pinned.path, reason: pinned.reason, code: pinned.code }, "Commit refused at the file check");
    throw new RunError(failure.sentence, 409, failure, { path: pinned.path });
  }
  const { commitHash } = pinned;
  const prUrl = await git.createPullRequest({
    title: `${PR_TITLE_PREFIX} ${workItem.title}`,
    body: pullRequestBody(`Kandryn suggestion (run #${runId}).`, commitHash, await requesterName(actor?.userId ?? userId)),
    head: branchName,
    base: git.defaultBranch,
  });

  await db.transaction(async (tx) => {
    await tx.update(tasksTable).set({ status: "review", linkedCommit: commitHash }).where(eq(tasksTable.id, workItem.id));
    await tx
      .update(runsTable)
      .set({ prUrl, commitHash, committedSuggestionId: sug.id })
      .where(eq(runsTable.id, runId));
    // What the review, security scan and runbook read is what was committed.
    await recordCommittedContent(tx, sug.id, pinned.reapplied);
  });
  // The preview follows what was committed, as the scan does. After the
  // transaction and best effort: it never fails the commit.
  await refreshPreviewAfterCommit(sug.id, run.projectId, run.userId, pinned.reapplied.map((e) => e.path));
  // The repo changed — schedule a Graphify re-index (Phase 3). Queued, as in
  // executeRun above.
  await queueRepoIndex(repo.id, run.userId, logger);
  markStaleIfStyling(run.projectId, pinned.files.map((f) => f.path));
  recordOverrideOutcome(runId, "committed", { autoCommit: false });
  return { commitHash, prUrl };
}

/**
 * M-1: a run whose agents are about to generate without having seen any file
 * from the repository is recorded, never failed. The manifest gets
 * `repositoryFilesRead: 0` (a count, nothing else), which the run page reads
 * as an amber note, and the timeline gets one amber entry. When files were
 * read, a 0 left by an earlier attempt on the same run is removed; a run that
 * never had one is not touched. Best effort: a write failure is logged and
 * never stops the run.
 */
/**
 * The M standards checker's per-run counts (M-4), on `context_manifest.mStandards`:
 * new fatal and new standard findings, summed and per candidate. Counts only.
 * Best effort: a failure here never touches the run.
 */
export async function recordMStandards(runId: number, raw: CodeSuggestion[]): Promise<void> {
  try {
    const totals = mStandardsTotals(raw.map((s) => ({ agent: s.agent, files: s.files })));
    await db.execute(sql`
      UPDATE runs
         SET context_manifest = jsonb_set(
               (CASE WHEN jsonb_typeof(context_manifest) = 'object' THEN context_manifest ELSE jsonb_build_object(
                 'version', 2, 'compiledAt', ${new Date().toISOString()}::text, 'budgetTokens', 0,
                 'usedTokens', 0, 'truncated', false, 'sections', '[]'::jsonb) END),
               '{mStandards}', ${JSON.stringify(totals)}::jsonb)
       WHERE id = ${runId}`);
  } catch (err) {
    logger.warn({ runId, err }, "Recording the M standards counts failed");
  }
}

export async function recordRepositoryFilesRead(
  runId: number,
  filesRead: number,
  emit: (e: Parameters<ReturnType<typeof createRunEmitter>["emit"]>[0]) => void,
): Promise<void> {
  try {
    if (filesRead > 0) {
      await db.execute(sql`
        UPDATE runs SET context_manifest = context_manifest - 'repositoryFilesRead'
         WHERE id = ${runId} AND context_manifest ? 'repositoryFilesRead'`);
      return;
    }
    // An empty version-2 manifest when the run has none yet. The column
    // defaults to a JSON null, not SQL NULL, so "none" is anything that is not
    // an object; the fallback is built in SQL for the same reason.
    await db.execute(sql`
      UPDATE runs
         SET context_manifest = jsonb_set(
               (CASE WHEN jsonb_typeof(context_manifest) = 'object' THEN context_manifest ELSE jsonb_build_object(
                 'version', 2, 'compiledAt', ${new Date().toISOString()}::text, 'budgetTokens', 0,
                 'usedTokens', 0, 'truncated', false, 'sections', '[]'::jsonb) END),
               '{repositoryFilesRead}', '0'::jsonb)
       WHERE id = ${runId}`);
    logger.warn({ runId }, "Run generating without reading any repository file");
    emit({ agent: "system", type: "context.read", status: "warn", data: { kind: "repo_files", included: 0 } });
  } catch (err) {
    logger.warn({ runId, err }, "Recording that no repository file was read failed");
  }
}

// ---------------------------------------------------------------------------
// Plan revision + regeneration (Phase 2 PR3, §3.2)
// ---------------------------------------------------------------------------

/**
 * Regenerate a run's suggestions against a (user-edited) plan, in the
 * background. Never throws — a failure lands on the run row. Does not
 * auto-commit; the user reviews and commits the new suggestions.
 */
async function regenerateFromPlan(
  run: typeof runsTable.$inferSelect,
  plan: ChangePlan,
  planId: number,
): Promise<void> {
  const runId = run.id;
  // The second generation path gets the same timeline as the first (0044). It
  // continues the existing run's sequence rather than starting a new one, so a
  // revised run reads as one story: planned, parked, revised, generated again.
  const emitter = createRunEmitter({ runId, userId: run.userId, projectId: run.projectId });
  const emit = emitter.emit.bind(emitter);
  const runStart = Date.now();
  emit({ agent: "system", type: "run.started", data: { trigger: run.trigger, triggerContext: "revision" } });
  try {
    const [workItem] = await db.select().from(tasksTable).where(eq(tasksTable.id, run.workItemId));
    if (!workItem) throw new Error("Work item not found");
    const repo = await getRunRepository(run);
    if (!repo) throw new Error("No repository is connected to this run's project.");
    // M generation gate (M-1), as in executeRun.
    const mRefusal = await mGenerationRefusal(run.projectId, repo.stackProfile, "generation");
    if (mRefusal) throw new ConnectionMissingError(mRefusal);
    const stack = repo.stackProfile as StackProfile;
    // The routine index (M-3c), as in executeRun.
    if (isMProfile(stack)) {
      const indexRefusal = await mIndexRefusal(repo);
      if (indexRefusal) throw new RunError(describeFailure(indexRefusal).sentence, 409);
    }
    // M generation (M-3a): the index lookups, release settings and owned
    // packages a change to M routines is checked against. Null elsewhere.
    const mRun = isMProfile(stack) ? await mApplyContextFor(repo, run.projectId) : null;
    // The run's project's connections (TA-3), as in executeRun.
    const credProject = await credentialProjectForRun(run);
    const creds = await resolveProjectCredential(credProject, { kind: "repository", provider: repo.provider });
    if (creds.refusal) throw new ConnectionMissingError(creds.refusal);
    const modelKeys = await resolveProjectCredential(credProject, { kind: "model" });
    if (modelKeys.refusal) throw new ConnectionMissingError(modelKeys.refusal);

    const git = await GitService.forRepo(repo.id, {
      githubToken: creds.githubToken,
      azureReposToken: creds.azureReposToken,
    });
    const fileReader: FileReader = (p) => git.fetchFileWithSha(p);
    const loadTree = treeOnce(() => git.fetchFileTree());
    const tree = (await loadTree()).paths;
    const assembled = await assembleForPlan(plan, fileReader, tree, mRun);
    if (assembled.truncated.length > 0) {
      await recordContextTruncation(planId, assembled.truncated).catch((err) =>
        logger.warn({ runId, err }, "Recording context truncation failed"),
      );
    }

    const effectiveDescription = run.refinePrompt
      ? `${workItem.description ?? ""}\n\nRefinement request: ${run.refinePrompt}`
      : workItem.description;
    const devTask = dbTaskToDevCopilotTask({ ...workItem, description: effectiveDescription ?? null });
    // Same background the first generation had — a regeneration against an
    // edited plan must not quietly know less than the run it replaces.
    const contextPack = await buildRunContextPack({
      projectId: run.projectId,
      workItemId: workItem.id,
      fallbackUserId: run.userId,
      workItem: { title: workItem.title, acceptanceCriteria: devTask.acceptanceCriteria },
    });
    const orchestrator = new AIOrchestrator({ anthropicApiKey: modelKeys.anthropic, openaiApiKey: modelKeys.openai });
    const synth = new SynthesisEngine({ anthropicApiKey: modelKeys.anthropic });

    // Same reasoning as the first generation: the edited plan decides whether
    // this is interface work.
    const styleGuide = await resolveStyleGuide({
      runId,
      projectId: run.projectId,
      userId: run.userId,
      plannedPaths: plan.files.map((f) => f.path),
      stackFrontend: stack.frontend,
      workItemText: [workItem.title, effectiveDescription, devTask.acceptanceCriteria.join(" ")].filter(Boolean).join(" "),
      baseManifest: contextPack.manifest,
    });
    // The regeneration's own count replaces the first attempt's (M-1).
    await recordRepositoryFilesRead(runId, assembled.filesRead, emit);

    const { raw, validRaw } = await generateAndPersistSuggestions({
      runId,
      ownerUserId: run.userId,
      projectId: run.projectId,
      orchestrator,
      synth,
      devTask,
      codeContext: assembled.context,
      stack,
      fileReader,
      planInput: { plan, context: assembled.context, related: assembled.related },
      contextPack: contextPack.text || null,
      styleGuide,
      coherenceGit: { fetchFilePaths: () => git.fetchFilePaths(), fetchFileWithSha: (p) => git.fetchFileWithSha(p) },
      emitter,
      applyContext: {
        runId,
        exists: makeExistsCheck(loadTree, fileReader),
        truncatedPaths: new Set(assembled.truncated),
        tree: () => loadTree().catch(() => null),
        m: mRun?.apply,
      },
      fileList: await repoPathBlock(runId, loadTree, plan.files.map((f) => f.path), workItem.title, []),
    });

    // M (M-3c): every agent that answered declined or did not apply, and one declined.
    if (isMProfile(stack) && validRaw.length === 0 && raw.some((s) => s.mDeclined)) {
      await finishDeclinedRun({ runId, emit, runStart, agentDeclines: raw.filter((s) => s.mDeclined) });
      return;
    }
    if (raw.length > 0 && validRaw.length === 0) {
      const reasons = raw
        .flatMap((s) => s.files.filter((f) => f.applyStatus === "failed").map((f) => f.applyError))
        .filter(Boolean)
        .join("\n\n");
      await db
        .update(runsTable)
        .set({ status: "failed", finishedAt: new Date(), error: `No suggestion could be applied to the repository.\n\n${reasons}` })
        .where(eq(runsTable.id, runId));
      emit({
        agent: "system",
        type: "run.failed",
        data: { reason: "no_applicable_suggestion" },
        durationMs: Date.now() - runStart,
      });
      return;
    }
    await db.update(runsTable).set({ status: "succeeded", finishedAt: new Date() }).where(eq(runsTable.id, runId));
    emit({
      agent: "system",
      type: "run.completed",
      data: { suggestions: raw.length, committed: false },
      durationMs: Date.now() - runStart,
    });
  } catch (err) {
    logger.error({ runId, err }, "Plan regeneration failed");
    await db
      .update(runsTable)
      .set({ status: "failed", finishedAt: new Date(), error: err instanceof Error ? err.message : "Regeneration failed" })
      .where(eq(runsTable.id, runId));
    emit({
      agent: "system",
      type: "run.failed",
      data: { reason: failureReason(err) },
      durationMs: Date.now() - runStart,
    });
  } finally {
    await emitter.close();
  }
}

/**
 * Regenerate against the run's current plan revision. The execution half of
 * `reviseAndRegenerate`, split out so the work happens inside a request the
 * server awaits rather than after one it has already answered. Throws RunError
 * for the route; past that, regenerateFromPlan records failure on the run row.
 */
export async function regenerateCurrentPlan(runId: number): Promise<void> {
  const [run] = await db.select().from(runsTable).where(eq(runsTable.id, runId));
  if (!run) throw new RunError("Run not found", 404);
  const planRow = await loadCurrentPlanRow(runId);
  if (!planRow) throw new RunError("This run has no plan to regenerate.", 409);
  const planFiles = await loadPlanFiles(planRow.id);
  const plan: ChangePlan = {
    files: planFiles.map((f) => ({ op: f.op, path: f.filePath, rationale: f.rationale, symbols: f.symbols ?? undefined })),
    notes: planRow.notes ?? undefined,
  };
  await regenerateFromPlan(run, plan, planRow.id);
}

/**
 * Apply a user's plan edits (§3.2): write a new plan revision, supersede the
 * prior revision's suggestions (retained, not deleted), and queue the
 * regeneration, which the revise route then starts in the same request.
 * Returns with the new revision. Owner-only; refuses
 * a run that has already been committed.
 */
export async function reviseAndRegenerate(
  runId: number,
  actor: ReviewActor,
  files: RevisionFileInput[],
  auditCtx?: { teamId: number | null; ipAddress?: string },
): Promise<{ planId: number; revision: number; approved: { triggeredBy: string; secondApproverRequired: boolean } | null }> {
  const userId = actor.userId;
  const [found] = await db.select().from(runsTable).where(eq(runsTable.id, runId));
  if (!found) throw new RunError("Run not found", 404);
  // Anyone who works on the project may edit a finished run's plan (TA-5). On
  // a PARKED run an edit is also the decision to go ahead, so the plan rule
  // applies, second approver included: before TA-5 this path skipped it.
  const access = await projectAccess(userId, found.projectId);
  if (!access || !worksOnProject(access)) throw new RunError("Run not found", 404);
  let approval: { triggeredBy: string; secondApproverRequired: boolean } | null = null;
  if (found.status === "awaiting_review") {
    const ctx = await reviewContext(found, actor);
    const refusal = secondApproverRefusal(ctx, actor, "approve");
    if (refusal) throw refusal;
    approval = { triggeredBy: ctx.triggeredBy, secondApproverRequired: ctx.requireSecond };
  }

  // The regeneration claim (TA-5), taken under the run row's lock together
  // with the move to `queued`: never while the run is still working, never
  // beside a commit in progress, and never on a committed run. The claim is
  // released when the regeneration the revise route starts finishes, or goes
  // stale after 20 minutes.
  const parkedAtCheck = found.status === "awaiting_review";
  const claim = await claimRunAction(runId, "regenerate", userId, {
    precondition: (run) => {
      if (run.committedSuggestionId != null) return "This run has already been committed — its plan can't be edited.";
      if (!["awaiting_review", "succeeded", "failed"].includes(run.status)) {
        return "This run is still working, so its plan can't be edited yet.";
      }
      // Parked when checked above, decided since: the decision was someone else's.
      if (parkedAtCheck !== (run.status === "awaiting_review")) return "Someone has already decided this plan.";
      return null;
    },
    onClaim: async (tx) => {
      await tx
        .update(runsTable)
        .set(
          parkedAtCheck
            ? { status: "queued", error: null, approvedByUserId: userId, approvedAt: new Date() }
            : { status: "queued", error: null },
        )
        .where(eq(runsTable.id, runId));
    },
  });
  if (!claim.ok) {
    if (claim.kind === "missing") throw new RunError("Run not found", 404);
    if (claim.kind === "state") throw new RunError(claim.refusal, 409);
    const busy = actionBusyFailure(await displayName(claim.heldBy.userId));
    throw new RunError(busy.sentence, 409, busy);
  }
  const run = claim.run;

  let planId: number;
  let revision: number;
  let prior: Awaited<ReturnType<typeof loadCurrentPlanRow>>;
  let priorFiles: Awaited<ReturnType<typeof loadPlanFiles>>;
  try {
    prior = await loadCurrentPlanRow(runId);
    if (!prior) throw new RunError("This run has no plan to edit.", 409);
    priorFiles = await loadPlanFiles(prior.id);
    ({ planId, revision } = await createPlanRevision(prior, files));
    await db
      .update(suggestionsTable)
      .set({ superseded: true })
      .where(and(eq(suggestionsTable.runId, runId), eq(suggestionsTable.superseded, false)));
  } catch (err) {
    // Put the run back as it was and let go of the claim, so nothing is left
    // half-edited and the next attempt is not refused as busy.
    await db
      .update(runsTable)
      .set({ status: run.status, error: run.error, approvedByUserId: run.approvedByUserId, approvedAt: run.approvedAt })
      .where(eq(runsTable.id, runId));
    await releaseRunAction(runId, "regenerate", userId, claim.claimedAt);
    throw err;
  }

  const teamId = auditCtx?.teamId ?? null;
  const ipAddress = auditCtx?.ipAddress;
  const candidatePaths = new Set((prior.candidateFiles ?? []).map((c) => c.path));
  const newPaths = new Set(files.map((f) => f.path));
  const priorPaths = new Set(priorFiles.map((f) => f.filePath));
  for (const f of priorFiles.filter((f) => !newPaths.has(f.filePath))) {
    audit.log({
      userId,
      teamId,
      ipAddress,
      action: "plan.file_removed",
      entityType: "change_plan",
      entityId: planId,
      metadata: { runId, revision, filePath: f.filePath, op: f.op, inCandidates: f.inCandidates },
    });
  }
  for (const f of files.filter((f) => !priorPaths.has(f.path))) {
    audit.log({
      userId,
      teamId,
      ipAddress,
      action: "plan.file_added",
      entityType: "change_plan",
      entityId: planId,
      metadata: { runId, revision, filePath: f.path, op: f.op, addedSource: f.addedSource ?? "manual", inCandidates: candidatePaths.has(f.path) },
    });
  }
  audit.log({
    userId,
    teamId,
    ipAddress,
    action: "plan.edited",
    entityType: "change_plan",
    entityId: planId,
    metadata: { runId, revision, priorRevision: prior.revision, fileCount: files.length },
  });
  audit.log({
    userId,
    teamId,
    ipAddress,
    action: "plan.regenerated",
    entityType: "change_plan",
    entityId: planId,
    metadata: { runId, revision },
  });

  return { planId, revision, approved: approval };
}
