import { Router, type IRouter } from "express";
import { testFrameworkName } from "../../../../shared/types/stack.js";
import { refuseMGeneration } from "../services/mGate.js";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import {
  db,
  tasksTable,
  projectsTable,
  repositoriesTable,
  runsTable,
  suggestionsTable,
} from "@workspace/db";
import { z } from "zod/v4";
import { getProjectRepository } from "../services/repoResolver.js";
import { loadSuggestionFiles } from "../services/suggestionFiles.js";
import { GitService } from "../services/gitService.js";
import { generateTests, AIFormatError } from "../services/aiService.js";
import { classifyAgentFailure, describeFailure, forKeySource } from "../services/failureCopy.js";
import { gitWriteRefusal } from "../services/gitToken.js";
import { createPlmTestCase, type PlmProvider } from "../services/plmWrite.js";
import { resolveProjectCredential } from "../services/projectCredentials.js";
import { PlmError } from "../services/plmProjects.js";
import type { StackProfile } from "../stack/detector.js";
import * as audit from "../services/auditService.js";
import { requireWorkItemWork } from "../services/projectWork.js";
import { claimRunAction, displayName, releaseRunAction, type RunAction } from "../services/runClaims.js";
import { actionBusyFailure } from "../services/failureCopy.js";
import type { Response } from "express";

const router: IRouter = Router();

const IdParam = z.object({ id: z.coerce.number().int().positive() });

type Context =
  | { ok: false; status: number; message: string }
  | {
      ok: true;
      workItem: typeof tasksTable.$inferSelect;
      project: typeof projectsTable.$inferSelect;
      repo: typeof repositoriesTable.$inferSelect | undefined;
    };

// The work item, its project and repo, once the route has decided the caller
// works on the project (requireWorkItemWork, TA-5).
async function loadContext(found: { item: typeof tasksTable.$inferSelect; access: { project: typeof projectsTable.$inferSelect } }): Promise<Context> {
  const workItem = found.item;
  const project = found.access.project;

  // Resolve the repo via project_id (0020), not the deprecated
  // projects.repository_id. A bound repository carries the project creator's id.
  const repo = await getProjectRepository(project.id, project.userId);

  return { ok: true, workItem, project, repo };
}

// Hold the run's "tests" claim for the length of one request, so a second
// person pressing the same button is told who is already doing it (TA-5).
// Null means the refusal has already been sent.
async function holdTestsClaim(
  res: Response,
  runId: number,
  userId: string,
): Promise<{ release: () => Promise<void> } | null> {
  const action: RunAction = "tests";
  const claim = await claimRunAction(runId, action, userId);
  if (!claim.ok) {
    if (claim.kind === "held") {
      const failure = actionBusyFailure(await displayName(claim.heldBy.userId));
      res.status(409).json({ error: failure.sentence, failure });
    } else {
      res.status(404).json({ error: "Run not found" });
    }
    return null;
  }
  return { release: () => releaseRunAction(runId, action, userId, claim.claimedAt) };
}

// The most recent committed run for a work item, plus its chosen suggestion.
// By work item alone: the caller's right to the item was decided by
// loadContext, and the run may have been started by another member.
async function latestCommittedRun(workItemId: number) {
  const [run] = await db
    .select()
    .from(runsTable)
    .where(
      and(
        eq(runsTable.workItemId, workItemId),
        isNotNull(runsTable.commitHash),
      ),
    )
    .orderBy(desc(runsTable.createdAt))
    .limit(1);
  if (!run) return null;

  let suggestion: typeof suggestionsTable.$inferSelect | undefined;
  if (run.committedSuggestionId != null) {
    [suggestion] = await db
      .select()
      .from(suggestionsTable)
      .where(eq(suggestionsTable.id, run.committedSuggestionId));
  }
  if (!suggestion) {
    // Fallback: highest-scored suggestion of that run.
    [suggestion] = await db
      .select()
      .from(suggestionsTable)
      .where(eq(suggestionsTable.runId, run.id))
      .orderBy(desc(suggestionsTable.score))
      .limit(1);
  }
  return { run, suggestion };
}

