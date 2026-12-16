import { Router, type IRouter } from "express";
import { desc } from "drizzle-orm";
import { z } from "zod/v4";
import { domainExtractionsTable } from "@workspace/db";
import { requireProjectAdmin } from "../services/settingsAccess.js";
import * as audit from "../services/auditService.js";
import { DomainExtractError, requestExtraction } from "../services/domainExtractService.js";
import { withPersonNames } from "../services/reportPeople.js";

/**
 * Domain extraction (0052, PR 2b).
 *
 * One route: ask for an extraction. There is deliberately no read endpoint
 * and no listing of rules, because the review queue is PR 2c and an endpoint
 * that hands out `proposed` statements before anything can mark them
 * confirmed or rejected invites a caller to treat them as settled. Until then
 * the extraction's progress is in its row and in the logs.
 *
 * Access mirrors the UI style and Knowledge routes rather than inventing a
 * third rule: a project the caller cannot read is 404, and starting work on
 * one is an admin's (TA-3), 403 for a member.
 */

const router: IRouter = Router();

const ProjectParam = z.object({ id: z.coerce.number().int().positive() });

// POST /projects/:id/domain/extract — read this project's sources and propose
// domain statements. Answers 202: the dispatcher does the work.
router.post("/projects/:id/domain/extract", async (req, res): Promise<void> => {
  const params = ProjectParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid project id" });
    return;
  }
  // An admin of the project's own workspace, or the creator of a project that is not shared (TA-3).
  const access = await requireProjectAdmin(req.userId, res, params.data.id);
  if (!access) return;
  const project = access.project;
  const actor = { userId: req.userId };

  try {
    const extraction = await requestExtraction(project.id, {
      userId: actor.userId,
      teamId: project.teamId,
      triggeredBy: actor.userId,
    });
    audit.log({
      userId: actor.userId,
      teamId: project.teamId,
      action: "domain.extraction_started",
      entityType: "project",
      entityId: project.id,
      metadata: { extractionId: extraction.id },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
    // The owner's id is not a handle any page needs; the starter is named (TA-8).
    const { userId: _owner, ...publicExtraction } = extraction;
    res.status(202).json(await withPersonNames({ extraction: publicExtraction }));
  } catch (err) {
    if (err instanceof DomainExtractError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});

export default router;
