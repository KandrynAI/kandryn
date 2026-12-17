import { Router, type IRouter } from "express";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { db, repositoriesTable } from "@workspace/db";
import {
  CreateRepositoryBody,
  UpdateRepositoryBody,
  GetRepositoryParams,
  UpdateRepositoryParams,
  DeleteRepositoryParams,
  DetectRepositoryStackParams,
  DetectRepositoryStackResponse,
  ListRepositoriesResponse,
  GetRepositoryResponse,
  UpdateRepositoryResponse,
} from "@workspace/api-zod";
import { z } from "zod/v4";
import { fetchFilePaths } from "../adapters/gitService.js";
import { GitService } from "../services/gitService.js";
import { credentialProjectForRepository, resolveProjectCredential } from "../services/projectCredentials.js";
import {
  isGraphUsable,
  isGraphifyConfigured,
  isIndexInFlight,
  triggerRepoIndex,
} from "../services/graphifyService.js";
import { requireProjectAdmin, requireRepositoryAdmin, requireWorkspaceAdmin } from "../services/settingsAccess.js";
import { discoverFiles, estimateScan } from "../services/baselineScanCore.js";
import {
  DEFAULT_SETUP_CHOICE,
  REPO_SETUP_CHOICES,
  readSetupChoice,
  needsDispatch,
  wantsIndex,
} from "../../../../shared/types/repoSetup.js";
import { resetProfile } from "../services/uiStyleService.js";
import * as audit from "../services/auditService.js";
import { activeViewProjectIds, projectAccess, repositoryAccess } from "../services/access.js";
import { repositoryCapabilities } from "../services/accessCore.js";
import type { GraphifyGraph } from "../../../../shared/types/graphifyGraph.js";
import { publicNeverReadSummary, readableGraph } from "../../../../shared/types/neverReadLists.js";
import { isMProfile, normalizeStackProfile } from "../../../../shared/types/stack.js";
import { mGenerationStateForProject } from "../services/edition.js";
import { describeFailure } from "../services/failureCopy.js";
import { publicGraphError } from "../services/graphError.js";

const router: IRouter = Router();

/**
 * A stored stack profile in the shape the response schema accepts (M-1): a
 * value this code does not know, or a missing profile, reads as "unknown"
 * rather than failing the route.
 */
function publicStack(raw: unknown) {
  return normalizeStackProfile(raw) ?? normalizeStackProfile({})!;
}

/** What the repository page shows about an M repository (M-1), or null for any other. */
async function mRepositoryView(repo: { projectId: number | null; stackProfile: unknown }) {
  if (!isMProfile(repo.stackProfile)) return null;
  const state = await mGenerationStateForProject(repo.projectId);
  const failure =
    state === "ready" ? null : describeFailure(state === "not_enabled" ? "m_not_enabled" : "m_generation_unavailable");
  return { state, sentence: failure?.sentence ?? null };
}

function publicRepo<T extends { stackProfile?: unknown }>(row: T): T {
  return { ...row, stackProfile: publicStack(row.stackProfile) };
}

const RepoIdParam = z.object({ repoId: z.coerce.number().int().positive() });

/**
 * The connect-time setup choice (0048), parsed on its own.
 *
 * CreateRepositoryBody comes from the orval codegen and is marked do not edit
 * manually, so this rides alongside it rather than being added to the OpenAPI
 * spec, which is the convention for newer fields here. Optional: a client that
 * does not send it gets the project's remembered default, and failing that the
 * default choice, which is what connect already did.
 */
const SetupField = z.object({ setup: z.enum(REPO_SETUP_CHOICES).optional() });

/** The URL to estimate a scan for, before any repository row exists. */
const EstimateBody = z.object({
  url: z.string().min(1),
  provider: z.enum(["github", "azure-repos"]),
  defaultBranch: z.string().min(1).optional(),
});

// https://github.com/{owner}/{repo}, tolerating a www. prefix, a .git suffix,
// and a trailing slash. Anchored so nothing but owner/repo may follow the host.
const GITHUB_URL_RE = /^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i;

