# The never-read filter (M-0): data-layer checks

`neverRead.ts` puts a fixture repository holding one file of each never-read
kind, each with its own marker string, through stack detection
(`GitService.connect`), the dependency read, the indexing callback and the
repository page, then searches every row of every table, every response and
every log line for the markers. The provider is a fake behind the real filter
(`GitService.forClient`), so nothing leaves the machine.

| Area | Checks |
|---|---|
| Detection | `never_read_summary` counts every path-rule file, by kind in display order, with no path; no never-read path is requested |
| Dependency read | Ready, no never-read path requested, the summary refreshed |
| Graphs | The indexing callback stores no never-read node and no edge touching one |
| Repository page | The total and kinds with counts; `null` (nothing shown) at zero; an outsider gets 404 |
| Nowhere | No marker in any stored row, response or log line |

Needs `DATABASE_URL` with every `docs/db/*.sql` applied (0071 included).
Truncates repositories and the dependency tables. Run:
`DATABASE_URL=... pnpm exec tsx scripts/neverread-verify/neverRead.ts`
