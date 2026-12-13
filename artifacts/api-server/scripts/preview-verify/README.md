# Change preview — data-layer checks

`mockupClaim.ts` covers the screen mockup's "drawing" claim, which lives inside
`suggestions.preview` (jsonb) rather than in a column of its own. The unit
tests in `src/services/preview/` pin the request logic around the claim with
an in-memory store; this script pins the SQL itself against a real Postgres:
first claim wins, a fresh claim refuses, a stale one (over three minutes) is
reclaimed, `ready` refuses without `redraw`, only the ui kind's
`detail.mockup` changes, two racing claims produce one winner, and a late
finisher cannot overwrite a newer claim.

Check 6b plants the regression (the same UPDATE without its claim condition)
and expects BOTH racers to win, so a pass on 6a means the condition is doing
the work.

It needs `DATABASE_URL`, truncates `suggestions`, `runs`, `tasks` and
`projects`, and uses the throwaway-Postgres recipe in
`../sequence-verify/README.md`. No trigger or hand-applied migration is
needed: `drizzle-kit push` is enough.

`behaviorClaim.ts` covers the behavior table's "preparing" claim the same way.
The claim SQL is shared (`src/services/preview/detailClaim.ts`, keyed on the
kind and the detail key), so it also checks that a drawing in progress and a
table in progress on one suggestion do not disturb each other. Check 7b plants
the same regression.

`reviewClaim.ts` covers the two post-commit claims in `runs.ts`
(`src/services/postCommitClaim.ts`). Veria's claim time lives in `runs.review`
(jsonb) while it runs and the runbook's in `runs.runbook_started_at` (0056),
so for both a claim over five minutes old is reclaimed. It also
checks that a Veria or runbook failure code is written into
`runs.agent_failures` beside the generation failures, replaced on a retry and
removed on success. Check 2b plants the regression. It truncates `runs`,
`tasks` and `projects`.

```sh
CLERK_SECRET_KEY=sk_test_x pnpm exec tsx scripts/preview-verify/mockupClaim.ts
CLERK_SECRET_KEY=sk_test_x pnpm exec tsx scripts/preview-verify/behaviorClaim.ts
CLERK_SECRET_KEY=sk_test_x pnpm exec tsx scripts/preview-verify/reviewClaim.ts
```

`securityClaim.ts` covers the security scan's claim (SEC-1,
`claimSecuritySql`). Its time is merged into `runs.security_scan` as
`claimedAt`, so the previous result survives the claim and is returned by it
(that is what a scan again matches tickets against). It checks a fresh claim
refuses, a stale one is taken, a finished scan refuses without `again`, an
overridden gate refuses even with it, and two racing claims make one winner.
Check 2c plants the unconditional UPDATE and expects both racers to win.
Section 4 checks that a gate a critical or high finding blocks is never
scanned again, while one blocked only because a file could not be scanned is;
4f plants the claim without that clause and expects it to take the row.

```sh
CLERK_SECRET_KEY=sk_test_x pnpm exec tsx scripts/preview-verify/securityClaim.ts
```
