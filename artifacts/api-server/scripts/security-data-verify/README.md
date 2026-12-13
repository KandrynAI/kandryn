# Security data (0059): data-layer checks

The unit tests beside the source (`src/services/securityData/*.test.ts`) cover
the parsers, the cursor, the fetcher's host list, the zip reader, freshness and
the alert rule without a database. `job.ts` here covers what only Postgres can
say. Every request goes to a fake fetch that serves fixtures and refuses any
URL it does not know, so nothing leaves the machine.

| Area | Checks |
|---|---|
| Claim | Five racing claims, one winner; the regression planted (the condition removed lets several win); a claim over 4 minutes old is retaken; not due inside 24 hours; npm never claimed before its seed sets a cursor |
| Two ticks | Two concurrent `runSecurityDataStep` calls load each source exactly once between them |
| First load | Only the five ecosystems are stored; another ecosystem's record is never written; no change log during a first load; exploit scores kept only for known CVE ids; every request on an allowed host; no bulk export fetched |
| Run twice | A second full run leaves the same rows, ids and change log, and fetches no advisory record |
| Cursor | Only records newer than the cursor are fetched; a withdrawn record is marked; a modified one has its packages replaced; the change log records each |
| Source down | Old rows kept; `last_error_code` is the failureCopy code; one alert after several failures, not one per tick; a success clears it all |

## Running it

Needs `DATABASE_URL`, and **truncates the seven security data tables**. Use a
throwaway Postgres (the recipe is in `scripts/sequence-verify/README.md`), then
apply the two migrations by hand, so the constraint names are the real ones:

```sh
psql $DATABASE_URL -f ../../docs/db/0059_security_data.sql -f ../../docs/db/0063_security_data_alerts.sql
LOG_LEVEL=silent pnpm exec tsx scripts/security-data-verify/job.ts
```
