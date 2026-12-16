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

## Matching (`match.ts`, 0069, SD-1c)

The pure rules (each ecosystem's versions, every match state, the order, end
of life, links) are unit tests in `src/services/dependencies/match.test.ts`.
`match.ts` covers what only Postgres can say. Nothing leaves the machine.

| Area | Checks |
|---|---|
| Five ecosystems | For npm, NuGet, Maven, PyPI and Go: an exact version in range is affected by its own advisory with the fixed version shown; the fixed version itself is outside; a declared range is possibly affected (Go has none: go.mod states exact versions); an unparseable version is "could not compare"; a withdrawn advisory is ignored; NuGet names ignore case, PyPI names follow PEP 503; severity as given or none; direct and file come through; totals count packages, not rows |
| Order | Malicious, then known exploited (joined through the advisory's CVE alias), then severity, then exploit likelihood (same join) |
| End of life | Past, within 6 months, supported, from the lifecycle table and `stack_profile.versions` |
| Incremental | After a refresh only the packages the changed advisories name are matched again; an unchanged finding keeps its row; a narrowed advisory stops matching, a withdrawn one's finding goes, a new one is found; a new read is matched in full |
| Claim | Five racing claims, one winner, with the regression planted; two concurrent ticks never match one repository twice; nothing starts after the deadline; a project being deleted is not due and cannot be claimed, a stale mark does not hold it back |
| Stale data | A source older than 3 days is named with its age; "last refreshed" is the oldest source used; a source the repository does not use is not named |
| Routes | A member reads the list, is not offered Read again and is refused it (403 `admin_only`); an admin is offered it; the summary carries the chip counts; an outsider gets 404 on all three routes; advisory text is passed as data; no response carries a user id |
| Speed | 1,500 packages against 234,000 npm advisories: the lookup uses the `(ecosystem, name)` index, and the time is printed |

`match.ts` needs `DATABASE_URL` and truncates the dependency, repository,
project, team and `security_*` tables.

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
