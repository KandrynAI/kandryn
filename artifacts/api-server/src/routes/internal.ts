import { Router, type IRouter, type Request, type Response } from "express";
import { sql, eq } from "drizzle-orm";
import { db, repositoriesTable } from "@workspace/db";
import { executeRun } from "../services/runService.js";
import { holdIfOrderChanged } from "../services/sequenceGate.js";
import { holdBeforeDispatch, releaseStrandedDecisions } from "../services/scheduledDispatch.js";
import { recordDispatcherStop } from "../services/runEvents.js";
import { dispatchPendingProfiles } from "../services/uiStyleService.js";
import { runJiraRetention } from "../services/jiraExt/installations.js";
import { dispatchQueuedIndexes } from "../services/graphifyService.js";
import { dispatchPendingSetups } from "../services/repoSetup.js";
import { dispatchDependencyReads } from "../services/dependencyInventoryService.js";
import { dispatchCodeIndexes } from "../services/codeIndexService.js";
import { dispatchQueuedExtractions } from "../services/domainExtractService.js";
import { CHECK_BUDGET_MS, readModelReport, runModelCheck } from "../services/modelUpdate.js";
import { readSecurityDataReport, runSecurityDataStep } from "../services/securityData/job.js";
import { collectReview, listReviewsAwaitingCollection } from "../services/reviewScanService.js";
import { listScansAwaitingCollection, collectBaselineScan } from "../services/baselineScanService.js";
import { runRetentionCleanup, verifyAllChains } from "../services/auditService.js";
import { backfillEncryption } from "../services/configService.js";
import { logger } from "../lib/logger.js";
import { NOT_BEING_DELETED_SQL } from "../services/projectDelete.js";
import { dispatchDependencyMatches } from "../services/dependencyMatchService.js";
import type { GraphifyGraph } from "../../../../shared/types/graphifyGraph.js";
import { readableGraph } from "../../../../shared/types/neverReadLists.js";
import { callbackCode, cleanReference, graphErrorValue } from "../services/graphError.js";

const router: IRouter = Router();

// How many due runs one dispatch tick claims. Kept small so a single serverless
// invocation stays well under its time budget; the cron fires every 5 min and
// drains the backlog across ticks.
const DISPATCH_BATCH = 2;
// A running row older than this is considered stuck (its serverless invocation
// died before it could record success/failure) and is swept to failed.
const STUCK_MINUTES = 20;
/**
 * How long a MANUAL run may sit `queued` before it is presumed abandoned. The
 * client creates it and then fires POST /runs/:id/execute without awaiting, so
 * the only way to stay queued this long is for that second request never to
 * have arrived.
 */
const STRANDED_MANUAL_MINUTES = 10;
/**
 * How long a baseline scan may sit in `queued` before it is presumed dead.
 * Starting one is capped at the function's own 300s ceiling, so ten minutes is
 * comfortably past any legitimate start.
 */
const BASELINE_STUCK_MINUTES = 10;
/**
 * The point in a tick after which step 10 starts no model check work, leaving
 * a margin under the 300 s function limit for a smoke test already in flight.
 */
const MODEL_CHECK_DEADLINE_MS = 240_000;
/**
 * The point in a tick after which step 11 starts no security data work. Its
 * chunks are at most 30 s, so the last one ends inside the 300 s limit.
 */
const SECURITY_DATA_DEADLINE_MS = 240_000;
/** Step 12 starts no dependency match after this point in the tick. */
const DEPENDENCY_MATCH_DEADLINE_MS = 270_000;
/** Step 8b starts no dependency read after this point in the tick. */
const DEPENDENCY_DEADLINE_MS = 120_000;
/** Step 8c reads no more routine files after this point in the tick. */
const CODE_INDEX_DEADLINE_MS = 170_000;

/**
 * Constant-time-ish bearer check against CRON_SECRET. Vercel Cron sends
 * `Authorization: Bearer <CRON_SECRET>` when the secret is configured. When no
 * secret is set the endpoint is refused outright (never left open).
 */
