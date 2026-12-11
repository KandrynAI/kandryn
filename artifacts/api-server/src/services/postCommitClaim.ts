/**
 * The two post-commit agents a person starts by hand, Veria (review) and
 * Narratia (runbook): who holds the work, and why the last attempt failed.
 * One new column, `runs.runbook_started_at` (0056).
 *
 * The claim (B4) is one conditional UPDATE, the move the screen mockup's
 * "drawing" claim makes: Postgres re-checks the WHERE clause against the
 * committed row when two requests race, so exactly one of them updates a row
 * and only that one calls the model. The route used to read the status, then
 * write "running" unconditionally, so two clicks inside the gap both called.
 *
 * Veria keeps the claim's time in `runs.review` while it runs (`{claimedAt}`):
 * that column is the review's own record and is null whenever the review is
 * not done, and every reader gates on `review_status = 'done'`. Narratia keeps
 * it in `runs.runbook_started_at` (0056), because `runbook` is the markdown and
 * keeps the last runbook while a new target is generated. For both, a claim
 * older than five minutes, or a "running" row with no time at all (stuck
 * before the time was kept), may be taken again.
 *
 * The failure code (B3) goes in `runs.agent_failures`, the column that already
 * holds `{agent, code}` per failed agent and is already served as a fixed
 * sentence and action by `publicRun`. One entry per agent, replaced on each
 * attempt and removed on success. A generation writes that column whole, but
 * a run is only reviewed or documented once committed, after its last
 * generation.
 */
import { sql, type SQL } from "drizzle-orm";
import type { FailureCode } from "./failureCopy.js";

/** A Veria or runbook claim older than this may be taken by another request. */
export const REVIEW_CLAIM_STALE_MS = 5 * 60_000;

/** The names the two agents' failures are stored under in `runs.agent_failures`. */
export const VERIA_AGENT = "veria";
export const NARRATIA_AGENT = "narratia";

/** Claim the review. Returns a row only for the request that won. */
export function claimReviewSql(runId: number, userId: string, claimedAt: string, staleBefore: string): SQL {
  return sql`UPDATE runs SET review_status = 'running',
      review = jsonb_build_object('claimedAt', ${claimedAt}::text)
    WHERE id = ${runId} AND user_id = ${userId}
      AND NOT (review_status IS NOT DISTINCT FROM 'done' AND review IS NOT NULL)
      AND NOT (review_status IS NOT DISTINCT FROM 'running'
               AND COALESCE(review->>'claimedAt', '') >= ${staleBefore})
    RETURNING id`;
}

/** Claim the runbook. Returns a row only for the request that won. */
export function claimRunbookSql(runId: number, userId: string, target: string, claimedAt: string, staleBefore: string): SQL {
  return sql`UPDATE runs SET runbook_status = 'running', runbook_target = ${target},
      runbook_started_at = ${claimedAt}::timestamptz
    WHERE id = ${runId} AND user_id = ${userId}
      AND NOT (runbook_status IS NOT DISTINCT FROM 'running'
               AND runbook_started_at IS NOT NULL
               AND runbook_started_at >= ${staleBefore}::timestamptz)
    RETURNING id`;
}

/**
 * `runs.agent_failures` with this agent's entry replaced by `{agent, code}`,
 * or removed when `code` is null. Every other entry is kept as it is; an
 * empty list is stored as null, matching `storedFailures`.
 */
export function withAgentFailure(agent: string, code: FailureCode | null): SQL {
  return sql`(
    SELECT CASE WHEN count(*) = 0 THEN NULL ELSE jsonb_agg(t.x) END FROM (
      SELECT e AS x FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(agent_failures) = 'array' THEN agent_failures ELSE '[]'::jsonb END
      ) e
      WHERE e->>'agent' IS DISTINCT FROM ${agent}
      UNION ALL
      SELECT jsonb_build_object('agent', ${agent}::text, 'code', ${code}::text) WHERE ${code}::text IS NOT NULL
    ) t)`;
}
