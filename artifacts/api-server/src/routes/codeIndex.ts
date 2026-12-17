import { Router, type IRouter } from "express";
import { z } from "zod/v4";
import { repositoryAccess } from "../services/access.js";
import { administersProject } from "../services/accessCore.js";
import { requireRepositoryAdmin } from "../services/settingsAccess.js";
import { describeFailure } from "../services/failureCopy.js";
import { codeIndexSummary, queueBuild } from "../services/codeIndexService.js";
import * as audit from "../services/auditService.js";

/**
 * The routine index (M-2a). Access follows the repository's project (TA-1,
 * TA-7): anyone who may read the project reads the summary, an admin of its
 * workspace asks for a rebuild, anyone else gets 404, never 403. Neither
 * route reads the repository: POST queues a build and dispatcher step 8c
 * does the reading, so a request never waits on the code host.
 */
const router: IRouter = Router();

const RepoParam = z.object({ repoId: z.coerce.number().int().positive() });

router.get("/repositories/:repoId/code-index", async (req, res): Promise<void> => {
  const params = RepoParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid repository id" });
    return;
  }
  const found = await repositoryAccess(req.userId, params.data.repoId);
  if (!found) {
    res.status(404).json({ error: "Repository not found" });
    return;
  }
  const summary = await codeIndexSummary(found.repo);
  // Rebuild is the POST's own rule: an admin of the project's workspace, or
  // the creator of a personal project.
  const canRebuild = summary.applicable && (found.access == null || administersProject(found.access));
  res.json({ ...summary, canRebuild });
});

router.post("/repositories/:repoId/code-index/rebuild", async (req, res): Promise<void> => {
  const params = RepoParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid repository id" });
    return;
  }
  const found = await requireRepositoryAdmin(req.userId, res, params.data.repoId);
  if (!found) return;
  const queued = await queueBuild(found.repo.id, "admin");
  if (!queued) {
    const failure = describeFailure("code_index_not_applicable");
    res.status(409).json({ error: failure.sentence, failure });
    return;
  }
  if (queued.queued) {
    audit.log({
      userId: req.userId,
      teamId: found.access?.project.teamId ?? null,
      action: "repository.reindex_started",
      entityType: "repository",
      entityId: found.repo.id,
      metadata: { name: found.repo.name, trigger: "manual", index: "routines" },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
  }
  req.log.info({ repoId: found.repo.id, buildId: queued.buildId, queued: queued.queued }, "Routine index rebuild requested");
  res.status(202).json({ status: "queued" });
});

export default router;
