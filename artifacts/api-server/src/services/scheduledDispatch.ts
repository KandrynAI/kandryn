import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { clerkClient } from "@clerk/express";
import { db, projectsTable, runActionClaimsTable, runsTable, tasksTable, teamMembersTable } from "@workspace/db";
import * as audit from "./auditService.js";
import { projectAccess } from "./access.js";
import { isShared, runStarter, worksOnProject } from "./accessCore.js";
import { describeFailure, FAILURE_COPY } from "./failureCopy.js";
import { dispatchHoldReason, type DispatchHold } from "./scheduledDispatchCore.js";
import { sendScheduledRunHeld } from "./emailService.js";
import { recordDispatcherStop } from "./runEvents.js";
import { logger } from "../lib/logger.js";

/**
 * The checks a due scheduled run passes before the dispatcher starts it, and
 * the sweep that frees an item whose decided run was never started.
 *
 * A scheduled run starts with nobody watching, so it must not start into a
 * situation its starter did not agree to. Two such situations, besides the
 * run order (sequenceGate.holdIfOrderChanged):
 *   - another run on the same item is already in progress, which would put
 *     two runs on one branch at once;
 *   - the person who scheduled it has left the project's workspace, so the
 *     work would run on the workspace's connections for someone who no
 *     longer belongs to it.
 * Either one HOLDS the run: status `held`, the reason stored as a fixed
 * failureCopy sentence (the run page shows it), and the right people told.
 */

/**
 * Check one claimed (`queued`) scheduled run before it starts. Returns the
 * work item id and whether it was held. `dispatchedItems` holds the items this
 * tick has already started a run on, so two due runs on one item never start
 * back to back in one tick.
 *
 * Fails closed: if the check itself fails, the run goes back to `scheduled`
 * and the next tick tries again. It never starts a run it could not check.
 */
export async function holdBeforeDispatch(
  runId: number,
  dispatchedItems: ReadonlySet<number>,
): Promise<{ held: boolean; workItemId: number | null }> {
  try {
    const [run] = await db.select().from(runsTable).where(eq(runsTable.id, runId));
    if (!run || run.status !== "queued") return { held: true, workItemId: null };

    // The starter as the read rule sees them NOW, in the project's own
    // workspace (TA-1): a member who left a shared project's workspace fails it.
    const starter = runStarter(run);
    const access = await projectAccess(starter, run.projectId);
    const starterWorksOnProject = access != null && worksOnProject(access);

    const reason = await db.transaction(async (tx) => {
      // The item row lock is the one run creation takes (TA-5), so a manual
      // run being created on the item at this moment is ordered against us.
      await tx.select({ id: tasksTable.id }).from(tasksTable).where(eq(tasksTable.id, run.workItemId)).for("update");
      const [other] = await tx
        .select({ id: runsTable.id })
        .from(runsTable)
        .where(
          and(
            eq(runsTable.workItemId, run.workItemId),
            ne(runsTable.id, runId),
            inArray(runsTable.status, ["queued", "running"]),
          ),
        )
        .limit(1);
      const why = dispatchHoldReason({
        starterWorksOnProject,
        otherRunActive: other != null,
        itemDispatchedThisTick: dispatchedItems.has(run.workItemId),
      });
      if (why) {
        await tx
          .update(runsTable)
          .set({ status: "held", finishedAt: new Date(), error: FAILURE_COPY[why].sentence })
          .where(and(eq(runsTable.id, runId), eq(runsTable.status, "queued")));
      }
      return why;
    });
    if (!reason) return { held: false, workItemId: run.workItemId };
    await recordDispatcherStop([runId], reason, "warn");

    const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, run.projectId));
    audit.log({
      userId: starter,
      teamId: project?.teamId ?? null,
      action: "run.held",
      entityType: "run",
      entityId: runId,
      metadata: { workItemId: run.workItemId, reason },
    });
    await notifyHeld(run, project ?? null, reason);
    logger.info({ runId, reason }, "Scheduled run held at dispatch");
    return { held: true, workItemId: run.workItemId };
  } catch (err) {
    logger.error({ runId, err }, "Dispatch check failed — returning the run to scheduled");
    await db
      .update(runsTable)
      .set({ status: "scheduled" })
      .where(and(eq(runsTable.id, runId), eq(runsTable.status, "queued")))
      .catch((e) => logger.error({ runId, err: e }, "Returning the run to scheduled failed"));
    return { held: true, workItemId: null };
  }
}