// ---------------------------------------------------------------------------
// POST /work-items/:id/tests/generate — Given/When/Then cases + a test script.
// Proposals only; nothing is committed or pushed here (spec §3.4 / §6).
// ---------------------------------------------------------------------------
router.post("/work-items/:id/tests/generate", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid work item id" });
    return;
  }
  // Anyone who works on the item's project (TA-5); anyone else gets 404.
  const found = await requireWorkItemWork(req.userId, res, params.data.id);
  if (!found) return;
  const ctx = await loadContext(found);
  if (!ctx.ok) {
    res.status(ctx.status).json({ error: ctx.message });
    return;
  }
  const { workItem, repo } = ctx;
  // M generation gate (M-1): test generation sends the change to a model.
  if (await refuseMGeneration(res, ctx.project.id, repo?.stackProfile, "test_generation")) return;

  const committed = await latestCommittedRun(workItem.id);
  if (!committed || !committed.suggestion) {
    res.status(422).json({ error: "Commit a suggestion for this work item before generating tests." });
    return;
  }

  // The project's own agent credentials (TA-3).
  const agentKey = await resolveProjectCredential(ctx.project, { kind: "model", need: "anthropic" }, { userId: req.userId });
  if (agentKey.refusal) {
    res.status(424).json({ error: agentKey.refusal.sentence, failure: agentKey.refusal });
    return;
  }

  const held = await holdTestsClaim(res, committed.run.id, req.userId);
  if (!held) return;

  const stack = (repo?.stackProfile as StackProfile) ?? null;
  // Tests exercise the whole committed change set (0022), not just one file.
  const testFiles = (await loadSuggestionFiles(committed.suggestion.id)).map((f) => ({
    filePath: f.filePath,
    op: f.op,
    code: f.content,
  }));
  try {
    const tests = await generateTests(
      {
        title: workItem.title,
        acceptanceCriteria: workItem.acceptanceCriteria
          ? workItem.acceptanceCriteria.split(/\n/).map((s) => s.trim()).filter(Boolean)
          : [],
        files: testFiles,
        suggestionExplanation: committed.suggestion.explanation,
        // "none" is no framework, never a framework name (M-1).
        framework: testFrameworkName(stack?.testFramework) ?? "",
      },
      { anthropicApiKey: agentKey.anthropic! },
      stack,
    );
    // Persist the rich cases + script on the committed suggestion so the run
    // detail can rehydrate them (show generated tests, regenerate, push). A
    // (re)generate replaces both and clears any prior per-case push status.
    await db
      .update(suggestionsTable)
      .set({
        testCases: tests.testCases,
        testScript: {
          filePath: tests.testScript.filePath,
          code: tests.testScript.code,
          framework: tests.testScript.framework,
        },
      })
      .where(eq(suggestionsTable.id, committed.suggestion.id));

    req.log.info({ workItemId: workItem.id, cases: tests.testCases.length }, "Tests generated");
    audit.log({
      userId: req.userId,
      teamId: ctx.project.teamId ?? null,
      action: "tests.generated",
      entityType: "run",
      entityId: committed.run.id,
      metadata: { workItemId: workItem.id, cases: tests.testCases.length },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
    res.json(tests);
  } catch (err) {
    if (err instanceof AIFormatError) {
      res.status(422).json({ error: err.message });
      return;
    }
    // Rethrowing sent the provider's own text to the browser through the
    // global handler. The fixed sentence and action go out; the raw text
    // stays in this log line.
    req.log.error({ err, workItemId: workItem.id }, "Test generation failed");
    const failure = describeFailure(forKeySource(classifyAgentFailure(err), agentKey.source));
    res.status(502).json({ error: failure.sentence, failure });
  } finally {
    await held.release();
  }
});

// ---------------------------------------------------------------------------
// POST /work-items/:id/tests/commit-script — commit the test script to the
// SAME branch as the implementation PR (adds a commit to the open PR; no new
// PR). Reuses the run-commit branch convention `task/<workItemId>` (spec §3.4).
// ---------------------------------------------------------------------------
const CommitScriptBody = z.object({
  filePath: z.string().min(1).max(300),
  code: z.string().min(1),
});

