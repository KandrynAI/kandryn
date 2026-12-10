# Model settings — data-layer checks (0055)

The unit tests beside the source (`modelUpdateCore.test.ts`,
`modelUpdate.test.ts`, `modelSettings.test.ts`) cover every decision with an
injected store. `claim.ts` covers what only Postgres can say:

1. **The claim.** Five claims raced directly: exactly one wins. A claim inside
   the four-minute window is refused; a stale one wins only while some purpose
   is due (never checked, flagged, or checked over 24 hours ago).
2. **The flag.** `noteModelFailure` on a model-not-found error marks every
   purpose on that model `failing` and due, and changes no `model_id`.
3. **A change.** `applyChange` writes the row and one change-log row together,
   and refuses (writing nothing) when the row no longer names the old id,
   so a change made by hand during a check stands.
4. **Seeding** never overwrites an existing row.

Needs `DATABASE_URL`; truncates `model_settings`, `model_change_log` and
`model_provider_state`. Use the throwaway-Postgres recipe in
`../sequence-verify/README.md`, then:

```
psql $DATABASE_URL -f ../../../../docs/db/0055_model_settings.sql
pnpm exec tsx scripts/model-verify/claim.ts
```
