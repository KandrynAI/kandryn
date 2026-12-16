# Dependency inventory (0060, 0064): data-layer checks

The unit tests beside the source (`src/services/dependencies/*.test.ts`,
`src/services/fileRead.test.ts`) cover every parser, discovery, the
lockfile-and-manifest rule, the caps and the large-file reader without a
database. `inventory.ts` here covers what only Postgres can say. Every provider
call goes to a fake source that records what was requested, or (Team access) to
a stubbed `fetch` that answers 401, so nothing leaves the machine.

| Area | Checks |
|---|---|
| Claim | Five racing claims, one winner; the regression planted (the condition removed lets several win); a fresh claim is not retaken, one over 10 minutes old is; no URL, no claim |
| Due | Requested first, then never read, then over 7 days old; a fresh snapshot, a live claim and no URL are not due |
| Read | A ready snapshot and its entries under the owner's id; no `.env` file is ever requested; excluded folders are not read; lockfile version with direct from the manifest; `==` exact, `>=` a range; the stack profile keeps its fields and gains `versions` |
| Partial and failed | A file that fails to read makes the snapshot partial with its reason; an unreadable tree is failed with a failureCopy code and the claim released; a truncated tree is partial; a read that died is finished as interrupted; a repository with no dependency files is ready |
| Prune | Five reads keep three snapshots; pruned entries go with them; pruning is scoped to the owner |
| Dispatcher | Two concurrent ticks never read one repository twice; nothing starts after the deadline; a repository read after a tick listed it is not claimed again unless a fresh read was asked for (planted: the due check removed fails it) |
| Routes | POST queues (202) and reads nothing inline; another user's repository is 404 on both routes; the summary carries counts and per-manifest outcomes but no package names or versions; a failure shows failureCopy, never provider text |
| Team access | On a shared project a member reads the summary, a member (its creator included) asking for a read is 403 `admin_only`, an admin is 202, another workspace's admin is 404 on both; with no workspace connection the background read fails as `workspace_repository_missing` and sends nothing (the creator's own token is never used), a member and an admin get their two wordings; with one, only the workspace's token is sent; no response carries a user id; a project being deleted is not due, a stale mark is |

## Running it

Needs `DATABASE_URL` and a throwaway `CONFIG_ENCRYPTION_KEY` (the Team access
section stores connections encrypted), and **truncates `repositories`, the three
dependency tables, `projects`, `teams`, `team_members`, `team_integrations` and
`integration_configs`**. Use a throwaway Postgres (the recipe is in
`scripts/sequence-verify/README.md`), build the schema with `drizzle-kit push`,
then drop the dependency tables and columns and apply the two migrations by
hand, so the constraint names are the real ones:

```sh
psql $DATABASE_URL -c "DROP TABLE dependency_alerts, repository_dependencies, dependency_snapshots" \
  -c "ALTER TABLE repositories DROP COLUMN dependencies_requested_at, DROP COLUMN dependencies_claimed_at" \
  -f ../../docs/db/0060_dependency_inventory.sql -f ../../docs/db/0064_dependency_read_claim.sql
LOG_LEVEL=silent pnpm exec tsx scripts/dependency-verify/inventory.ts
```
