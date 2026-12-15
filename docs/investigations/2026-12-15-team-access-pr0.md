# Team access, PR0: read-only investigation

Dec 15, 2026. Read against `origin/main` at `6ad3ad7`. Nothing was changed: no file, branch or migration.

**How each fact was checked.** Server paths are relative to `artifacts/api-server/src/`; client paths to `artifacts/dev-copilot/src/`.
- **Verified (read)**: I read the lines myself.
- **Verified (sweep)**: one of five read-only sweeps read the lines. I re-read the load-bearing ones and say so where I did.
- **Not verified**: inferred from code, never run.

---

## The five findings that most change the plan

1. **Work items belong to whoever synced them, and nothing stops a second copy.**
   - Sync finds existing items by `tasks.user_id = syncer` and inserts new rows with the syncer's id (`services/syncService.ts:347, 374, 396`).
   - There is no unique key on `(project_id, external_id)`, in Drizzle (`lib/db/src/schema/tasks.ts:76-78`) or in `docs/db`.
   - So if a member were simply allowed to sync, **every work item would be created again under their name.** Every route that reads a work item filters by `tasks.user_id`.
   - Work items must be read by project, and the unique key must exist, **before** members can sync. Verified (read).

2. **Credentials follow a person, and that person's *active* workspace, not the project.**
   - `resolveGitCreds(owner)` and `resolveModelKeys(owner)` work out the workspace from the user id they are given, via `getTeamForUser` (most recently joined) (`services/gitToken.ts:68`, `services/modelKey.ts:157`).
   - Run actions pass `run.userId`. Opening Commit, Regenerate, the mockup or Approve to members as they stand would push with the run starter's personal GitHub token, or spend their personal model key.
   - **It already happens for admins:**
     - graph rebuild uses the repository creator's git credentials (`routes/repositories.ts:649`);
     - domain extraction uses the project creator's model key (`services/domainExtractService.ts:202, 259`);
     - UI style extraction uses the creator's git credentials (`services/uiStyle/uiStyleService.ts:161`).
   - Credentials must come from the **project's** workspace, plus the **actor's own** personal override where the workspace allows it. Verified (read) for the resolvers; the call sites are Verified (sweep).

3. **Access checks compare against the caller's active workspace, and several ignore visibility.**
   - The run read rule (`routes/runs.ts:402-411`), the scan view rule (`services/baselineScanCore.ts:205-209`) and `canAdminister` (`services/resourceAdmin.ts:36-39`) all test `project.team_id === req.teamId`. None of them reads `visibility`.
   - `req.teamId` is one workspace: the most recently joined.
   - **The one existing check that matches what you want is the Jira panel's.** It joins `team_members` on the project's own team and requires `visibility = 'team'` (`services/jiraExt/issueView.ts:87-102`). That is the right shape for the shared check, and it also works for people in two workspaces. Verified (read).

4. **There are no "personal projects" except legacy ones, but admin reports already break the rule.**
   - Every project created since 0017 is written `visibility: 'team'` with a team id (`routes/projects.ts:124, 296`). Nothing in the app or API lets a user choose personal.
   - The only personal projects are rows from before 0017. No migration ever backfilled them (`docs/db/0017_multitenancy.sql` adds columns only), so they keep `team_id NULL, visibility 'personal'`. Their count is unknown: query A2.
   - **Admin reports leak today.** They select rows owned by any member of the admin's workspace (`routes/reports.ts:316-326`), never by project. An admin sees members' runs on their personal projects and on projects in other workspaces.
   - Verified (read).

5. **This is a sweep, not a patch, but a member can open a board after the first PR.**
   - There are 158 routes (CLAUDE.md says 146) and 131 `eq(<table>.userId, <someone>)` predicates across routes and services.
   - The board needs five reads: project, work items, repositories, runs and run order. All five can move to one shared check with no schema change.
   - The app already has the pattern for showing only what a person can do: capability flags the server returns, read by the client (`canUpload`, `canEdit`, `policy.canOverride`, `canScan`, `canReview`). Extend that, rather than inventing client-side rules.

---

## 1. Every access check, and whether a member passes

"Member" means a plain workspace member who is not the creator, on a team-visible project in their own workspace. "Creator" means `projects.user_id`, or the row's `user_id` (equal today; query A5). **Bold** marks a member pass.