router.post("/work-items/:id/tests/commit-script", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid work item id" });
    return;
  }
  const parsed = CommitScriptBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid submission" });
    return;
  }
  // Anyone who works on the item's project (TA-5); anyone else gets 404.
  const found = await requireWorkItemWork(req.userId, res, params.data.id);
  if (!found) return;
  const ctx = await loadContext(found);
  if (!ctx.ok) {
    res.status(ctx.status).json({ error: ctx.message });
    return;
  }
  const { workItem, repo } = ctx;
  if (!repo) {
    res.status(422).json({ error: "Project has no repository." });
    return;
  }

  const committed = await latestCommittedRun(workItem.id);
  if (!committed) {
    res.status(422).json({ error: "Commit a suggestion for this work item before adding tests." });
    return;
  }

  // The project's own repository connection (TA-3), refused in words before
  // any request when it is missing.
  const gitCreds = await resolveProjectCredential(
    ctx.project,
    { kind: "repository", provider: repo.provider, write: true },
    { userId: req.userId },
  );
  if (gitCreds.refusal) {
    res.status(424).json({ error: gitCreds.refusal.sentence, failure: gitCreds.refusal });
    return;
  }
  const git = await GitService.forRepo(repo.id, {
    githubToken: gitCreds.githubToken,
    azureReposToken: gitCreds.azureReposToken,
  });
  const branchName = `task/${workItem.id}`;

  // Stack the test commit ON the branch's current HEAD so the implementation
  // commit is preserved and both show up in the existing PR.
  const headSha = await git.branchHeadSha(branchName);
  // Refuse before writing: an unauthenticated client makes the provider answer
  // 404, which reads as a missing branch rather than a missing credential.
  const refusal = gitWriteRefusal(gitCreds, repo.provider, gitCreds.actorIsAdmin);
  if (refusal) {
    res.status(424).json({ error: refusal });
    return;
  }
  // One test commit at a time on a run: two at once would race for the
  // branch head and the second would fail on a moved ref (TA-5).
  const held = await holdTestsClaim(res, committed.run.id, req.userId);
  if (!held) return;
  let commitHash: string;
  try {
    commitHash = await git.commitChanges({
      branchName,
      baseSha: headSha,
      message: `Kandryn: tests for ${workItem.title}`,
      files: [{ path: parsed.data.filePath, content: parsed.data.code }],
    });
  } finally {
    await held.release();
  }

  req.log.info({ workItemId: workItem.id, commitHash }, "Test script committed to branch");
  audit.log({
    userId: req.userId,
    teamId: ctx.project.teamId ?? null,
    action: "tests.committed",
    entityType: "run",
    entityId: committed.run.id,
    metadata: { workItemId: workItem.id, commitHash },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.json({ commitHash, prUrl: committed.run.prUrl });
});

// ---------------------------------------------------------------------------
// POST /work-items/:id/tests/push — push selected cases to the PLM and mirror
// them locally as test_case items under the parent (spec §3.4 / §6).
// ---------------------------------------------------------------------------
const PushTestsBody = z.object({
  testCases: z
    .array(
      z.object({
        id: z.string().optional(),
        title: z.string().min(1).max(200),
        given: z.string().optional(),
        when: z.string().optional(),
        then: z.string().optional(),
        priority: z.enum(["high", "medium", "low"]).optional(),
        type: z.enum(["happy-path", "edge-case", "failure"]).optional(),
        assertion: z.string().optional(),
        tags: z.array(z.string()).optional(),
      }),
    )
    .min(1)
    .max(30),
});

