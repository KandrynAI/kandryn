/**
 * Who is doing what on a run right now (TA-5, migration 0067).
 *
 * Once members of a shared project can act on each other's runs, two people
 * can press the same button at once. Each action that must not run twice holds
 * a claim in `run_action_claims`:
 *
 *   - commit, regenerate, tests: the claim row IS the lock. It is taken in a
 *     transaction holding the run row's lock (`SELECT ... FOR UPDATE`), so the
 *     state check and the claim cannot interleave with another request's.
 *   - review, security, runbook: their existing conditional claims on `runs`
 *     stay the lock (0056, SEC-1). Their row here only records who, so other
 *     viewers can be told.
 *
 * A claim is released when its action finishes, whatever the outcome. A claim
 * left by a crashed request goes stale after the action's limit and can then
 * be taken over: five minutes, the limit the post-commit claims already use,
 * and for a regeneration twenty, the dispatcher's stuck-run sweep.
 */
import { OPERATOR_ACTOR, OPERATOR_NAME } from "./reportPeopleCore.js";
import { and, eq, inArray } from "drizzle-orm";
import { db, runActionClaimsTable, runsTable } from "@workspace/db";
import { REVIEW_CLAIM_STALE_MS } from "./postCommitClaim.js";
import { requesterName } from "./requester.js";

export const RUN_ACTIONS = ["commit", "regenerate", "review", "security", "tests", "runbook"] as const;
export type RunAction = (typeof RUN_ACTIONS)[number];

export const CLAIM_STALE_MS: Record<RunAction, number> = {
  commit: REVIEW_CLAIM_STALE_MS,
  regenerate: 20 * 60 * 1000,
  review: REVIEW_CLAIM_STALE_MS,
  security: REVIEW_CLAIM_STALE_MS,
  tests: REVIEW_CLAIM_STALE_MS,
  runbook: REVIEW_CLAIM_STALE_MS,
};

/**
 * What an action may not start beside. A commit during a regeneration would
 * commit a suggestion the regeneration is about to supersede, and the reverse
 * would supersede the one being committed.
 */
export const CLAIM_CONFLICTS: Record<RunAction, readonly RunAction[]> = {
  commit: ["commit", "regenerate"],
  regenerate: ["regenerate", "commit"],
  review: ["review"],
  security: ["security"],
  tests: ["tests"],
  runbook: ["runbook"],
};

export interface HeldClaim {
  action: RunAction;
  userId: string;
  claimedAt: Date;
}

/** Whether a claim taken at `claimedAt` still holds at `now`. Pure. */
export function isFresh(action: RunAction, claimedAt: Date, now: Date): boolean {
  return now.getTime() - claimedAt.getTime() < CLAIM_STALE_MS[action];
}

/** The fresh claims among `rows` that block `action`. Pure. */
export function blockingClaims(action: RunAction, rows: HeldClaim[], now: Date): HeldClaim[] {
  const conflicts = CLAIM_CONFLICTS[action];
  return rows.filter((r) => conflicts.includes(r.action) && isFresh(r.action, r.claimedAt, now));
}

type Run = typeof runsTable.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type ClaimResult =
  | { ok: true; claimedAt: Date; run: Run }
  | { ok: false; kind: "missing" }
  | { ok: false; kind: "state"; run: Run; refusal: string }
  | { ok: false; kind: "held"; run: Run; heldBy: HeldClaim };

/**
 * Take `action` on a run for `userId`. Inside one transaction: lock the run
 * row, check `precondition` against the locked row (a non-null answer is a
 * refusal), check no fresh conflicting claim, then write the claim. `onClaim`
 * runs inside the same transaction after the claim is written, for a state
 * change that must happen together with it.
 */
