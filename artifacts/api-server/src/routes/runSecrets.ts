/**
 * The secrets check on a run's added lines (SD-2), for anyone who may read
 * the run (TA-1). Its own file so the run routes, which hold the security
 * gate, never reach it (dependencyGate.guard.test.ts).
 *
 * The answer carries files, line numbers and kinds only. The matched text is
 * never in a response, a log line or an error.
 */
import { Router, type IRouter } from "express";
import { z } from "zod/v4";
import { runAccess } from "../services/access.js";
import { describeFailure } from "../services/failureCopy.js";
import { newReference } from "../services/errorResponse.js";
import { secretsForRun } from "../services/secretsCheckService.js";

const router: IRouter = Router();

const Params = z.object({ id: z.coerce.number().int().positive() });

router.get("/runs/:id/secrets", async (req, res): Promise<void> => {
  const params = Params.safeParse(req.params);
  const found = params.success ? await runAccess(req.userId, params.data.id) : null;
  if (!found) {
    res.status(404).json({ error: "Run not found" });
    return;
  }
  try {
    res.json(await secretsForRun(found.run));
  } catch (err) {
    // The error is a database one; the matched text never reaches it.
    const reference = newReference();
    req.log.error({ err, runId: found.run.id, reference }, "Secrets check could not run");
    res.json({ status: "failed", failure: describeFailure("secret_check_failed"), reference });
  }
});

export default router;