type UrlCheck = { ok: true; defaultBranch: string } | { ok: false; error: string };

/**
 * Verify a GitHub repository URL by existence, not shape (PART 1): parse
 * owner/repo, then confirm GitHub returns the repository for the user's token
 * via GET /repos/{owner}/{repo}. The URL shape is not the signal — whether
 * GitHub returns the repo is. (A profile repo like owner/owner is legitimate.)
 * Only GitHub URLs are verified.
 */
async function verifyGithubUrl(url: string, token: string | undefined): Promise<UrlCheck> {
  const match = url.match(GITHUB_URL_RE);
  if (!match) {
    return { ok: false, error: "Enter a GitHub repository URL like https://github.com/owner/repo." };
  }
  const [, owner, repo] = match;
  let res: Response;
  try {
    res = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "Kandryn",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  } catch {
    return { ok: false, error: "Could not reach GitHub to verify the repository. Try again." };
  }
  if (res.status === 401) {
    return { ok: false, error: "GitHub token is invalid — check Settings → Personal." };
  }
  if (res.status === 404) {
    return { ok: false, error: "Repository not found or the token cannot access it." };
  }
  if (!res.ok) {
    return { ok: false, error: `GitHub could not verify the repository (HTTP ${res.status}).` };
  }
  const data = (await res.json()) as { default_branch?: string };
  return { ok: true, defaultBranch: data.default_branch ?? "main" };
}

// Graphify graph.json upload (developer runs Graphify locally, uploads here).
const GraphUploadBody = z.object({
  graph: z.object({
    nodes: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        sourceFile: z.string().optional(),
        sourceLocation: z.string().optional(),
        fileType: z.string().optional(),
        degree: z.number().optional(),
        community: z.number().optional(),
      }),
    ),
    edges: z.array(
      z.object({
        source: z.string(),
        target: z.string(),
        relation: z.string(),
        confidence: z.string(),
      }),
    ),
    metadata: z
      .object({ files: z.number(), nodes: z.number(), edges: z.number() })
      .passthrough(),
  }),
});

router.get("/repositories/:repoId/stack", async (req, res): Promise<void> => {
  const params = DetectRepositoryStackParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  // Repository settings are the project's settings: an admin's (TA-3).
  const found = await requireRepositoryAdmin(req.userId, res, params.data.repoId);
  if (!found) return;
  const { repo } = found;
  if (!repo.url) {
    res.status(400).json({ error: "Repository needs reconfiguration — set a valid repository URL first." });
    return;
  }

  // The repository's project's own connection (TA-3).
  const gitCreds = await resolveProjectCredential(
    await credentialProjectForRepository(repo),
    { kind: "repository", provider: repo.provider },
    { userId: req.userId },
  );
  if (gitCreds.refusal) {
    res.status(424).json({ error: gitCreds.refusal.sentence, failure: gitCreds.refusal });
    return;
  }
  req.log.info({ repoId: repo.id, provider: repo.provider }, "Re-detecting the stack with a content reader");
  // The same detection as connect, with file contents (database and test
  // framework live inside files, not in their names). It saves the profile
  // and keeps the runtime and framework versions the inventory read (SD-1b).
  const git = await GitService.forRepo(
    repo.id,
    { githubToken: gitCreds.githubToken, azureReposToken: gitCreds.azureReposToken },
    { skipDetect: true },
  );
  const stackProfile = await git.connect();

  req.log.info({ repoId: repo.id, stackProfile }, "Stack profile saved");
  res.json(DetectRepositoryStackResponse.parse(publicStack(stackProfile)));
});

