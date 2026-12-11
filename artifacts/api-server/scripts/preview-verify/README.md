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

```sh
CLERK_SECRET_KEY=sk_test_x pnpm exec tsx scripts/preview-verify/mockupClaim.ts
CLERK_SECRET_KEY=sk_test_x pnpm exec tsx scripts/preview-verify/behaviorClaim.ts
```