export async function claimRunAction(
  runId: number,
  action: RunAction,
  userId: string,
  opts: {
    precondition?: (run: Run) => string | null;
    onClaim?: (tx: Tx, run: Run) => Promise<void>;
    now?: Date;
  } = {},
): Promise<ClaimResult> {
  const now = opts.now ?? new Date();
  return db.transaction(async (tx) => {
    const [run] = await tx.select().from(runsTable).where(eq(runsTable.id, runId)).for("update");
    if (!run) return { ok: false, kind: "missing" } as const;
    const refusal = opts.precondition?.(run) ?? null;
    if (refusal) return { ok: false, kind: "state", run, refusal } as const;

    const rows = await tx
      .select({ action: runActionClaimsTable.action, userId: runActionClaimsTable.userId, claimedAt: runActionClaimsTable.claimedAt })
      .from(runActionClaimsTable)
      .where(and(eq(runActionClaimsTable.runId, runId), inArray(runActionClaimsTable.action, [...CLAIM_CONFLICTS[action]])));
    const blocking = blockingClaims(action, rows as HeldClaim[], now);
    if (blocking.length > 0) return { ok: false, kind: "held", run, heldBy: blocking[0] } as const;

    await tx
      .insert(runActionClaimsTable)
      .values({ runId, action, userId, claimedAt: now })
      .onConflictDoUpdate({
        target: [runActionClaimsTable.runId, runActionClaimsTable.action],
        set: { userId, claimedAt: now },
      });
    if (opts.onClaim) await opts.onClaim(tx, run);
    return { ok: true, claimedAt: now, run } as const;
  });
}

/**
 * Record who holds an action whose lock lives elsewhere (review, security,
 * runbook). Called only after that lock was won, so it simply overwrites.
 */
export async function recordRunAction(runId: number, action: RunAction, userId: string, claimedAt: Date): Promise<void> {
  await db
    .insert(runActionClaimsTable)
    .values({ runId, action, userId, claimedAt })
    .onConflictDoUpdate({
      target: [runActionClaimsTable.runId, runActionClaimsTable.action],
      set: { userId, claimedAt },
    });
}

/**
 * Release a claim, but only the one this request took: a request whose claim
 * went stale and was taken over must not delete the new holder's row.
 */
export async function releaseRunAction(runId: number, action: RunAction, userId: string, claimedAt: Date): Promise<void> {
  await db
    .delete(runActionClaimsTable)
    .where(
      and(
        eq(runActionClaimsTable.runId, runId),
        eq(runActionClaimsTable.action, action),
        eq(runActionClaimsTable.userId, userId),
        eq(runActionClaimsTable.claimedAt, claimedAt),
      ),
    );
}

/** Release `action` on a run whoever holds it (the regeneration finishing in another request). */
export async function releaseRunActionAny(runId: number, action: RunAction): Promise<void> {
  await db
    .delete(runActionClaimsTable)
    .where(and(eq(runActionClaimsTable.runId, runId), eq(runActionClaimsTable.action, action)));
}

/** The fresh claims on a run. */
export async function freshClaims(runId: number, now = new Date()): Promise<HeldClaim[]> {
  const rows = await db
    .select({ action: runActionClaimsTable.action, userId: runActionClaimsTable.userId, claimedAt: runActionClaimsTable.claimedAt })
    .from(runActionClaimsTable)
    .where(eq(runActionClaimsTable.runId, runId));
  return (rows as HeldClaim[]).filter((r) => (RUN_ACTIONS as readonly string[]).includes(r.action) && isFresh(r.action, r.claimedAt, now));
}

// ---------------------------------------------------------------------------
// Names. A display name only, never an email address (`displayNameOf`).
// Cached briefly per instance, because the run page polls while it is active.
// ---------------------------------------------------------------------------

/** What a person is called when Clerk has no name for them. */
export const UNNAMED = "Another member";
const NAME_TTL_MS = 5 * 60 * 1000;
const names = new Map<string, { name: string; at: number }>();

export async function displayName(userId: string): Promise<string> {
  if (userId === OPERATOR_ACTOR) return OPERATOR_NAME;
  const hit = names.get(userId);
  if (hit && Date.now() - hit.at < NAME_TTL_MS) return hit.name;
  const name = (await requesterName(userId)) ?? UNNAMED;
  names.set(userId, { name, at: Date.now() });
  return name;
}

export type BusyMap = Partial<Record<RunAction, { by: string; byMe: boolean; since: string }>>;

/** Who holds each fresh claim on a run, by name, for the page. */
export async function busyMap(runId: number, viewerId: string): Promise<BusyMap> {
  const out: BusyMap = {};
  for (const c of await freshClaims(runId)) {
    out[c.action] = { by: await displayName(c.userId), byMe: c.userId === viewerId, since: c.claimedAt.toISOString() };
  }
  return out;
}