| Area | Route(s) | Check today (file:line) | Member passes? | Refused with | Source |
|---|---|---|---|---|---|
| Project | GET /projects | creator OR (`team_id = req.teamId` AND visibility team) (projects.ts:155-163). Counts use `tasks.user_id` and `runs.user_id` = caller (:166-180) | **Yes** (list), but every count reads 0 | n/a | Verified (read) |
| Project | GET /projects/:id | `projects.user_id = caller` (projects.ts:407-410) | No | 404 "Project not found" | Verified (read) |
| Project | PATCH, DELETE /projects/:id | creator OR canAdminister (:431-438, delete similar) | Admin only | 403 | Verified (read) |
| Project | GET /projects/:id/jira-fields | creator OR canAdminister (:592-599); credentials are actor plus project team (:606) | Admin only | 404 | Verified (read) |
| Project | POST /projects/:id/sync | `projects.user_id = caller` (:640-644); `syncProject(caller)` | No | 404 | Verified (read) |
| Project | GET, POST /projects/:id/work-items | project `user_id = caller`; tasks `user_id = caller` (:678-694, :718+) | No | 404 | Verified (read) |
| Project | POST /projects, /projects/backfill | any signed-in user; creates in their workspace | Yes (anyone may create) | n/a | Verified (sweep) |
| Work item | PATCH /work-items/:id, /breakdown, /push-to-plm | `tasks.user_id = caller` (workItems.ts:50, :122, :186) | No | 404 | Verified (sweep) |
| Work item | POST /work-items/:id/runs | `tasks.user_id = caller` (runs.ts:146-148); repository by `user_id` (repoResolver.ts:19) | No | 404 "Work item not found" | Verified (read) |
| Sequence | POST /work-items/:id/sequence-check, /impact, /event | `tasks.user_id` / `sequence_checks.user_id` = caller (sequenceService.ts:100; sequence.ts:48, :77) | No | 404 | Verified (sweep) |
| Sequence | GET /projects/:id/run-order | `projects.user_id = caller` (sequenceService.ts:548) | No | 404 | Verified (sweep) |
| Sequence | GET /team/sequence-policy · PUT · GET /sequence-overrides* | team read · requireAdmin · requireAdmin plus `team_id = req.teamId` | **Yes** / admin / admin | 403 | Verified (sweep) |
| Run | GET /runs | `runs.user_id = caller` (runs.ts:369) | No (own only) | empty | Verified (sweep) |
| Run | GET /runs/:id, /events | creator OR `project.team_id = req.teamId`, no visibility check (runs.ts:402-411, :564-573) | **Yes** | 403 | Verified (read) |
| Run | GET /runs/:id/tree | `run.userId === caller` (runs.ts:680-683) | No | 403 | Verified (sweep) |
| Run | POST /runs/:id/execute, /plan/regenerate, /cancel, /commit, /review, /security, /runbook, /remediation-draft, /security/remediate | `runs.user_id = caller` (runs.ts:629, 757, 880, 933, 1095, 1303, ~1630, 1247, 1863). The claim SQL is also user-scoped (postCommitClaim.ts:41, 52, 117) | No | 404 | Verified (sweep) |
| Run | POST /runs/:id/plan/revise | `run.userId !== caller` gives 403 (runService.ts:1402) | No | 403 | Verified (sweep) |
| Run | POST /runs/:id/plan/approve, /reject | Second approver off: creator only. On: creator OR admin of the project's team; an approver may not approve their own run (runService.ts:1060-1086) | No (admin only, and only when second approver is on) | 404 off, 403 on | Verified (read) |
| Run | POST …/screen-mockup, …/behavior-table | `run.userId !== caller` (mockupService.ts:433; behaviorTableService.ts:351) | No | 403 | Verified (sweep) |
| Run | POST /runs/:id/security/override · GET …/overrides | creator OR same team, then canAdminister plus second-approver rules (aegisOverrideService.ts:89-149) | Read **yes**; override admin only | 403 / 409 | Verified (sweep) |
| Tests | POST /work-items/:id/tests/generate, /commit-script, /push | `tasks.user_id` and `runs.user_id` = caller (tests.ts:43, 68) | No | 404 / 422 | Verified (sweep) |
| Repository | GET /repositories, /:id, /:id/stack, /:id/graph; PATCH; DELETE; POST /:id/verify; POST graph upload | `repositories.user_id = caller` (repositories.ts:147, 183-186, 368, 396, 420, 524, 568, 680) | No | 404 / empty | Verified (sweep) |
| Repository | POST /repositories | project `user_id = caller` (:270) | No | 404 | Verified (sweep) |
| Repository | POST /repositories/:repoId/graph/rebuild | canAdminister (:607-621) | Admin only | 404 by design | Verified (sweep) |
| Repository | POST /repositories/estimate | signed in only | Yes | n/a | Verified (sweep) |
| Security scan | GET baseline, GET /baseline-scans/:id | creator of the repository OR `project.team_id = req.teamId`, no visibility check (baselineScanCore.ts:205-209) | **Yes** | 404 | Verified (read) |
| Security scan | estimate, start, acknowledge, push | canAdminister (baselineScanService.ts:141-160) | Admin only | 403 | Verified (sweep) |
| Code review | GET review, GET /review-scans/:id · estimate, start, acknowledge | same pair as the security scan (reviewScanService.ts:69-102) | **Yes** read; admin start | 404 / 403 | Verified (sweep) |
| Knowledge | GET /projects/:id/knowledge · uploads, complete, PATCH, DELETE | list rule (knowledge.ts:89-103) · creator OR canAdminister (:105-113) | **Yes** read; admin or creator write | 404 | Verified (sweep) |
| UI style | GET · extract, PATCH | list rule · creator OR canAdminister (uiStyle.ts:40-64) | **Yes** read; admin or creator write | 404 / 403 | Verified (sweep) |
| Domain | POST /projects/:id/domain/extract | list rule, then creator OR canAdminister (domain.ts:35-70) | Admin or creator | 403 | Verified (sweep) |
| Report | GET /reports/* (manager, 10 routes) | rows owned by caller, or by all members when the caller is admin (reports.ts:309-329); no project or workspace filter | Own runs only | 400 | Verified (read) |
| Report | GET /reports/executive, /reports/admin/* (8) | requireAdmin-style, then members' rows (reports.ts:1186-1204); aegis-failures and access-changes use `audit_log.team_id` | Admin only | 403 | Verified (sweep) |
| Report | GET /reports/confidence-distribution | also reads **any** project's `confidence_threshold` by the given id (reports.ts:614-621) | n/a (small cross-workspace read) | n/a | Verified (read) |
| Dashboard | GET /stats/dashboard, /tasks-by-status, /tasks-by-source, /recent-activity | `user_id = caller` (stats.ts:19, 29, 51, 64, 74) | Own only, so 0 | n/a | Verified (sweep) |
| Setting | GET, PUT, PATCH, DELETE /config; POST /config/test | personal (`req.userId`); test with `teamId` needs membership | Yes (own) | 403 | Verified (sweep) |
| Setting | GET /teams/:id/settings, /integrations, /members · PUT/POST/PATCH/DELETE | membership of `req.teamId` · requireAdmin | **Yes** read; admin write | 403 | Verified (sweep) |
| Setting | /audit, /audit/export.csv, /audit/verify | admin of `req.teamId` | Admin only | 403 | Verified (sweep) |
| Jira panel | GET /ext/jira/v1/issue | creator OR member of the project's team with visibility team (issueView.ts:87-102). Latest run and confidence still `runs.user_id = linked user` (:142, :162) | **Yes** (item); own runs only | uniform | Verified (read) |
| Legacy | /tasks*, /tasks/:taskId/suggestions, /commit, /complete | `user_id = caller` | No (personal flow) | 404 | Verified (sweep) |

---

## 2. The existing helper, and whether it can be the one check

**`services/resourceAdmin.ts`** (Verified, read):

```ts
export function canAdminister(actor: AdminActor, resource: AdminResource): boolean {
  return resource.teamId != null
    ? actor.teamRole === "admin" && actor.teamId === resource.teamId
    : actor.userId === resource.ownerUserId;
}
```

The Jira fields route uses it as `project.userId !== req.userId && !canAdminister(...)` (routes/projects.ts:592-599). PATCH and DELETE use the same shape. `resourceAdmin.guard.test.ts` already fails the build if a fifth inline copy of the admin rule appears.

**It cannot be the one check as written, for three reasons:**
1. It answers only "may administer". There is no "may read" or "may act as a member".
2. It trusts `actor.teamId`, the caller's *active* workspace, so someone who is an admin of two workspaces is an admin of only one of them.
3. It ignores `visibility`.

**Recommendation.** Keep `canAdminister` as the admin leaf of a new `services/access.ts`:

- `projectAccess(userId, projectId)`. One query: the project left-joined to `team_members` on `(project.team_id, userId)`. It returns `{project, role: 'creator' | 'admin' | 'member' | null}`.
  - `null` when the project is personal and the caller is not its creator, or when the caller is not a member of the project's workspace.
  - The role comes from **membership of the project's workspace**, never from `req.teamId`. That is the Jira panel's predicate.
- `can(access, action)`. A pure table of about 20 actions (read, run, commit, sync, createItem, administer, …), unit-testable with no database.
- Loaders that go through the project:
  - `runAccess(runId)` loads the run, then `projectAccess(run.project_id)`.
  - `workItemAccess`, `repositoryAccess` (via `repositories.project_id`), `scanAccess` and `suggestionAccess` work the same way.
- Every route calls exactly one loader and one `can`. Refusal follows the uiStyle precedent:
  - **404** when the caller cannot read the resource at all, so existence is not leaked;
  - **403** with failureCopy wording when they can read it but not do the action.

---

## 3. Schema: who carries what, missing links, changes, backfill

The full per-table matrix came from the schema sweep (Verified, sweep). In summary:

| Category | Tables |
|---|---|
| **User id only** | `tasks`, `repositories`, `runs`, `knowledge_sources`, `knowledge_chunks`, `ui_style_profiles`, `run_events`, `domain_rules`, `integration_configs`, `jira_account_links` |
| **Team id only** | `team_members`, `team_invites`, `team_integrations`. Also `baseline_scans`, `review_scans` and `aegis_overrides` (team plus a project or repository link, but no `user_id`) |
| **Both** | `projects`, `audit_log`, `domain_extractions`, `sequence_checks`, `sequence_overrides`, `work_item_links` |
| **Neither, reached through a parent** | `suggestions` and `change_plans` (via run), `suggestion_files`, `change_plan_files`, `baseline_findings`, `review_findings`, `domain_rule_evidence`, `jira_link_codes` |
| **Platform** | `model_*`, `security_*`, `jira_installations`, `jira_site_map`, `waitlist` |

**Team links with no foreign key anywhere:**
- `aegis_overrides.team_id` (0034:18)
- `baseline_scans.team_id` (0035:23)
- `review_scans.team_id` (0051:61)
- `domain_extractions.team_id` (0052:71)

**Project and repository links with no foreign key**, so rows survive their parent as orphans:
- `knowledge_sources.project_id` and `knowledge_chunks.project_id`. The Drizzle comment says the FK is in SQL; it is not.
- `ui_style_profiles.project_id`
- `domain_extractions.project_id` and `domain_rules.project_id`
- `review_scans.repository_id` and `review_scans.project_id`
- `baseline_scans.project_id` and `aegis_overrides.project_id`. Their comments also claim an SQL FK that does not exist.

**Other schema risks:**
- **Missing indexes:** there is no index on `runs.project_id` or `repositories.project_id`, and project-scoped reads will need both.
- **Indexes that `drizzle-kit push` may drop:** `projects_team_idx` (0017:67) and `runs_run_by_idx` (0017:74) exist only in SQL, so the next push could drop them (the documented push behaviour; not run).
- **No CHECK** ties `visibility = 'team'` to `team_id IS NOT NULL`.

**What must change for workspace access:**
1. A unique key on `tasks (project_id, external_id)`, applied only after duplicates are counted (A1). This is required before members sync.
2. Indexes on `runs (project_id, …)` and `repositories (project_id)`.
3. The visibility CHECK, added `NOT VALID`, then validated once A2 shows no team project without a workspace.
4. The missing FKs, added `NOT VALID`, then validated once A6 shows no orphans.
5. Drizzle declarations for every SQL-only index, so push stops threatening them.
6. No new columns are needed. `runs.team_id` is unnecessary, because access derives from `runs.project_id` → `projects.team_id`.

**Backfill: none needed for access.**
- Access reads `projects.team_id` and `visibility`, which every project since 0017 already has.
- `tasks.user_id`, `runs.user_id` and `repositories.user_id` stay as "created by". They stop deciding access. Nothing is rewritten.
- Legacy personal projects (A2) stay personal unless you decide otherwise (Decision 2).

All SQL is in the proposed block at the end. Verified (sweep) for the matrix; Verified (read) for the tasks key, the missing projects backfill, and the 0038 trigger being UPDATE-only.

---

## 4. Credentials: whose are used now, whose should be

**Today, a member can start nothing, so actor equals creator in every write.** Which credentials each path resolves:

| Path | Git | Model key | Tracker (Jira, Azure DevOps, Confluence) |
|---|---|---|---|
| Create, execute, regenerate, auto-commit, commit, run tree, mockup, behavior table | `run.userId` (runs.ts:211-213; runService.ts:506-511, 1260; mockupService.ts:225) | `run.userId` | n/a |
| Veria, Aegis, Narratia, remediation draft, tests, breakdown, sequence impact | `req.userId` (runs.ts:1154, 1399, 1699; tests.ts:119) | `req.userId` | Aegis ticket and test push: `req.userId` plus **`req.teamId`** (tests.ts:320; workItems.ts:232), not the project's team |
| Sync, project list, Jira fields, PLM writes | n/a | n/a | `getConfigs(actor, keys, project.teamId)`: workspace first, then the **actor's** personal copy (syncService.ts:356, 362; plmWrite.ts) |
| Work-item close to the tracker | n/a | n/a | `getConfigs(req.userId, …)` with **no team**: personal only (workItems.ts:62) |
| Runbook to Confluence | n/a | n/a | personal only (narratiaPushService.ts:61) |
| Graph rebuild (admin) · post-index callback | **repository creator** (repositories.ts:649; graphifyService.ts:375) | n/a | n/a |
| UI style extraction (admin or creator, or the dispatcher) | **project creator** (uiStyleService.ts:161) | n/a | n/a |
| Domain extraction (admin or creator) | n/a | **project creator** (domainExtractService.ts:202, 259) | n/a |
| Security scan or code review start (admin) · collection | actor · `scan.triggeredBy` | actor · `scan.triggeredBy` | n/a |
| Connect-time setup (dispatcher step 8) | repository creator, as actor (repoSetup.ts ~177) | same | n/a |
| Aegis override status re-post | **actor** (aegisOverrideService.ts:219) | n/a | n/a |

**The policy.**
- `teams.allow_personal_credentials` is honoured **only** by the git and model resolvers (gitToken.ts:81; modelKey.ts:129).
- Tracker and Confluence reads ignore it.
- Saving a personal credential is never refused: `PUT /config` and github-sync store it, and the resolvers then ignore it (config.ts:93-99, 171).

Verified (read) for the resolvers and `getConfig`; the call sites are Verified (sweep).

**Where a member could cause another person's personal credential to be used:**
1. **Already possible for admins today:**
   - graph rebuild spends the repository creator's personal GitHub token;
   - domain extraction spends the project creator's personal model key;
   - UI style extraction (and its dispatcher step) reads with the creator's token.
2. **If run actions opened up unchanged:**
   - Commit, Regenerate, Edit plan, the screen mockup, the behavior table, the run tree and an admin's Approve-then-execute would all use `run.userId`, the run starter's personal token or key.
   - A scheduled run uses its scheduler's credentials. That is right: they chose to start it.
3. **Someone in two workspaces:** the resolvers pick the workspace from `getTeamForUser`, the one joined most recently. A run on a workspace A project, started by someone whose active workspace is B, would spend **B's** workspace key and token on A's repository.

**Recommended rule:**
- Credentials belong to the **project's workspace**.
- A personal credential is used only when the **person taking the action** is its owner, and only if the **project's** workspace allows personal credentials.
- Applied to runs:
  - A run's generation (execute, regenerate, auto-commit) is "an action by whoever started the run". Use `run_by_user_id`'s personal override, else the workspace's.
  - Every later action (commit, review, scan, runbook, previews, tests) is an action by the person pressing the button.
  - Tracker reads and writes go through the same resolver, honouring the same policy, always with `project.team_id`.
- Implementation: one resolver signature, `resolve*({projectId or projectTeamId, actorUserId})`, and a guard test that fails if a resolver is called with a creator id (`run.userId`, `project.userId`, `repo.userId`) instead of the actor.

---

## 5. Attribution: where `runs.user_id` means "owner"

Verified (sweep). Key lines re-read: runs.ts:262/271, runService.ts:1060-1076.

| Use | Where | When the actor is not the creator |
|---|---|---|
| Credentials | runService.ts:506-511, 1260; mockupService; behaviorTableService | wrong person's personal credentials (§4) |
| Scheduled run emails (parked, completed, failed) | runService.ts:803, 979, 1013, to `run.userId` | correct if `user_id` = scheduler; wrong if repurposed as "project owner" |
| Held run email and audit | sequenceGate.ts:262, 275, to `run_by_user_id ?? user_id` | correct |
| Approval rights, "own run" check | runService.ts:1062-1086 (`isOwner`, `triggeredBy`) | approving another member's run is admin-only even with second approver off |
| Aegis override | aegisOverrideService.ts:96, 123, 196 | `triggeredBy` falls back to `user_id`; the remediation run never sets `run_by_user_id` (runs.ts:1994-2012), so a null starter is refused under second approver |
| Daily Kandryn-funded cap | runs.ts:219, per actor plus actor's workspace | should count the project's workspace |
| `agent_key_source` | stamped from the creator's preference | should be from the starter, with the project's workspace |
| Re-index after commit | runService.ts:942, 1226, `queueRepoIndex(repo, run.userId)` | indexes with the creator's credentials |
| Lists | GET /runs (:369), project counts (projects.ts:176), stats, reports, Jira panel latest run (issueView.ts:142, 162) | a member sees only their own runs; a teammate's runs are invisible |
| Reports | reports.ts:309-329 (`runs.user_id IN members`) | admins see members' personal-project runs; members see nothing |
| Audit | every route writes `userId: req.userId, teamId: req.teamId` | the actor is right; the **team is the active workspace, not the project's**, which is wrong for people in two workspaces |

**`run_by_user_id`** exists ("may differ from userId (project owner) in team context", schema runs.ts:242). It is set only at runs.ts:271, to the same value as `user_id`, and is never set on remediation runs.

**Recommendation.**
- `runs.user_id` keeps meaning "started by" (what it holds today), and `run_by_user_id` is always set equal to it.
- Ownership questions go to the project.
- Audit rows take `teamId` from the **project**.
- No column is renamed.

---

## 6. Deliberately restricted today, with a recommendation each

The comments are quoted from the code (Verified, sweep). "Starter" means `run_by_user_id`.

| Action | Today | Stated reason | Recommend |
|---|---|---|---|
| Execute a queued run | creator | "starting work is not something a team member should do on someone else's run" (runs.ts:626) | **Starter or admin.** An admin can unstick a run whose starter closed the tab. Members start their own runs |
| Regenerate after revise · Edit plan | creator | same; "refuses a committed run" | **Starter or admin** |
| Approve or reject a parked plan | creator (second approver off); creator or admin, not the starter (on) | "Deliberately NOT canAdminister on its own" (runService.ts:1068) | **Unchanged in spirit.** Off: starter or admin. On: an admin who is not the starter |
| Cancel | creator | none stated | **Starter or admin** |
| Commit | creator | none stated | **Member.** You listed commit as a member action. It uses the committer's credentials under §4 |
| Veria review, Aegis scan, Scan again, runbook | creator | "whoever presses the button funds that call" (runs.ts:1154) | **Member.** Funded by the presser under §4. The Scan again refusals are unchanged |
| Aegis override | admin of the project's team, or creator of a personal project | "no second admin to escalate to" | **Admin** (unchanged) |
| Screen mockup, behavior table | creator | "spends the run owner's key" | **Member.** Spends the presser's key under §4 |
| Remediation draft, Remediate now, tests generate, commit and push | creator | none stated | **Member** |
| Security scan or code review start, acknowledge, push | admin (or creator of a personal project) | "the single place the feature is gated"; "spends the workspace's model credentials on every file" | **Admin** (unchanged). Viewing is member |
| Graph rebuild | admin | "an administrative action" | **Admin** (unchanged), using workspace credentials |
| Domain extraction | admin or creator | none | **Admin** |
| Knowledge and UI style writes | admin or creator | "a solo user is never locked out" | **Admin, plus creator on a personal project** (Decision 6) |
| Project edit or delete | creator or admin | 0017 | **Admin, plus creator on a personal project** (Decision 1) |
| Connect, edit or delete a repository | creator | none | **Admin** (as you listed) |
| Sync, create, edit or break down work items, push to tracker, run-order check | creator | none | **Member** |

---

## 7. The app: what a member sees today, and what they should see

Verified (sweep), from page code and the server rule each call hits.

| Page | Today | Instead |
|---|---|---|
| Dashboard | every tile 0, "No runs yet.", "No recent activity yet."; tiles link to a board that errors | workspace counts for projects they can see |
| Project board | "Project not found" plus "Back to dashboard". The top bar still shows **Sync**, **Run order** and **New item** (registered before the early return); Sync toasts "Project not found" | full board; members get Sync, New item and Run |
| Runs list | "Project not found" | every run on the project, showing who started each |
| Run page | renders when reached by URL, but **Commit, Approve/Reject, Edit plan, Re-run, Veria, Aegis, Scan again, Push/Remediate, Runbook, Remediation draft, Push item to tracker, and TestStage** all fail with 404 or 403 toasts. Mockup and behavior table are correctly hidden via `isOwner` (run-detail.tsx:887); the override via `policy.canOverride` | actions per §6; anything not theirs hidden, or disabled with one line of reason |
| Repositories, repository detail | "No repositories found" with **Connect Repository** shown; detail reads "Repository Not Found", so the scan panels (which a member may read) never render | the repository and its scan results read-only; Connect only for admins |
| Project settings | gear link: red "Project not found."; with `?tab=knowledge` or `?tab=ui-style` the panels open read-only (correctly gated) | General tab read-only for members; edit controls for admins |
| Governance | "Project not found." | read-only summary |
| Reports | project list fine; summary "No activity in the last N days…" | workspace figures for projects they can see; admin tabs stay admin-only |
| History | "Nothing here yet" | their own runs (personal history is fine as is) |
| Context panel | counts 0, errors swallowed; "Connect repository…" shown; the Jira and GitHub dots read the member's **personal** config, so they show grey when the workspace holds the credentials | real counts; repository row read-only; dots from the effective credentials for the project |
| Settings | correct already: Workspace tab read-only with an amber note; admin sections hidden | unchanged |

**Approach.**
- The server returns `capabilities` on the project payload (and on the run payload) from the same `can()` table the routes enforce.
- The client shows a control only when the capability is true.
- Where the capability depends on state, the control renders disabled with a reason sentence. Example: "A different admin must approve this plan."
- This is the `canUpload`/`canEdit`/`canOverride`/`canScan` pattern already in five places.
- A guard test in the client can hold the rule that a write button is always gated by a capability.

---

## 8. Isolation tests

**A. Guard test, `services/access.guard.test.ts`, which fails the build.**
- Scans `routes/*.ts`, plus the services that load tenant rows on a route's behalf.
- Fails on:
  1. any `eq(<tenant>Table.userId, req.userId)` or `eq(<tenant>Table.teamId, req.teamId)` predicate;
  2. any `.from(projectsTable | runsTable | tasksTable | repositoriesTable | knowledgeSourcesTable | baselineScansTable | reviewScansTable | uiStyleProfilesTable | suggestionsTable)` in a route file not on an allowlist.
- Fails on any `router.<verb>(` block, mounted after `requireAuth`, that neither calls an `access.*` loader nor appears in `ACCESS_EXEMPT` with a reason. Exempt examples: `/teams/*`, `/config*`, `/invites/*`, `/audit*`, legacy `/tasks*`.
- Lands as a **ratchet**, like the em-dash ceiling: today's count is the ceiling, each PR lowers it, and the last PR sets it to zero. It never has to land all at once.
- It must be shown able to fail: plant one predicate and watch it go red, the practice from `indexClaim` and `claimQueued*`.

**B. Cross-workspace test, `scripts/access-verify/` (data layer, real Postgres).**
- **Seed:**
  - workspace A (admin `a-admin`, member `a-mem`);
  - workspace B (admin `b-admin`);
  - person `both`, a member of both, whose *active* workspace is B;
  - in each workspace: a project, work items, a run with suggestions and events, a repository, a security scan, a code review, a knowledge source and a UI style profile;
  - one legacy personal project of `a-mem` (no team).
- **Drive the real router** with the auth stub `invite-verify` already uses, then:
  1. Every `GET` route, called as `a-mem` with B's ids, answers **404**, and the body contains no B name or id. The route list is generated from the router, not hand-written, so a new route is covered automatically.
  2. Every list route as `a-mem` returns no B id.
  3. `a-admin`'s reports contain no run from `a-mem`'s personal project and nothing from B.
  4. `both` can open A's project although their active workspace is B, and a run they start on A's project resolves **A's** workspace credentials.
  5. `b-admin` cannot read `a-mem`'s personal project.
  6. A member's Commit never resolves another person's personal credential: the stubbed resolver records the id it was asked for.
- **Planted regression:** remove the membership join and expect test 1 to fail.

**C. A pure test of `can()`.** Every action, role and visibility combination is listed once as a fixture, so a change to who may do what is a visible diff.

---

## 9. The build, as small PRs in order

| # | PR | Files (main) | Schema | Tests | Risk | Size |
|---|---|---|---|---|---|---|
| 1 | **Access core and project reads.** `services/access.ts` (`projectAccess`, `can`, loaders); move GET /projects/:id, work-items list, run-order, GET /runs?projectId, repository reads (list, detail, stack, graph status), project counts and the scan views onto it; existing team reads (runs/:id, events, knowledge, uiStyle, domain readers) switch from `req.teamId` to membership; `capabilities` on the project; board, runs and context panel read it | access.ts, projects.ts, runs.ts (reads), repositories.ts (reads), sequenceService.ts (run order), baselineScanCore, reviewScanService, knowledge.ts, uiStyle.ts, domain.ts, project-board.tsx, runs.tsx, ContextPanel.tsx | none | `can()` pure, guard ratchet, access-verify (B1, B2, B4, B5) | Medium: reads only; a mistake leaks, caught by B1 | M |
| 2 | **Schema hygiene.** 0066 after checks A1 to A6; Drizzle declarations for every SQL-only index | lib/db schema, docs/db/0066 | yes (below) | run push on a throwaway database and read the drop list | Low | S |
| 3 | **Credentials by project.** Resolvers take `{projectTeamId, actorUserId}`; a tracker and Confluence resolver honouring the policy; fix workItems.ts:62, narratiaPushService.ts:61, `req.teamId` → `project.teamId` in tests and push-to-plm; rebuild, domain and UI style use workspace credentials; audit `teamId` from the project | gitToken.ts, modelKey.ts, configService.ts, ~25 call sites | none | resolver unit tests incl. the two-workspace person; guard against creator ids passed to a resolver; B6 | **High**: billing and wrong tokens; must be a no-op for single-person workspaces, tested | M |
| 4 | **Work items and sync for members.** Sync by project (`user_id` only on insert); create, edit, breakdown, push to tracker; sequence check and impact by project | syncService.ts, projects.ts, workItems.ts, sequence*.ts | needs #2's unique key | access-verify sync twice as two people = one set of rows | Medium: duplicate rows if #2 is skipped | M |
| 5a | **Starting and steering runs.** Create (work item via project), execute, cancel, approve and reject, revise and regenerate per §6; `run_by_user_id` always set; emails to the starter | runs.ts, runService.ts, sequenceGate.ts, RunPanel.tsx, run-detail.tsx (approval area) | none | access-verify; second-approver matrix | Medium | M |
| 5b | **Acting on a run.** Commit, Veria, Aegis, runbook, remediation, mockup, behavior table, tests, run tree; claim SQL scoped by run id after the access check | runs.ts, postCommitClaim.ts, mockupService, behaviorTableService, tests.ts, run-detail.tsx, TestStage.tsx | none | access-verify; claim races unchanged | Medium | L |
| 6 | **Reports, dashboard, stats, Jira panel runs.** Scope by projects the caller can see; admins stop seeing personal projects and other workspaces; fix the threshold read | reports.ts, stats.ts, issueView.ts, dashboard.tsx, ReportsPage | none | B3 | Low to medium: numbers change for admins | M |
| 7 | **Admin actions on repositories and projects.** Connect, edit and delete a repository; project create and delete per Decision 1; knowledge and UI style writes per Decision 6 | repositories.ts, projects.ts, knowledge.ts, uiStyle.ts, domain.ts, repositories.tsx, ProjectSettingsPage.tsx | none | access-verify | Low | M |
| 8 | **Finish.** Guard ratchet to zero, help text, CLAUDE.md | — | none | — | Low | S |

- **A member first opens a board after PR 1.** It is read-only: they see items, runs and the repository. They can act from PR 4 (sync, items) and PR 5a (runs).
- **PR 3 must merge before PR 4 and 5,** because those are where a member's click first spends credentials.
- **Each PR carries its own client changes,** so members never see a button the server would refuse.

---

## 10. Top risks, each with the cheapest early check

| Risk | Cheapest early check |
|---|---|
| A route is missed and leaks across workspaces | B1 in PR 1, generated from the router; guard ratchet from PR 1 |
| A member's click spends another person's personal token or key, or the other workspace's | Query A4 (people in two workspaces) and A5 now; resolver tests in PR 3, which merges before any write PR |
| Duplicate work items when a second person syncs | Query A1 now; unique key in PR 2, before PR 4 |
| People in two workspaces get the wrong workspace (today's `req.teamId` checks) | Query A4; membership-based access from PR 1 |
| Admin reports showing members' personal and other-workspace work (exists today) | B3 in PR 6; meanwhile query A2 says how many personal projects exist at all |
| `drizzle-kit push` dropping SQL-only indexes (`projects_team_idx`, `runs_run_by_idx`, the new ones) | Run push against a throwaway database and read its drop list before PR 2 merges |
| An admin approves a parked plan and the run never starts, because `/execute` is creator-only (inferred, not verified) | Read the client approve path before PR 5a; decide the rule (§6) |
| Deleting a workspace removes "immutable" Sequence Guard decisions: 0038's trigger blocks UPDATE only, and `sequence_overrides.team_id` cascades | Mitigated today by 0065 (a workspace with any audit row cannot be deleted); one query counts workspaces with overrides but no audit rows |
| A creator who is a plain member loses knowledge and UI style write access | Decision 6, stated in the release note |
| Adding project FKs with CASCADE deletes knowledge rows, but bucket objects stay (project delete has no storage cleanup today; grep found none) | Decide in PR 2; add storage cleanup to project delete or keep SET NULL |

---

## Recommendations (accept or reject one by one)

1. Add `services/access.ts` with `projectAccess` (membership of the project's workspace plus visibility), a pure `can()` table, and resource loaders that go through the project. Every route uses one loader and one `can`.
2. Keep `canAdminister` as the admin leaf inside it, now taking the role from membership of the resource's workspace instead of `req.teamId`.
3. Refuse with 404 when the caller cannot read the resource, and 403 with failureCopy words when they can read it but not do the action.
4. Work items are read and written by project. `tasks.user_id` becomes "created by" only.
5. Add the unique key on `tasks (project_id, external_id)` after A1 shows no duplicates, before any member can sync.
6. Credentials come from the project's workspace. A personal credential is used only for the person taking the action, and only if that workspace allows it. Tracker and Confluence credentials follow the same rule.
7. Run generation uses the run starter's override; every later action uses the presser's.
8. Always set `run_by_user_id`, including on remediation runs.
9. Audit rows take `teamId` from the project, not the active workspace.
10. Adopt §6's member, admin and starter split.
11. Reports, dashboard and stats are scoped to projects the caller can see; admins stop seeing members' personal projects and other workspaces' runs.
12. Fix the cross-workspace `confidence_threshold` read in `/reports/confidence-distribution`.
13. The server returns `capabilities` on project and run payloads; the client shows controls only from them.
14. Land the guard test as a ratchet in PR 1, reaching zero in PR 8.
15. Land the cross-workspace data-layer test in PR 1, with routes generated from the router and a planted regression.
16. Add the missing foreign keys, the visibility CHECK and the two indexes (0066), each `NOT VALID` first, then validated after the checks.
17. Declare every SQL-only index in Drizzle.
18. Ship PR 3 (credentials) before PR 4 and PR 5.
19. Leave legacy team-less projects personal. Do not backfill them into a workspace.
20. Correct CLAUDE.md where this investigation found it wrong:
    - the route count is 158, not 146;
    - `TEAM_CONFIG_KEYS` has more than 15 keys (the sweep counted 19; not re-read);
    - the "keyed on `(project_id, external_id)`" claim describes code behaviour, not a constraint;
    - three schema comments claim SQL FKs that do not exist.

---

## Proposed SQL (PROPOSED. NOT APPLIED. Nothing here has been run.)

```sql
-- =====================================================================
-- PROPOSED. Part A: read-only checks. Counts only. Run these first.
-- =====================================================================

-- A1. Work items that would collide on a (project_id, external_id) key.
SELECT count(*) AS duplicate_groups, coalesce(sum(n - 1), 0) AS extra_rows
FROM (
  SELECT project_id, external_id, count(*) AS n
  FROM tasks
  WHERE project_id IS NOT NULL AND external_id IS NOT NULL
  GROUP BY project_id, external_id
  HAVING count(*) > 1
) d;

-- A2. Projects by workspace state.
SELECT
  count(*)                                                        AS projects,
  count(*) FILTER (WHERE team_id IS NULL)                          AS no_workspace,
  count(*) FILTER (WHERE visibility = 'personal')                  AS personal,
  count(*) FILTER (WHERE visibility = 'personal' AND team_id IS NOT NULL) AS personal_with_workspace,
  count(*) FILTER (WHERE visibility = 'team' AND team_id IS NULL)  AS team_without_workspace
FROM projects;

-- A3. Projects whose creator is no longer in the project's workspace.
SELECT count(*) AS creator_not_member
FROM projects p
WHERE p.team_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = p.team_id AND m.user_id = p.user_id);

-- A4. People in more than one workspace.
SELECT count(*) AS people_in_several_workspaces
FROM (SELECT user_id FROM team_members GROUP BY user_id HAVING count(*) > 1) x;

-- A5. Rows whose user differs from the project creator (expected 0 today).
SELECT 'tasks' AS t, count(*) FROM tasks k JOIN projects p ON p.id = k.project_id WHERE k.user_id <> p.user_id
UNION ALL
SELECT 'runs', count(*) FROM runs r JOIN projects p ON p.id = r.project_id WHERE r.user_id <> p.user_id
UNION ALL
SELECT 'repositories', count(*) FROM repositories r JOIN projects p ON p.id = r.project_id WHERE r.user_id <> p.user_id
UNION ALL
SELECT 'runs started by someone else', count(*) FROM runs WHERE run_by_user_id IS NOT NULL AND run_by_user_id <> user_id;

-- A6. Orphans that would stop the new foreign keys from validating.
SELECT 'knowledge_sources.project_id' AS link, count(*) FROM knowledge_sources s
  WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = s.project_id)
UNION ALL SELECT 'knowledge_chunks.project_id', count(*) FROM knowledge_chunks c
  WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = c.project_id)
UNION ALL SELECT 'ui_style_profiles.project_id', count(*) FROM ui_style_profiles u
  WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = u.project_id)
UNION ALL SELECT 'domain_extractions.project_id', count(*) FROM domain_extractions d
  WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = d.project_id)
UNION ALL SELECT 'domain_rules.project_id', count(*) FROM domain_rules r
  WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = r.project_id)
UNION ALL SELECT 'review_scans.repository_id', count(*) FROM review_scans s
  WHERE NOT EXISTS (SELECT 1 FROM repositories r WHERE r.id = s.repository_id)
UNION ALL SELECT 'aegis_overrides.team_id', count(*) FROM aegis_overrides o
  WHERE o.team_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM teams t WHERE t.id = o.team_id)
UNION ALL SELECT 'baseline_scans.team_id', count(*) FROM baseline_scans b
  WHERE b.team_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM teams t WHERE t.id = b.team_id)
UNION ALL SELECT 'review_scans.team_id', count(*) FROM review_scans s
  WHERE s.team_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM teams t WHERE t.id = s.team_id)
UNION ALL SELECT 'domain_extractions.team_id', count(*) FROM domain_extractions d
  WHERE d.team_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM teams t WHERE t.id = d.team_id);

-- A7. Workspaces holding Sequence Guard decisions but no audit rows
--     (deletable today, which would cascade those decision records away).
SELECT count(DISTINCT o.team_id) AS teams_with_overrides_no_audit
FROM sequence_overrides o
WHERE o.team_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.team_id = o.team_id);

-- =====================================================================
-- PROPOSED. Part B: docs/db/0066_workspace_access.sql (idempotent).
-- Apply only after A1 = 0, A2.team_without_workspace = 0 and A6 all 0.
-- 0064 is taken by SD-1b and 0065 by the audit log change.
-- =====================================================================

-- B1. One row per tracker item per project. Requires A1 = 0.
CREATE UNIQUE INDEX IF NOT EXISTS tasks_project_external_uq
  ON tasks (project_id, external_id)
  WHERE project_id IS NOT NULL AND external_id IS NOT NULL;

-- B2. Project-scoped reads.
CREATE INDEX IF NOT EXISTS runs_project_created_idx ON runs (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS repositories_project_id_idx ON repositories (project_id);

-- B3. A workspace-visible project must have a workspace.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_team_visibility_ck') THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_team_visibility_ck
      CHECK (visibility <> 'team' OR team_id IS NOT NULL) NOT VALID;
  END IF;
END $$;
ALTER TABLE projects VALIDATE CONSTRAINT projects_team_visibility_ck;

-- B4. Missing foreign keys: added NOT VALID, then validated.
--     ON DELETE choices:
--       aegis_overrides.team_id RESTRICT: a decision record, as audit_log (0065).
--       scan and extraction team_id SET NULL: a denormalised hint; the
--         repository or project link governs the row's life.
--       project-owned rows CASCADE: deleting a project deletes what it owns.
--         Knowledge bucket objects are NOT removed by this (no storage
--         cleanup on project delete today).
DO $$
DECLARE
  fk record;
BEGIN
  FOR fk IN SELECT * FROM (VALUES
    ('aegis_overrides',    'aegis_overrides_team_fk',        'team_id',       'teams',        'RESTRICT'),
    ('baseline_scans',     'baseline_scans_team_fk',         'team_id',       'teams',        'SET NULL'),
    ('review_scans',       'review_scans_team_fk',           'team_id',       'teams',        'SET NULL'),
    ('domain_extractions', 'domain_extractions_team_fk',     'team_id',       'teams',        'SET NULL'),
    ('knowledge_sources',  'knowledge_sources_project_fk',   'project_id',    'projects',     'CASCADE'),
    ('knowledge_chunks',   'knowledge_chunks_project_fk',    'project_id',    'projects',     'CASCADE'),
    ('ui_style_profiles',  'ui_style_profiles_project_fk',   'project_id',    'projects',     'CASCADE'),
    ('domain_extractions', 'domain_extractions_project_fk',  'project_id',    'projects',     'CASCADE'),
    ('domain_rules',       'domain_rules_project_fk',        'project_id',    'projects',     'CASCADE'),
    ('review_scans',       'review_scans_repository_fk',     'repository_id', 'repositories', 'CASCADE')
  ) AS v(tbl, name, col, ref, on_delete)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = fk.name) THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES %I(id) ON DELETE %s NOT VALID',
        fk.tbl, fk.name, fk.col, fk.ref, fk.on_delete);
    END IF;
    EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I', fk.tbl, fk.name);
  END LOOP;
END $$;

-- No backfill. Access derives from projects.team_id and visibility, which
-- every project since 0017 already has. Legacy team-less projects stay
-- personal (Decision 2).
```

---

## Open decisions, each with my recommended answer

1. **Who may create, edit and delete projects?**
   - Recommend: **admins** for workspace projects. The creator also keeps edit and delete on a personal project.
   - Today any signed-in user creates projects. Restricting creation to admins is a visible change for current single-person workspaces, whose only person is already an admin.
2. **Legacy projects with no workspace** (count from A2).
   - Recommend: **leave them personal.** Offer "Share with workspace" later as an admin action, not a migration.
3. **Should anyone be able to create a personal project going forward?**
   - Recommend: **not in this work.** Every project is a workspace project, as today.
4. **Whose credentials does a member's action spend?**
   - Recommend: **the project's workspace's, with the presser's own personal override only where the workspace allows it.** Never another person's.
5. **Who may execute, cancel or regenerate someone else's run?**
   - Recommend: **the starter or an admin.**
6. **May a creator who is a plain member keep writing knowledge and UI style on a workspace project?**
   - Recommend: **no, admins only.** That is consistent with the split you gave. Say so in the release note.
7. **Approving a parked plan with second approver off.**
   - Recommend: **the starter or an admin.** Today it is the creator only.
8. **Do members see workspace-wide figures in manager reports?**
   - Recommend: **yes, for projects they can see.** They can open every run anyway. Admin tabs stay admin-only.
9. **Refusal codes.**
   - Recommend: **404 for anything the caller cannot read, 403 with a reason for a visible resource they cannot act on.** This is the UI style precedent.
10. **Foreign key delete rule for project-owned rows.**
    - Recommend: **CASCADE, together with storage cleanup in project delete,** so no knowledge files are left behind. If storage cleanup is not in scope, use SET NULL and leave the rows.

Stopping here. No code, branch or SQL was changed.