function authorized(header: string | undefined): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  if (!header) return false;
  const expected = `Bearer ${secret}`;
  if (header.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= header.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/**
 * Cron-only dispatcher (spec §5.4). Not behind requireAuth — mounted before it
 * and guarded by CRON_SECRET. Steps 3 and 4 are the baseline scan's only
 * execution surface, since a scan cannot fit in one function invocation, and
 * steps 5 to 8 are additive: each records its own failures and none may delay
 * the run dispatch above it.
 *   1. Sweep stuck `running` rows (>20 min) to `failed`.
 *   1b. Fail manual runs stranded in `queued` with no execution.
 *   1c. Release decided (approved or edited) runs nobody started.
 *   2. Claim up to DISPATCH_BATCH due `scheduled` rows with FOR UPDATE SKIP
 *      LOCKED so concurrent ticks never grab the same run, flip them to
 *      `queued`, and execute each inline.
 *   3. Sweep baseline scans stuck in `queued` (start died before submitting).
 *   4. Collect baseline scans whose Message Batch has ended.
 *   4b. The same sweep and collection for code reviews (0051).
 *   5. Extract UI style profiles waiting to be read (0042).
 *   6. Jira app retention (0043).
 *   7. Start graph indexes waiting in `queued` (0048).
 *   8. Act on connect-time setup choices still outstanding (0048).
 *   9. Run one queued domain extraction (0052).
 *   10. The model check (0055): at most daily, or at once for a flagged purpose.
 *   11. Refresh the local vulnerability data (0059): each source at most daily,
 *       chunked, carried across ticks.
 */
async function dispatchHandler(req: Request, res: Response): Promise<void> {
  if (!authorized(req.header("authorization"))) {
    res.sendStatus(401);
    return;
  }
  const tickStarted = Date.now();

  // 1. Stuck-run sweep.
  const swept = await db.execute(
    sql`UPDATE runs SET status = 'failed', finished_at = now(),
          error = 'Run timed out (no result recorded within ${sql.raw(String(STUCK_MINUTES))} minutes).'
        WHERE status = 'running'
          AND started_at < now() - interval '${sql.raw(String(STUCK_MINUTES))} minutes'
        RETURNING id`,
  );
  const sweptCount = swept.rows.length;
  await recordDispatcherStop(swept.rows.map((r) => Number((r as { id: number }).id)), "run_timed_out");

  // 1b. Stranded manual runs (0044 PR3). A manual run is now created `queued`
  // and executed by a separate request the client fires without awaiting, so a
  // tab closed in the gap between the two leaves a row nobody will ever
  // execute — and the sweep above only looks at `running`. A manual run is
  // created and executed within seconds, so `created_at` is a safe clock here.
  //
  // Deliberately scoped to `trigger = 'manual'`: a scheduled run also passes
  // through `queued` (this dispatcher claims it, then runs it in the same
  // invocation), but its `created_at` can be thirty days old, so the same
  // predicate would reap one that was claimed a second ago. A scheduled run
  // stranded by an invocation that died mid-claim is a separate, pre-existing
  // gap, recorded in CLAUDE.md §14 rather than papered over here.
  //
  // `started_at IS NULL` is what makes `created_at` a safe clock, and it is the
  // whole case this sweep is for: a run that was never executed at all. The two
  // human-in-the-loop exits (approve a parked plan, regenerate a revised one)
  // also park the row in `queued` for a client-fired start, but their
  // `created_at` is as old as the run — without this clause the predicate is
  // already true the instant they queue, and a cron tick landing in the second
  // before the client's call would fail a run that is about to start. Those
  // rows have run before, so `started_at` is set and they are excluded.
  const strandedManual = await db.execute(
    sql`UPDATE runs SET status = 'failed', finished_at = now(),
          error = 'Run was never started (the browser closed before execution began). Run it again.'
        WHERE status = 'queued'
          AND trigger = 'manual'
          AND started_at IS NULL
          AND created_at < now() - interval '${sql.raw(String(STRANDED_MANUAL_MINUTES))} minutes'
        RETURNING id`,
  );
  const strandedCount = strandedManual.rows.length;
  await recordDispatcherStop(strandedManual.rows.map((r) => Number((r as { id: number }).id)), "never_started");

  // 1c. Decided runs nobody started. Approving a parked plan or editing a plan
  // leaves the run `queued` for the browser to start; a browser closed in
  // between used to leave it there for ever, blocking its item. Released after
  // the same 10 minutes (scheduledDispatch.releaseStrandedDecisions).
  const releasedDecisions = await releaseStrandedDecisions();

  // 2. Atomically claim due scheduled runs.
  const claimed = await db.execute(
    // A project being deleted (TA-8) is skipped, and its row is share-locked
    // while the claim is made: a delete marking it either waits for this claim
    // and then sees the run in flight, or has marked it and the run is skipped.
    sql`UPDATE runs SET status = 'queued'
        WHERE id IN (
          SELECT r.id FROM runs r
          JOIN projects p ON p.id = r.project_id
          WHERE r.status = 'scheduled' AND r.scheduled_at <= now()
            AND ${NOT_BEING_DELETED_SQL}
          ORDER BY r.scheduled_at
          LIMIT ${sql.raw(String(DISPATCH_BATCH))}
          FOR UPDATE OF r SKIP LOCKED
          FOR SHARE OF p SKIP LOCKED
        )
        RETURNING id`,
  );
  const ids = claimed.rows.map((r) => Number((r as { id: number }).id));

  if (sweptCount > 0 || strandedCount > 0 || releasedDecisions.length > 0 || ids.length > 0) {
    logger.info(
      { swept: sweptCount, stranded: strandedCount, released: releasedDecisions, claimed: ids },
      "dispatch-runs tick",
    );
  }

  // Execute claimed runs sequentially — each executeRun never throws (it records
  // failure on the row), so one bad run can't abort the batch.
  //
  // The run-order re-check happens here rather than at scheduling time: the gap
  // between the two is exactly where a new blocker appears, and a run nobody is
  // watching should not start into an order its owner never agreed to (0038).
  //
  // Before that, two checks a run nobody is watching must pass
  // (scheduledDispatch.holdBeforeDispatch): no other run on its item is in
  // progress, and the person who scheduled it is still in the project's
  // workspace. Either one holds the run with the reason shown on its page.
  let held = 0;
  const dispatchedItems = new Set<number>();
  for (const id of ids) {
    const check = await holdBeforeDispatch(id, dispatchedItems);
    if (check.held) {
      held++;
      continue;
    }
    if (await holdIfOrderChanged(id)) {
      held++;
      continue;
    }
    if (check.workItemId != null) dispatchedItems.add(check.workItemId);
    await executeRun(id);
  }

  // 3. Sweep baseline scans stuck in `queued`.
  //
  // A scan is inserted `queued`, then flipped to `scanning` once its batch is
  // accepted. If the function is killed in between — the file-fetch loop
  // against a large repository is the realistic way that happens — the row
  // stays `queued`: nothing collects it, because collection only looks at
  // `scanning`, and every retry is refused by the duplicate check, which
  // treats `queued` as active. The repository becomes permanently
  // un-scannable. The start path is itself capped at 300s, so anything still
  // `queued` after this long is dead, not slow.
  const sweptScans = await db.execute(
    sql`UPDATE baseline_scans SET status = 'failed', finished_at = now(),
          error = 'Scan did not finish starting (no batch was submitted within ${sql.raw(String(BASELINE_STUCK_MINUTES))} minutes). Start it again.'
        WHERE status = 'queued'
          AND created_at < now() - interval '${sql.raw(String(BASELINE_STUCK_MINUTES))} minutes'
        RETURNING id`,
  );
  const sweptScanCount = sweptScans.rows.length;
  if (sweptScanCount > 0) {
    logger.warn({ swept: sweptScanCount }, "baseline scans swept from queued to failed");
  }

  // 4. Collect finished baseline scans (0035). A baseline scan runs as an
  // Anthropic Message Batch precisely because it cannot fit in a 300s function;
  // this tick is what notices the batch has ended. Polling is cheap — a
  // retrieve per in-flight scan — and collectBaselineScan never throws, so a
  // scan that cannot be collected is marked failed rather than polled forever.
  let collected = 0;
  const pending = await listScansAwaitingCollection();
  for (const scan of pending) {
    if (await collectBaselineScan(scan)) collected++;
  }
  if (pending.length > 0) {
    logger.info({ pending: pending.length, collected }, "baseline scan collection tick");
  }

  // 4b. The code review's sweep and collector (0051).
  //
  // Same two steps as 3 and 4 above, on its own tables. A review is one
  // Message Batch for exactly the reason a security scan is: it cannot fit in
  // one function invocation. A row left `queued` means the start died before
  // submitting, and nothing else would ever look at it, because collection
  // only polls `scanning` and every retry is refused by the duplicate check.
  const sweptReviews = await db.execute(
    sql`UPDATE review_scans SET status = 'failed', finished_at = now(),
          error = 'Review did not finish starting (no batch was submitted within ${sql.raw(String(BASELINE_STUCK_MINUTES))} minutes). Start it again.'
        WHERE status = 'queued'
          AND created_at < now() - interval '${sql.raw(String(BASELINE_STUCK_MINUTES))} minutes'
        RETURNING id`,
  );
  if (sweptReviews.rows.length > 0) {
    logger.warn({ swept: sweptReviews.rows.length }, "code reviews swept from queued to failed");
  }

  let reviewsCollected = 0;
  const pendingReviews = await listReviewsAwaitingCollection();
  for (const scan of pendingReviews) {
    if (await collectReview(scan)) reviewsCollected++;
  }
  if (pendingReviews.length > 0) {
    logger.info({ pending: pendingReviews.length, collected: reviewsCollected }, "code review collection tick");
  }

  // 5. Extract UI style profiles that are waiting (0042).
  //
  // Last and additive on purpose: a project-creation insert or a repository
  // rebind queues a row, and this is what picks it up when nobody opens the
  // settings page. It runs AFTER the run dispatch so a slow repository read
  // can never delay a scheduled run, and dispatchPendingProfiles records its
  // own failures on the row rather than throwing.
  let profiles: number[] = [];
  try {
    profiles = await dispatchPendingProfiles();
    if (profiles.length > 0) logger.info({ profiles }, "ui style extraction tick");
  } catch (err) {
    logger.warn({ err }, "UI style extraction tick failed");
  }

  // 6. Jira app retention (0043): an installation disabled longer than the
  // window loses its account links and unused codes. Additive and last, like
  // step 5, and its own failure is never the dispatcher's.
  let jiraRetention = { installations: 0, links: 0, codes: 0 };
  try {
    jiraRetention = await runJiraRetention();
    if (jiraRetention.installations > 0) logger.info({ ...jiraRetention }, "jira retention tick");
  } catch (err) {
    logger.warn({ err }, "Jira retention tick failed");
  }

  // 7. Start indexes waiting in `queued` (0048).
  //
  // A repository parks there when the handoff to the Graphify microservice
  // could not be made — it was unreachable, or it refused — and when a commit
  // queues a re-index rather than paying for the handoff inside the response
  // the committer is waiting on. Before this, the request that asked for an
  // index was the only chance it ever got: the handoff was `void fetch(...)`,
  // so on @vercel/node it could be frozen before leaving, and the row sat
  // reading `indexing` for an index that never started.
  //
  // Additive and after the run dispatch, like steps 5 and 6, so a slow
  // microservice can never delay a scheduled run.
  let indexesStarted: number[] = [];
  try {
    indexesStarted = await dispatchQueuedIndexes();
    if (indexesStarted.length > 0) logger.info({ indexesStarted }, "graph index dispatch tick");
  } catch (err) {
    logger.warn({ err }, "Graph index dispatch tick failed");
  }

  // 8. Act on connect-time setup choices that are still outstanding (0048).
  //
  // Only `index_scan` reaches here: a baseline scan reads every source file,
  // submits a Message Batch and is collected minutes later by step 4 of this
  // same tick, so it cannot be started from the connect request. It waits for
  // the index to settle first, because the scan's file discovery prefers a
  // built graph over the raw tree.
  //
  // Last, for the same reason as the two steps above.
  let setupsActed: number[] = [];
  try {
    setupsActed = await dispatchPendingSetups();
    if (setupsActed.length > 0) logger.info({ setupsActed }, "repository setup tick");
  } catch (err) {
    logger.warn({ err }, "Repository setup tick failed");
  }

  // 8b. Read dependency inventories (SD-1b).
  //
  // Beside step 8 because this is the other thing a repository gets after it
  // is connected: a repository never read is due, as is one asked for on
  // demand and one whose latest snapshot is over a week old. Never in the
  // connect request, so connecting never waits on it. A few per tick, each
  // under its own claim, and nothing started after DEPENDENCY_DEADLINE_MS so
  // the steps below keep their time.
  let dependencyReads: number[] = [];
  if (Date.now() - tickStarted < DEPENDENCY_DEADLINE_MS) {
    try {
      dependencyReads = await dispatchDependencyReads(tickStarted + DEPENDENCY_DEADLINE_MS);
      if (dependencyReads.length > 0) logger.info({ dependencyReads }, "dependency inventory tick");
    } catch (err) {
      logger.warn({ err }, "Dependency inventory tick failed");
    }
  }

  // 8c. Build routine indexes (M-2a).
  //
  // Only M repositories whose project's workspace has the M language pack:
  // queued on connect or re-detect, by an admin's Rebuild, or by the daily
  // check that the default branch has moved. A build carries a cursor, so one
  // that runs past CODE_INDEX_DEADLINE_MS stops between batches and the next
  // tick resumes it; one claim per build, so two ticks never build one
  // repository.
  let codeIndex: Awaited<ReturnType<typeof dispatchCodeIndexes>> | null = null;
  if (Date.now() - tickStarted < CODE_INDEX_DEADLINE_MS) {
    try {
      codeIndex = await dispatchCodeIndexes(tickStarted + CODE_INDEX_DEADLINE_MS);
      if (codeIndex.queued + codeIndex.worked > 0) logger.info({ codeIndex }, "routine index tick");
    } catch (err) {
      logger.warn({ err }, "Routine index tick failed");
    }
  }

  // 9. Run one queued domain extraction (0052, PR 2b).
  //
  // One per tick, and last. An extraction is a single large model call on the
  // project owner's own key, so a tick that started several at once would
  // turn one sweep into several simultaneous charges. Nothing waits on the
  // result: the rules it writes are `proposed`, and the review queue that
  // reads them is a later PR.
  let extractionsStarted = 0;
  try {
    extractionsStarted = await dispatchQueuedExtractions();
    if (extractionsStarted > 0) logger.info({ extractionsStarted }, "domain extraction tick");
  } catch (err) {
    logger.warn({ err }, "Domain extraction tick failed");
  }

  // 10. The model check (0055).
  //
  // Keeps each purpose's model setting pointing at a model that works. Real
  // work at most once a day, or at once for a purpose a call flagged as
  // missing; its claim stops two ticks checking the same provider. Last, and
  // bounded so it ends well inside the function's 300 s whatever the steps
  // above used: whatever it cannot reach carries to the next tick. It never
  // touches a run, so a failure here cannot fail one.
  let modelCheck: Awaited<ReturnType<typeof runModelCheck>> | null = null;
  const modelBudget = Math.min(CHECK_BUDGET_MS, MODEL_CHECK_DEADLINE_MS - (Date.now() - tickStarted));
  if (modelBudget > 0) {
    try {
      modelCheck = await runModelCheck(undefined, modelBudget);
      if (modelCheck.checked.length > 0) logger.info({ ...modelCheck }, "model check tick");
    } catch (err) {
      logger.warn({ err }, "Model check tick failed");
    }
  }

  // 11. The security data refresh (0059, SD-1a).
  //
  // Keeps Kandryn's own copy of public vulnerability data current. Each source
  // is claimed on its own and is due at most once a day; work is chunked and
  // stops starting at the deadline, so whatever a busy tick cannot reach
  // resumes on the next one from its cursor. It touches no run, scan or gate;
  // step 12 reads it to match dependency inventories.
  let securityData: Awaited<ReturnType<typeof runSecurityDataStep>> | null = null;
  if (Date.now() - tickStarted < SECURITY_DATA_DEADLINE_MS) {
    try {
      securityData = await runSecurityDataStep(tickStarted + SECURITY_DATA_DEADLINE_MS);
      if (securityData.loaded.length + securityData.carried.length + securityData.failed.length > 0) {
        logger.info({ ...securityData }, "security data tick");
      }
    } catch (err) {
      logger.warn({ err }, "Security data tick failed");
    }
  }

  // 12. Match dependency inventories against the vulnerability data (SD-1c).
  //
  // After step 8b (a new inventory has no match yet) and step 11 (a refresh
  // moves the change log past a snapshot's cursor, and then only the packages
  // named by the changed advisories are matched again), so both reach it in
  // the same tick when time allows. Local SQL and code only. One claim per
  // repository; nothing started after DEPENDENCY_MATCH_DEADLINE_MS, and what a
  // busy tick cannot reach is still due on the next.
  let dependencyMatches = 0;
  if (Date.now() - tickStarted < DEPENDENCY_MATCH_DEADLINE_MS) {
    try {
      const matched = await dispatchDependencyMatches(tickStarted + DEPENDENCY_MATCH_DEADLINE_MS);
      dependencyMatches = matched.length;
      if (matched.length > 0) logger.info({ matched }, "dependency match tick");
    } catch (err) {
      logger.warn({ err }, "Dependency match tick failed");
    }
  }

  res.json({
    swept: sweptCount,
    dispatched: ids.length - held,
    held,
    baselineSwept: sweptScanCount,
    baselinePending: pending.length,
    baselineCollected: collected,
    extractionsStarted,
    reviewsSwept: sweptReviews.rows.length,
    reviewsPending: pendingReviews.length,
    reviewsCollected,
    uiStyleExtracted: profiles.length,
    jiraLinksRevoked: jiraRetention.links,
    indexesStarted: indexesStarted.length,
    setupsActed: setupsActed.length,
    dependencyReads: dependencyReads.length,
    codeIndexesQueued: codeIndex?.queued ?? 0,
    codeIndexesWorked: codeIndex?.worked ?? 0,
    dependencyMatches,
    modelsChanged: modelCheck?.changes ?? 0,
    securityDataLoaded: securityData?.loaded.length ?? 0,
    securityDataFailed: securityData?.failed.length ?? 0,
  });
}

// Vercel Cron invokes the path with a GET; POST is accepted too for manual
// triggering. Both still require the CRON_SECRET bearer (checked in-handler).
router.get("/internal/dispatch-runs", dispatchHandler);
router.post("/internal/dispatch-runs", dispatchHandler);

/**
 * Nightly audit-log retention cleanup. Not behind requireAuth — mounted before
 * it and guarded by the same CRON_SECRET bearer as the dispatcher. Deletes rows
 * older than each team's plan retention window (and orphan rows > 30 days).
 * Intended to be invoked by a Vercel cron; can also be triggered manually.
 */
async function auditCleanupHandler(req: Request, res: Response): Promise<void> {
  if (!authorized(req.header("authorization"))) {
    res.sendStatus(401);
    return;
  }
  const result = await runRetentionCleanup();
  logger.info({ deleted: result.deleted }, "Audit log retention cleanup complete");
  // Verify the tamper-evident hash chains after retention has pruned old rows
  // (governance item 7). Verification runs on the retained set; a broken chain is
  // logged loudly for investigation.
  const broken = await verifyAllChains();
  if (broken.length > 0) {
    logger.error({ broken }, "Audit hash-chain verification FAILED for one or more teams");
  } else {
    logger.info("Audit hash-chain verification passed for all teams");
  }
  res.json({ deleted: result.deleted, chainsBroken: broken.length });
}

router.get("/internal/audit-cleanup", auditCleanupHandler);

/**
 * The model settings and the last 50 changes (0055), for the platform
 * operator. Guarded by the same CRON_SECRET bearer; there is no UI. Model ids
 * appear here on purpose, as they do in the alert email: neither reaches a
 * customer.
 */
router.get("/internal/model-settings", async (req: Request, res: Response): Promise<void> => {
  if (!authorized(req.header("authorization"))) {
    res.sendStatus(401);
    return;
  }
  res.json(await readModelReport());
});

/**
 * The local vulnerability data, per source (0059), for the platform operator.
 * Same CRON_SECRET guard as model-settings; no UI. Error codes are failureCopy
 * codes: raw errors are only ever in the server log.
 */
router.get("/internal/security-data", async (req: Request, res: Response): Promise<void> => {
  if (!authorized(req.header("authorization"))) {
    res.sendStatus(401);
    return;
  }
  res.json(await readSecurityDataReport());
});
router.post("/internal/audit-cleanup", auditCleanupHandler);

/**
 * One-time credential-encryption backfill. Not behind requireAuth — mounted
 * before it and guarded by the same CRON_SECRET bearer. Encrypts any plaintext
 * rows in integration_configs / team_integrations in place after
 * CONFIG_ENCRYPTION_KEY is set in production. Idempotent (skips already-encrypted
 * rows) and safe to re-run; no-ops when the key is unset.
 */
async function encryptConfigsHandler(req: Request, res: Response): Promise<void> {
  if (!authorized(req.header("authorization"))) {
    res.sendStatus(401);
    return;
  }
  const result = await backfillEncryption();
  logger.info(result, "Credential encryption backfill complete");
  res.json(result);
}

router.get("/internal/encrypt-configs", encryptConfigsHandler);
router.post("/internal/encrypt-configs", encryptConfigsHandler);

/**
 * Graphify microservice callback (spec Phase 2). Not behind requireAuth —
 * mounted before it and guarded by the shared GRAPHIFY_SERVICE_SECRET. The
 * microservice POSTs the built graph (or an error) for a repo_id when indexing
 * finishes.
 */
router.post("/internal/graphify-callback", async (req: Request, res: Response): Promise<void> => {
  const secret = req.header("x-service-secret");
  if (!process.env.GRAPHIFY_SERVICE_SECRET || secret !== process.env.GRAPHIFY_SERVICE_SECRET) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const { repo_id, graph, error_code, reference, error } = (req.body ?? {}) as {
    repo_id?: number;
    graph?: { nodes?: unknown[] } | null;
    error_code?: unknown;
    reference?: unknown;
    error?: unknown;
  };
  const repoId = Number(repo_id);
  if (!Number.isFinite(repoId)) {
    res.status(400).json({ error: "Invalid repo_id" });
    return;
  }

  if (error_code || error || !graph) {
    // Only a known code and a reference are kept (M-0). Any text the service
    // sends (an older service still sends `error`) is never logged, stored or
    // shown: it can quote a file the extractor was parsing.
    const code = callbackCode(error_code);
    const ref = cleanReference(reference);
    logger.warn({ repoId, code, reference: ref }, "Graphify indexing failed");
    await db
      .update(repositoriesTable)
      .set({ graphStatus: "failed", graphError: graphErrorValue(code, ref) })
      .where(eq(repositoriesTable.id, repoId));
    res.status(200).json({ received: true });
    return;
  }

  // Never-read files are removed before extraction in the indexing service;
  // this drops any that a service without that step still sent (M-0).
  const kept = readableGraph(graph as unknown as GraphifyGraph) as unknown as { nodes?: unknown[] };
  const nodeCount = Array.isArray(kept.nodes) ? kept.nodes.length : 0;
  await db
    .update(repositoriesTable)
    .set({
      graphJson: kept as typeof repositoriesTable.$inferInsert.graphJson,
      graphBuiltAt: new Date(),
      graphNodeCount: nodeCount,
      graphStatus: "succeeded",
      graphError: null,
    })
    .where(eq(repositoriesTable.id, repoId));

  logger.info({ repoId, nodes: nodeCount }, "Graph stored");
  res.status(200).json({ received: true, nodes: nodeCount });
});

export default router;
