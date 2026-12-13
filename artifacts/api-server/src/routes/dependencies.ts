import { Router, type IRouter } from "express";
import { z } from "zod/v4";
import { inventorySummary, requestRead } from "../services/dependencyInventoryService.js";

/**
 * The dependency inventory (SD-1b). Owner-only, like the stack route: a
 * repository that is not the caller's is 404, never 403. Neither route reads
 * anything from the repository itself: POST marks it due and dispatcher step
 * 8b does the read, so a request never waits on a provider.
 */
const router: IRouter = Router();

const RepoParam = z.object({ repoId: z.coerce.number().int().positive() });

router.post("/repositories/:repoId/dependencies/read", async (req, res): Promise<void> => {
  const params = RepoParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid repository id" });
    return;
  }
  const outcome = await requestRead(params.data.repoId, req.userId);
  if (outcome === "not_found") {
    res.status(404).json({ error: "Repository not found" });
    return;
  }
  if (outcome === "no_url") {
    res.status(400).json({ error: "Repository needs reconfiguration — set a valid repository URL first." });
    return;
  }
  req.log.info({ repoId: params.data.repoId }, "Dependency read requested");
  res.status(202).json({ status: "queued" });
});

router.get("/repositories/:repoId/dependencies", async (req, res): Promise<void> => {
  const params = RepoParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid repository id" });
    return;
  }
  const summary = await inventorySummary(params.data.repoId, req.userId);
  if (!summary) {
    res.status(404).json({ error: "Repository not found" });
    return;
  }
  res.json(summary);
});

export default router;
