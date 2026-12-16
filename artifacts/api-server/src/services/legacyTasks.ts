/**
 * The old single-task flow is closed (TA-8). Its tasks stay in the database
 * and its two read routes still answer their owner, but nothing can be
 * created, changed, generated, committed or completed through it. Every write
 * route answers 410 with this one sentence. Project work items are not legacy
 * tasks and are read and changed through the project routes.
 */
import type { Response } from "express";
import { describeFailure } from "./failureCopy.js";

export function refuseLegacyWrite(res: Response): void {
  const failure = describeFailure("legacy_task_flow_retired");
  res.status(410).json({ error: failure.sentence, failure });
}