router.get("/repositories", async (req, res): Promise<void> => {
  // Repositories are project-owned (repositories.project_id). When a projectId is
  // supplied the list is scoped to that project; otherwise all of the user's
  // repositories are returned (legacy/admin views).
  //
  // TA-1: scoped to a project, the list is that project's repositories behind
  // the shared check. Unscoped, it is the caller's own repositories plus those
  // of every project they may read.
  const projectId = z.coerce.number().int().positive().optional().safeParse(req.query.projectId);
  let where;
  if (projectId.success && projectId.data != null) {
    if (!(await projectAccess(req.userId, projectId.data))) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    where = eq(repositoriesTable.projectId, projectId.data);
  } else {
    // The active workspace's view (TA-8), within what the caller may read.
    const readable = await activeViewProjectIds(req.userId, req.teamId ?? null);
    where = readable.length
      ? or(
          and(isNull(repositoriesTable.projectId), eq(repositoriesTable.userId, req.userId)),
          inArray(repositoriesTable.projectId, readable),
        )
      : and(isNull(repositoriesTable.projectId), eq(repositoriesTable.userId, req.userId));
  }
  const repos = await db
    .select()
    .from(repositoriesTable)
    .where(where)
    .orderBy(repositoriesTable.createdAt);
  res.json(ListRepositoriesResponse.parse(repos.map(publicRepo)));
});

/**
 * What a baseline scan of this URL would cost, before any repository row
 * exists (0048).
 *
 * The connect-time choice offers a security scan of the whole codebase, and
 * that choice is only meaningful with a number beside it. The existing
 * estimate endpoint takes a repository id, which there is not one of yet, so
 * this one takes the URL the customer has just typed.
 *
 * It does no more than connect itself already does: verify the URL, read the
 * tree once, and run the same pure discovery and pricing functions the scan
 * uses (services/baselineScanCore.ts), so the figure here and the figure in
 * the scan's own pre-flight dialog cannot disagree. Nothing is written and no
 * model is called.
 *
 * `source` is always "tree": there is no graph for a repository that has not
 * been connected, so the count is the extension filter's, which is the higher
 * of the two and therefore the safe direction for a number shown before spend.
 */
router.post("/repositories/estimate", async (req, res): Promise<void> => {
  const parsed = EstimateBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "A repository URL and provider are required." });
    return;
  }
  // Priced with the connection a repository connected now would use: the
  // caller's workspace's (TA-3), the workspace its projects are created in.
  // Connecting is an admin's, so pricing a connection is too.
  if (!(await requireWorkspaceAdmin(req.userId, res, req.teamId ?? null))) return;
  const estimateCreds = await resolveProjectCredential(
    { id: 0, userId: req.userId, teamId: req.teamId ?? null, visibility: "team", plmProvider: null },
    { kind: "repository", provider: parsed.data.provider },
    { userId: req.userId },
  );
  if (estimateCreds.refusal) {
    res.status(424).json({ error: estimateCreds.refusal.sentence, failure: estimateCreds.refusal });
    return;
  }
  const { githubToken, azureReposToken } = estimateCreds;

  let branch = parsed.data.defaultBranch;
  if (parsed.data.provider === "github") {
    const check = await verifyGithubUrl(parsed.data.url, githubToken);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    branch = check.defaultBranch;
  }
  if (!branch) {
    res.status(400).json({ error: "A default branch is required to estimate an Azure Repos repository." });
    return;
  }

  const tree = await fetchFilePaths(parsed.data.provider, parsed.data.url, branch, {
    githubToken,
    azureReposToken,
  });
  if (tree.length === 0) {
    // Either the branch is wrong or the token cannot read the tree. Saying so
    // beats quoting a confident $0.00 for a repository nobody can read.
    res.status(422).json({
      error: "No files could be read from that repository. Check the URL, the branch and your repository access.",
    });
    return;
  }
  const { paths, source } = discoverFiles(null, tree);
  res.json({ ...estimateScan(paths.length), source, treeFileCount: tree.length });
});