/**
 * Who is told. An item that was busy: the person who scheduled the run, who
 * can start it again. A starter who left: the project's workspace admins (or
 * the creator of a project that is not shared), because the person who
 * scheduled it can no longer see it. Addresses are never logged.
 */
async function notifyHeld(
  run: typeof runsTable.$inferSelect,
  project: typeof projectsTable.$inferSelect | null,
  reason: DispatchHold,
): Promise<void> {
  try {
    const [item] = await db.select().from(tasksTable).where(eq(tasksTable.id, run.workItemId));
    if (!item) return;
    let recipients: string[];
    if (reason === "held_starter_left") {
      if (project && isShared(project)) {
        const admins = await db
          .select({ userId: teamMembersTable.userId })
          .from(teamMembersTable)
          .where(and(eq(teamMembersTable.teamId, project.teamId!), eq(teamMembersTable.role, "admin")));
        recipients = admins.map((a) => a.userId);
      } else {
        recipients = project ? [project.userId] : [];
      }
    } else {
      recipients = [runStarter(run)];
    }
    const emails = (await Promise.all(recipients.map(primaryEmailFor))).filter((e): e is string => e != null);
    await sendScheduledRunHeld(emails, {
      itemTitle: item.title,
      itemKey: item.externalId,
      runId: run.id,
      failure: describeFailure(reason),
      forAdmins: reason === "held_starter_left",
    });
  } catch (err) {
    logger.warn({ runId: run.id, err }, "Run-held email failed");
  }
}

async function primaryEmailFor(userId: string): Promise<string | null> {
  try {
    const user = await clerkClient.users.getUser(userId);
    return user.primaryEmailAddress?.emailAddress ?? user.emailAddresses[0]?.emailAddress ?? null;
  } catch {
    return null;
  }
}

/** The stale limit for a decided run left `queued`: the manual sweep's own. */
export const STRANDED_DECISION_MINUTES = 10;

/**
 * Release decided runs nobody started (item f).
 *
 * Approving a parked plan, and editing a plan, put the run back to `queued`
 * for the browser to start with a second request. A browser closed in between
 * left the run `queued` for ever, and a `queued` run blocks its item (TA-5).
 * Those runs have run before, so `started_at` is set; the time they were
 * queued is the approval (`approved_at`) or the plan revision the edit wrote,
 * whichever is later. After the same 10 minutes the manual sweep allows, the
 * run is failed with a fixed sentence and its regeneration claim removed, so
 * the item is free and the run can be started again.
 */
export async function releaseStrandedDecisions(minutes = STRANDED_DECISION_MINUTES): Promise<number[]> {
  const released = await db.execute(
    sql`UPDATE runs r SET status = 'failed', finished_at = now(), error = ${FAILURE_COPY.decision_never_started.sentence}
        WHERE r.status = 'queued'
          AND r.started_at IS NOT NULL
          AND COALESCE(
                GREATEST(r.approved_at, (SELECT max(cp.created_at) FROM change_plans cp WHERE cp.run_id = r.id)),
                r.started_at
              ) < now() - make_interval(mins => ${minutes})
        RETURNING r.id, r.user_id, r.run_by_user_id, r.work_item_id`,
  );
  const rows = released.rows as Array<{ id: number; user_id: string; run_by_user_id: string | null; work_item_id: number }>;
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r.id));
  await recordDispatcherStop(ids, "decision_never_started");
  await db
    .delete(runActionClaimsTable)
    .where(and(inArray(runActionClaimsTable.runId, ids), eq(runActionClaimsTable.action, "regenerate")));
  for (const r of rows) {
    audit.log({
      userId: r.run_by_user_id ?? r.user_id,
      teamId: null,
      action: "run.released",
      entityType: "run",
      entityId: Number(r.id),
      metadata: { workItemId: Number(r.work_item_id), reason: "decision_never_started" },
    });
  }
  return ids;
}