router.post("/work-items/:id/tests/push", async (req, res): Promise<void> => {
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid work item id" });
    return;
  }
  const parsed = PushTestsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid submission" });
    return;
  }
  // Anyone who works on the item's project (TA-5); anyone else gets 404.
  const found = await requireWorkItemWork(req.userId, res, params.data.id);
  if (!found) return;
  const ctx = await loadContext(found);
  if (!ctx.ok) {
    res.status(ctx.status).json({ error: ctx.message });
    return;
  }
  const { workItem, project, repo } = ctx;
  if (!workItem.externalId || (workItem.source !== "jira" && workItem.source !== "azure-devops")) {
    res.status(422).json({ error: "This work item isn't linked to a PLM story, so test cases can't be pushed." });
    return;
  }

  // The committed suggestion carries the persisted test cases; we write the
  // per-case push status (plmKey/plmUrl) back onto it so the run detail shows
  // each case as "Pushed" across reloads.
  const committed = await latestCommittedRun(workItem.id);
  // Two pushes of the same cases at once would file each twice in the tracker.
  const held = committed ? await holdTestsClaim(res, committed.run.id, req.userId) : { release: async () => {} };
  if (!held) return;
  const persistPushStatus = async (
    results: { testCaseId: string; plmUrl: string; plmKey: string }[],
  ): Promise<void> => {
    if (!committed?.suggestion || results.length === 0) return;
    const byId = new Map(results.map((r) => [r.testCaseId, r]));
    const merged = (committed.suggestion.testCases ?? []).map((c) => {
      const hit = byId.get(c.id);
      return hit ? { ...c, plmKey: hit.plmKey, plmUrl: hit.plmUrl } : c;
    });
    await db.update(suggestionsTable).set({ testCases: merged }).where(eq(suggestionsTable.id, committed.suggestion.id));
  };

  const pushed: { testCaseId: string; plmUrl: string; plmKey: string }[] = [];
  try {
    for (let i = 0; i < parsed.data.testCases.length; i++) {
      const tc = parsed.data.testCases[i];
      const testCaseId = tc.id ?? `tc-${String(i + 1).padStart(3, "0")}`;
      // The project's own tracker connection (TA-3), never the caller's
      // active workspace's.
      const result = await createPlmTestCase(
        { ...project, plmProvider: project.plmProvider as PlmProvider },
        { ...tc, parentExternalId: workItem.externalId },
        { userId: req.userId },
      );
      // Mirror locally as a test_case under the parent. externalId set so a
      // later sync upserts rather than duplicates.
      await db.insert(tasksTable).values({
        // The project creator's id, like every item on the board (TA-4).
        userId: project.userId,
        projectId: project.id,
        repositoryId: repo?.id ?? null,
        externalId: result.externalId,
        source: project.plmProvider,
        type: "task",
        itemType: "test_case",
        title: tc.title,
        description:
          [
            (tc.priority || tc.type) && `${tc.priority ?? ""}${tc.priority && tc.type ? " · " : ""}${tc.type ?? ""}`.trim(),
            tc.given && `Given: ${tc.given}`,
            tc.when && `When: ${tc.when}`,
            tc.then && `Then: ${tc.then}`,
            tc.assertion && `Assert: ${tc.assertion}`,
          ]
            .filter(Boolean)
            .join("\n") || null,
        priority: tc.priority === "high" ? "high" : tc.priority === "low" ? "low" : "medium",
        status: "open",
        parentId: workItem.id,
        plmUrl: result.plmUrl,
      });
      pushed.push({ testCaseId, plmUrl: result.plmUrl, plmKey: result.externalId });
    }
  } catch (err) {
    if (err instanceof PlmError) {
      // Persist whatever succeeded before the failure so their status sticks.
      await persistPushStatus(pushed);
      res.status(err.code === "not_connected" ? 424 : 502).json({ error: err.message, pushed, ...(err.failure ? { failure: err.failure } : {}) });
      return;
    }
    throw err;
  } finally {
    await held.release();
  }

  await persistPushStatus(pushed);
  req.log.info({ workItemId: workItem.id, count: pushed.length }, "Test cases pushed to PLM");
  audit.log({
    userId: req.userId,
    teamId: project.teamId ?? null,
    action: "tests.pushed_to_plm",
    entityType: "run",
    entityId: committed?.run.id,
    metadata: { workItemId: workItem.id, count: pushed.length },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.json({ pushed });
});

export default router;
