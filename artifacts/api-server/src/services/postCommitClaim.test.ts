import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  NARRATIA_AGENT,
  REVIEW_CLAIM_STALE_MS,
  VERIA_AGENT,
  claimReviewSql,
  claimRunbookSql,
  withAgentFailure,
} from "./postCommitClaim.js";
import { publicAgentFailures } from "./failureCopy.js";

/**
 * The SQL's shape. That the condition actually makes two racing requests
 * produce one winner is proved against a real Postgres in
 * scripts/preview-verify/reviewClaim.ts, which also plants the regression.
 */
const dialect = new PgDialect();
const render = (q: Parameters<PgDialect["sqlToQuery"]>[0]) => dialect.sqlToQuery(q);

test("B4: the review claim is one conditional UPDATE, scoped to the owner, refusing a fresh claim and a finished review", () => {
  const q = render(claimReviewSql(7, "u_1", "2026-12-11T10:05:00.000Z", "2026-12-11T10:00:00.000Z"));
  const text = q.sql.replace(/\s+/g, " ");
  assert.match(text, /^UPDATE runs SET review_status = 'running'/);
  assert.match(text, /WHERE id = \$\d+ AND user_id = \$\d+/);
  assert.match(text, /NOT \(review_status IS NOT DISTINCT FROM 'done' AND review IS NOT NULL\)/);
  assert.match(text, /NOT \(review_status IS NOT DISTINCT FROM 'running' AND COALESCE\(review->>'claimedAt', ''\) >= \$\d+\)/);
  assert.match(text, /RETURNING id$/);
  assert.deepEqual(q.params, ["2026-12-11T10:05:00.000Z", 7, "u_1", "2026-12-11T10:00:00.000Z"]);
  assert.equal(REVIEW_CLAIM_STALE_MS, 5 * 60_000);
});

test("B4: the runbook claim records its time and refuses only a fresh running claim", () => {
  const q = render(claimRunbookSql(7, "u_1", "markdown", "2026-12-11T10:05:00.000Z", "2026-12-11T10:00:00.000Z"));
  const text = q.sql.replace(/\s+/g, " ");
  assert.match(text, /^UPDATE runs SET runbook_status = 'running', runbook_target = \$\d+, runbook_started_at = \$\d+::timestamptz/);
  assert.match(text, /WHERE id = \$\d+ AND user_id = \$\d+/);
  assert.match(
    text,
    /NOT \(runbook_status IS NOT DISTINCT FROM 'running' AND runbook_started_at IS NOT NULL AND runbook_started_at >= \$\d+::timestamptz\) RETURNING id$/,
  );
  assert.deepEqual(q.params, ["markdown", "2026-12-11T10:05:00.000Z", 7, "u_1", "2026-12-11T10:00:00.000Z"]);
});

test("B3: a failure code replaces only that agent's entry, and null removes it", () => {
  const set = render(withAgentFailure(VERIA_AGENT, "declined"));
  assert.match(set.sql, /e->>'agent' IS DISTINCT FROM \$\d+/);
  assert.match(set.sql, /jsonb_build_object\('agent', \$\d+::text, 'code', \$\d+::text\)/);
  assert.ok(set.params.includes("veria") && set.params.includes("declined"));
  const clear = render(withAgentFailure(NARRATIA_AGENT, null));
  assert.ok(clear.params.includes("narratia") && clear.params.includes(null));
});

test("B3: the stored entry is served as the fixed sentence and action, like any agent failure", () => {
  const served = publicAgentFailures([{ agent: VERIA_AGENT, code: "declined" }, { agent: NARRATIA_AGENT, code: "no_credentials" }]);
  assert.deepEqual(served?.map((f) => [f.agent, f.code, f.sentence]), [
    ["veria", "declined", "The agent declined this request."],
    ["narratia", "no_credentials", "No agent key is available for this run."],
  ]);
});
