/**
 * The M generation gate in a route (M-1).
 *
 * Every route that would send a repository's code to a model calls one of
 * these right after its access check, so a refusal is decided by the server
 * whatever the page shows. mGate.guard.test.ts fails the build when one of
 * those routes stops calling it.
 *
 * The decision itself is `mGenerationRefusal`: the repository's detected
 * language, the project's own workspace (what it turns on and its operator switch,
 * through `canRunMGeneration`), the switch `M_GENERATION_READY`, and which
 * action is asked for (M-3a: only M_ALLOWED_ACTIONS run on M).
 */
import type { Response } from "express";
import { mGenerationRefusal } from "./edition.js";
import type { MAction } from "../../../../shared/types/edition.js";
import { getRunRepository } from "./repoResolver.js";

/** HTTP status of the refusal: the request is fine, the repository is not ready for it. */
export const M_REFUSAL_STATUS = 409;

/** Refuse when this repository is M and M generation may not run here. True when refused. */
export async function refuseMGeneration(
  res: Response,
  projectId: number | null | undefined,
  stackProfile: unknown,
  action: MAction,
): Promise<boolean> {
  const refusal = await mGenerationRefusal(projectId, stackProfile, action);
  if (!refusal) return false;
  res.status(M_REFUSAL_STATUS).json({ error: refusal.sentence, failure: refusal });
  return true;
}

/** The same for a run, through the repository the run targets. */
export async function refuseMGenerationForRun(
  res: Response,
  run: { repositoryId: number | null; projectId: number; userId: string },
  action: MAction,
): Promise<boolean> {
  const repo = await getRunRepository(run);
  return refuseMGeneration(res, run.projectId, repo?.stackProfile, action);
}
