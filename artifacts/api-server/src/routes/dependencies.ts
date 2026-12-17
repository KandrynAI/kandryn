import { Router, type IRouter } from "express";
import { z } from "zod/v4";
import { inventorySummary, requestRead } from "../services/dependencyInventoryService.js";
import { repositoryAccess } from "../services/access.js";
import { administersProject } from "../services/accessCore.js";
import { requireRepositoryAdmin } from "../services/settingsAccess.js";
import { describeFailure, type FailureCopy } from "../services/failureCopy.js";
import { dependencyFindings, findingCounts } from "../services/dependencyMatchService.js";

/**
 * The dependency inventory (SD-1b). Access follows the repository's project
 * (TA-1, TA-7): anyone who may read the project reads the summary, an admin
 * of its workspace asks for a fresh read, and anyone else gets 404, never
 * 403. Neither route reads anything from the repository itself: POST marks it
 * due and dispatcher step 8b does the read with the project's own connection,
 * so a request never waits on a provider.
 */
const router: IRouter = Router();

const RepoParam = z.object({ repoId: z.coerce.number().int().positive() });

router.post("/repositories/:repoId/dependencies/read", async (req, res): Promise<void> => {
  const params = RepoParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid repository id" });
    return;
  }
  // Asking the repository host for its files again is a repository setting's
  // weight (like Rebuild graph): the project's admins (TA-7).
  const found = await requireRepositoryAdmin(req.userId, res, params.data.repoId);
  if (!found) return;
  const outcome = await requestRead(found.repo);
  if (outcome === "not_applicable") {
    const failure = describeFailure("dependency_m_no_manifest");
    res.status(409).json({ error: failure.sentence, failure });
    return;
  }
  if (outcome === "no_url") {
    const failure = describeFailure("dependency_repository_no_url");
    res.status(400).json({ error: failure.sentence, failure });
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
  const found = await repositoryAccess(req.userId, params.data.repoId);
  const summary = found ? await inventorySummary(found.repo) : null;
  if (!found || !summary) {
    res.status(404).json({ error: "Repository not found" });
    return;
  }
  // A missing workspace connection is stored as the plain refusal; an admin
  // of the project's workspace is told where to connect it instead (TA-3).
  const admin = found.access == null || administersProject(found.access);
  summary.failure = forReader(summary.failure, admin);
  // SD-1c: the counts behind the project's chip (null until a match ran),
  // and whether this caller may ask for a fresh read (the POST's own rule).
  if (summary.status === "not_applicable") {
    res.json({ ...summary, matches: null, canReadAgain: false });
    return;
  }
  res.json({ ...summary, matches: await findingCounts(found.repo), canReadAgain: admin });
});

/**
 * What matching the latest inventory against the vulnerability data found
 * (SD-1c), for anyone who may read the repository's project. Advisory text
 * in it is untrusted and is drawn as plain text; links are built from the
 * advisory id against a fixed host list. No user id, no email.
 */
router.get("/repositories/:repoId/dependencies/findings", async (req, res): Promise<void> => {
  const params = RepoParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid repository id" });
    return;
  }
  const found = await repositoryAccess(req.userId, params.data.repoId);
  const result = found ? await dependencyFindings(found.repo) : null;
  if (!found || !result) {
    res.status(404).json({ error: "Repository not found" });
    return;
  }
  const admin = found.access == null || administersProject(found.access);
  result.inventory.failure = forReader(result.inventory.failure, admin);
  res.json({ ...result, canReadAgain: admin && result.inventory.status !== "not_applicable" });
});

/**
 * The stored failure in the words for whoever is reading. A missing workspace
 * connection is stored as the plain refusal, and an admin of the project's
 * workspace is told where to connect it instead (TA-3). A failed read tells
 * an admin to read again, which a member cannot do, so a member is told to
 * ask an admin (SD-2); the same for an unreadable file list and a missing URL.
 */
const MEMBER_WORDING: Partial<Record<FailureCopy["code"], FailureCopy["code"]>> = {
  dependency_read_failed: "dependency_read_failed_member",
  dependency_tree_unreadable: "dependency_tree_unreadable_member",
  dependency_repository_no_url: "dependency_repository_no_url_member",
};

function forReader(failure: FailureCopy | null, admin: boolean): FailureCopy | null {
  if (!failure) return failure;
  if (admin && failure.code === "workspace_repository_missing") return describeFailure("workspace_repository_missing_admin");
  const member = admin ? undefined : MEMBER_WORDING[failure.code];
  return member ? describeFailure(member) : failure;
}

export default router;