router.post("/repositories", async (req, res): Promise<void> => {
  const parsed = CreateRepositoryBody.safeParse(req.body);
  if (!parsed.success) {
    req.log.warn({ errors: parsed.error.message }, "Invalid request body");
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  // A repository is connected inside a project (repositories.project_id is the
  // source of truth for the binding). projectId is required and must be a project
  // the user owns.
  if (parsed.data.projectId == null) {
    res.status(400).json({ error: "projectId is required — connect a repository from within a project." });
    return;
  }
  // Connecting a repository is a project setting: an admin's (TA-3).
  const access = await requireProjectAdmin(req.userId, res, parsed.data.projectId, "Project not found.");
  if (!access) return;
  const project = access.project;
  // The project's own repository connection (TA-3), checked before anything
  // is saved, so a shared project never connects a repository it cannot read.
  const connectCreds = await resolveProjectCredential(
    project,
    { kind: "repository", provider: parsed.data.provider },
    { userId: req.userId },
  );
  if (connectCreds.refusal) {
    res.status(424).json({ error: connectCreds.refusal.sentence, failure: connectCreds.refusal });
    return;
  }

  // Verify the URL by existence before saving so a non-existent or inaccessible
  // repo can never be persisted (PART 1). Azure Repos URLs are not verified.
  let verifiedBranch: string | undefined;
  if (parsed.data.provider === "github") {
    const check = await verifyGithubUrl(parsed.data.url, connectCreds.githubToken);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    verifiedBranch = check.defaultBranch;
  }

  // What to do with the repository once it is connected (0048). An explicit
  // choice from the form wins; otherwise the project's remembered default from
  // the wizard; otherwise the default, which is what connect already did.
  const setupField = SetupField.safeParse(req.body);
  const setup = setupField.success && setupField.data.setup
    ? setupField.data.setup
    : readSetupChoice(project.setupChoice ?? DEFAULT_SETUP_CHOICE);

  const [repo] = await db
    .insert(repositoriesTable)
    .values({
      ...(parsed.data as typeof repositoriesTable.$inferInsert),
      // The project's owner, so the binding resolves (`getProjectRepository`
      // reads by the project's user) whichever admin connected it. The audit
      // row below records who did.
      userId: project.userId,
      projectId: project.id,
      defaultBranch: verifiedBranch ?? parsed.data.defaultBranch,
      stackProfile: {},
      setupChoice: setup,
      // Only a choice that asks for a scan or a review leaves work for the
      // dispatcher. `none` and `index` are settled in this request, so they
      // are stamped here rather than being read on every tick for ever.
      setupCompletedAt: needsDispatch(setup) ? null : new Date(),
    })
    .returning();

  try {
    const gitService = await GitService.forRepo(repo.id, {
      githubToken: connectCreds.githubToken,
      azureReposToken: connectCreds.azureReposToken,
    });
    req.log.info({ repoId: repo.id, stackProfile: gitService.stackProfile }, "Stack detected on connect");
  } catch (err) {
    req.log.warn({ repoId: repo.id, err }, "GitService stack detection failed — repo saved without profile");
  }

  const [updated] = await db
    .select()
    .from(repositoriesTable)
    .where(eq(repositoriesTable.id, repo.id));

  // Index the repository, unless the customer asked us not to (0048). Awaited:
  // the handoff used to be fire-and-forget, which on @vercel/node means the
  // request can be frozen before it leaves, and a failed handoff now parks the
  // row as `queued` for the dispatcher instead of leaving it reading
  // `indexing` for an index that never started.
  if (wantsIndex(setup) && isGraphifyConfigured() && updated.url) {
    await triggerRepoIndex({
      repoUrl: updated.url,
      githubToken: connectCreds.githubToken ?? "",
      repoId: updated.id,
      triggeredBy: req.userId,
      log: req.log,
    });
  }

  audit.log({
    userId: req.userId,
    teamId: project.teamId ?? null,
    action: "repository.connected",
    entityType: "repository",
    entityId: updated.id,
    metadata: { name: updated.name, provider: updated.provider, setup },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.status(201).json(GetRepositoryResponse.parse(publicRepo(updated)));
});

router.get("/repositories/:id", async (req, res): Promise<void> => {
  const params = GetRepositoryParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  // The shared check, through the repository's project (TA-1).
  const found = await repositoryAccess(req.userId, params.data.id);
  if (!found) {
    res.status(404).json({ error: "Repository not found" });
    return;
  }
  const { repo } = found;
  // When opened under a project (/p/:projectId/repositories/:id), the repo must
  // belong to that project — otherwise a repo is reachable through a project that
  // doesn't own it. 404 on mismatch.
  const scopeProjectId = z.coerce.number().int().positive().optional().safeParse(req.query.projectId);
  if (scopeProjectId.success && scopeProjectId.data != null && repo.projectId !== scopeProjectId.data) {
    res.status(404).json({ error: "Repository not found in this project" });
    return;
  }
  res.json({
    ...GetRepositoryResponse.parse(publicRepo(repo)),
    capabilities: repositoryCapabilities(repo, found.access, req.userId),
    // Kinds and counts of files Kandryn never reads (M-0); null shows nothing.
    neverRead: publicNeverReadSummary(repo.neverReadSummary),
    // M-1: null unless this is an M repository; then whether model work may
    // run here, decided by the server (the workspace's feature and the switch).
    mRepository: await mRepositoryView(repo),
  });
});

// POST /repositories/:id/verify — clear the needs_verification flag once the
// user has confirmed a migration-cloned repo points at the right codebase.
router.post("/repositories/:id/verify", async (req, res): Promise<void> => {
  const params = GetRepositoryParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  if (!(await requireRepositoryAdmin(req.userId, res, params.data.id))) return;
  const [repo] = await db
    .update(repositoriesTable)
    .set({ needsVerification: false })
    .where(eq(repositoriesTable.id, params.data.id))
    .returning();
  if (!repo) {
    res.status(404).json({ error: "Repository not found" });
    return;
  }
  res.json(GetRepositoryResponse.parse(publicRepo(repo)));
});

router.patch("/repositories/:id", async (req, res): Promise<void> => {
  const params = UpdateRepositoryParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const parsed = UpdateRepositoryBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  // Repository settings are the project's settings: an admin's (TA-3).
  const found = await requireRepositoryAdmin(req.userId, res, params.data.id);
  if (!found) return;
  const existing = found.repo;

  const provider = parsed.data.provider ?? existing.provider;
  const urlChanged = parsed.data.url != null && parsed.data.url !== existing.url;
  // The repository's project's own connection (TA-3), resolved once.
  const patchCreds = urlChanged
    ? await resolveProjectCredential(
        await credentialProjectForRepository(existing),
        { kind: "repository", provider },
        { userId: req.userId },
      )
    : null;
  if (patchCreds?.refusal) {
    res.status(424).json({ error: patchCreds.refusal.sentence, failure: patchCreds.refusal });
    return;
  }

  // Verify a changed GitHub URL by existence before saving (PART 1).
  let verifiedBranch: string | undefined;
  if (urlChanged && provider === "github") {
    const check = await verifyGithubUrl(parsed.data.url as string, patchCreds?.githubToken);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    verifiedBranch = check.defaultBranch;
  }

  const updates: Partial<typeof repositoriesTable.$inferInsert> = {
    ...(parsed.data as Partial<typeof repositoriesTable.$inferInsert>),
  };
  // A new URL invalidates the detected stack and clears the reconfiguration and
  // verification flags; the stack is re-detected below. Adopt the verified branch.
  // It also invalidates the Graphify graph: the existing graph was built against
  // the OLD content, so mark it `stale` — retrieval refuses a stale graph and
  // falls back to tree-only planning until a rebuild succeeds. The graph_json is
  // kept (not deleted) for reference; only its status gates usage.
  if (urlChanged) {
    updates.stackProfile = {};
    updates.needsReconfiguration = false;
    updates.needsVerification = false;
    if (verifiedBranch) updates.defaultBranch = verifiedBranch;
    if (existing.graphBuiltAt != null) {
      updates.graphStatus = "stale";
      updates.graphError = null;
    }
    // The UI style profile describes the OLD repository's styling, which is a
    // different thing entirely once the URL changes — unlike the graph, which
    // is merely out of date. Queue a fresh read rather than keep it.
    if (existing.projectId != null) {
      await resetProfile(existing.projectId, existing.id);
    }
  }

  const [repo] = await db
    .update(repositoriesTable)
    .set(updates)
    .where(eq(repositoriesTable.id, params.data.id))
    .returning();
  if (!repo) {
    res.status(404).json({ error: "Repository not found" });
    return;
  }

  // Re-detect the stack against the new URL (best-effort; mirrors connect). With
  // stackProfile cleared above, GitService.forRepo re-runs detection.
  if (urlChanged) {
    try {
      const creds = patchCreds!;
      await GitService.forRepo(repo.id, {
        githubToken: creds.githubToken,
        azureReposToken: creds.azureReposToken,
      });
      // Self-heal: if the graph microservice is configured, kick a rebuild so the
      // graph refreshes against the new URL (triggerRepoIndex flips status
      // stale→indexing→succeeded on callback). Correctness does not depend on this
      // — retrieval already refuses the stale graph — so an unconfigured service
      // simply leaves it `stale` until a manual rebuild/upload.
      if (existing.graphBuiltAt != null && isGraphifyConfigured() && repo.url) {
        await triggerRepoIndex({
          repoUrl: repo.url,
          githubToken: creds.githubToken ?? "",
          repoId: repo.id,
          triggeredBy: req.userId,
          log: req.log,
        });
      }
    } catch (err) {
      req.log.warn({ repoId: repo.id, err }, "Stack re-detection after URL change failed");
    }
  }

  const [updated] = await db
    .select()
    .from(repositoriesTable)
    .where(eq(repositoriesTable.id, repo.id));
  res.json(UpdateRepositoryResponse.parse(publicRepo(updated)));
});

// ---------------------------------------------------------------------------
// GET /repositories/:repoId/graph — Graphify graph status (meta only).
// ---------------------------------------------------------------------------
router.get("/repositories/:repoId/graph", async (req, res): Promise<void> => {
  const params = RepoIdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid repository id" });
    return;
  }
  const found = await repositoryAccess(req.userId, params.data.repoId);
  if (!found) {
    res.status(404).json({ error: "Repository not found" });
    return;
  }
  const { repo } = found;
  res.json({
    built: repo.graphBuiltAt != null,
    builtAt: repo.graphBuiltAt,
    nodeCount: repo.graphNodeCount,
    stale: repo.graphBuiltAt != null && !isGraphUsable(repo.graphBuiltAt),
    status: repo.graphStatus,
    // A code is stored, never text (M-0): the reader gets the fixed wording.
    ...(publicGraphError(repo.graphError, repo.id) ?? { error: null, failure: null, reference: null }),
  });
});

// ---------------------------------------------------------------------------
// POST /repositories/:repoId/graph — store an uploaded graph.json.
// ---------------------------------------------------------------------------
router.post("/repositories/:repoId/graph", async (req, res): Promise<void> => {
  const params = RepoIdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid repository id" });
    return;
  }
  const parsed = GraphUploadBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid graph payload" });
    return;
  }
  // Never-read files leave the graph before it is stored (M-0).
  const graph = readableGraph(parsed.data.graph as unknown as GraphifyGraph);
  if (graph.nodes.length === 0) {
    res.status(400).json({ error: "Graph is empty." });
    return;
  }

  if (!(await requireRepositoryAdmin(req.userId, res, params.data.repoId))) return;
  const [updated] = await db
    .update(repositoriesTable)
    .set({
      graphJson: graph as unknown as typeof repositoriesTable.$inferInsert.graphJson,
      graphBuiltAt: new Date(),
      graphNodeCount: graph.nodes.length,
      graphStatus: "succeeded",
      graphError: null,
    })
    .where(eq(repositoriesTable.id, params.data.repoId))
    .returning();
  if (!updated) {
    res.status(404).json({ error: "Repository not found" });
    return;
  }

  req.log.info({ repoId: updated.id, nodes: graph.nodes.length }, "Graphify graph stored");
  res.json({
    nodeCount: graph.nodes.length,
    edgeCount: graph.edges.length,
    message: `Graph loaded: ${graph.nodes.length} nodes, ${graph.edges.length} edges.`,
  });
});

// ---------------------------------------------------------------------------
// POST /repositories/:repoId/graph/rebuild — ask the microservice to re-index
// this repo (Phase 3). 202 accepted; the graph updates via the callback. 503
// when the microservice isn't configured for this deployment.
// ---------------------------------------------------------------------------
router.post("/repositories/:repoId/graph/rebuild", async (req, res): Promise<void> => {
  const params = RepoIdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid repository id" });
    return;
  }
  // Re-indexing is a repository setting: an admin of the project's own
  // workspace (TA-3), not of the caller's active one.
  const found = await requireRepositoryAdmin(req.userId, res, params.data.repoId);
  if (!found) return;
  const { repo } = found;
  const teamId = found.access?.project.teamId ?? null;
  if (!repo.url) {
    res.status(400).json({ error: "Repository needs reconfiguration — set a valid repository URL first." });
    return;
  }
  // An M repository is never sent to the indexing service; the routine
  // index takes its place (M-2a).
  if (isMProfile(repo.stackProfile)) {
    const failure = describeFailure("graph_not_for_m");
    res.status(409).json({ error: failure.sentence, failure });
    return;
  }
  if (!isGraphifyConfigured()) {
    res.status(503).json({
      error: "Graphify service is not configured. Upload a graph.json manually, or set GRAPHIFY_SERVICE_URL.",
    });
    return;
  }
  // One index at a time. Without this, two clicks were two full clone-and-
  // extract jobs on the customer's repository. The claim goes stale after
  // INDEX_CLAIM_STALE_MINUTES so a lost callback cannot wedge the repository
  // (see services/graphUsability.ts).
  if (isIndexInFlight(repo.graphStatus, repo.graphStartedAt)) {
    res.status(409).json({
      status: "indexing",
      error: "This repository is already being indexed. Wait for it to finish, then rebuild again.",
    });
    return;
  }

  // The repository's PROJECT's connection (TA-3): on a shared project the
  // workspace's, never the caller's or the owner's own.
  const cfg = await resolveProjectCredential(
    await credentialProjectForRepository(repo),
    { kind: "repository", provider: repo.provider },
    { userId: req.userId },
  );
  if (cfg.refusal) {
    res.status(424).json({ error: cfg.refusal.sentence, failure: cfg.refusal });
    return;
  }
  await triggerRepoIndex({
    repoUrl: repo.url,
    githubToken: cfg.githubToken ?? "",
    repoId: repo.id,
    triggeredBy: req.userId,
    log: req.log,
  });
  req.log.info({ repoId: repo.id }, "Graphify rebuild triggered");
  audit.log({
    userId: req.userId,
    teamId,
    action: "repository.reindex_started",
    entityType: "repository",
    entityId: repo.id,
    metadata: { name: repo.name, trigger: "manual" },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.status(202).json({ status: "indexing", message: "Rebuild started — the graph will update shortly." });
});

router.delete("/repositories/:id", async (req, res): Promise<void> => {
  const params = DeleteRepositoryParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const found = await requireRepositoryAdmin(req.userId, res, params.data.id);
  if (!found) return;
  const [repo] = await db
    .delete(repositoriesTable)
    .where(eq(repositoriesTable.id, params.data.id))
    .returning();
  if (!repo) {
    res.status(404).json({ error: "Repository not found" });
    return;
  }
  audit.log({
    userId: req.userId,
    teamId: found.access?.project.teamId ?? null,
    action: "repository.deleted",
    entityType: "repository",
    entityId: repo.id,
    metadata: { name: repo.name },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.sendStatus(204);
});

export default router;
