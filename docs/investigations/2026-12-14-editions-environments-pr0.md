# Kandryn: editions, provisioning and dedicated environments, PR0 (read-only investigation)

Prepared 2026-12-14 against branch `claude/repo-setup-6osjsy` at `fa74d61`. No repository file was changed, no branch was created, nothing was migrated, and no cloud resource was created. The only database touched was a throwaway Postgres 16 in a temporary directory. It is now stopped and deleted.

Paths: `AS` = `artifacts/api-server/src`, `DC` = `artifacts/dev-copilot/src`.

"Verified" means I read the code or ran the check myself in this session. "Not verified" says why. A few facts came from three read-only code surveys I delegated. Every one of them that changes the plan was spot-checked by reading the file myself, and the claims I did not re-read are marked as surveyed.

---

## The five findings that most change the plan

1. **A new environment cannot be built from `docs/db`, and the current tool for building one destroys part of what the SQL adds.**
   - Applied in order to an empty Postgres, 47 of the 58 files fail. The first is `0001` (`relation "public.repositories" does not exist`). No SQL file creates `repositories`, `tasks`, `integration_configs` or `waitlist`, and `0003`–`0006` and `0061`–`0062` are missing (the last two are in production but not committed).
   - The working sequence is `drizzle-kit push` first, then every SQL file. That applies cleanly and adds 55 objects push does not create: 2 foreign keys, 1 CHECK, 9 indexes, the `pgcrypto` extension and functions, and the two triggers.
   - **Running push again afterwards silently drops the 2 foreign keys, the CHECK and all 9 indexes.** Push also never settles: it reissues the same 12 `SET DEFAULT` statements on every run, so its output cannot be used to detect drift.
   - A migration ledger and a committed baseline are therefore a prerequisite for a second environment, not a nicety.

2. **There is no role above workspace admin. The edition needs its own operator path and database guard, and the workspace a user "is in" is not reliable enough to hang an edition on yet.**
   - The only operator credential is the cron bearer (`CRON_SECRET`).
   - The active workspace is "earliest joined, LIMIT 1" (`AS/services/teamService.ts:26-37`). There is no switcher, and the Jira panel picks a workspace with no ORDER BY at all.
   - Accepting an invite does not check that the invite's email matches the person accepting it (`teamService.ts:136-150`).
   - A new invitee is sent to `/dashboard` after sign-up, which routes a user with no team to `/setup`. That creates their own workspace, which then outranks the invite. (This last point is inferred from the redirect chain, not reproduced.)
   - With an operator-provisioned edition, any of these puts a VistA user in a Standard workspace, or the reverse. They must be fixed before the first VistA workspace is provisioned.

3. **The edition belongs to the workspace, but most data rows belong to a user, so the edition has to be resolved from the resource, not the person asking.**
   - `repositories` has no `team_id` at all.
   - `projects.team_id` is nullable and has **no foreign key**.
   - Background work (dispatcher steps 5, 7, 8, 8b and 9) has no request and reaches a workspace only by joining through a user or project.
   - This is the tenancy trap 0040 and 0042 already hit. One resolver (`editionForProject`, `editionForOwner`) must be the only way to ask, and a guard test must hold every feature route to it.

4. **"Zero data retention" is a setting on the model provider's organisation, not something a request can ask for, and three current paths spend a key whose organisation Kandryn does not control or has not checked.**
   - The code learns of retention only from a 400 error (`AS/services/aegisService.ts:75-76`; `submitWithRetentionFallback`, `AS/services/baselineScanService.ts:95-110`).
   - The three paths:
     - "Use Kandryn Agents" spends Kandryn's own organisation (`AS/services/modelKey.ts:180-181`).
     - The second generation agent calls a second provider with no retention control at all.
     - Per-project model pins can name any model.
   - The single place to enforce a VistA rule already exists: `resolveModelKeys` derives the workspace from the owner (`modelKey.ts:157`). Model choice (`getModel`) has no workspace context and needs a small edition-aware wrapper.

5. **One environment is wired to `app.kandryn.com` in places a config value cannot reach. A government deployment would be dominated by sign-in, hosting shape and missing security evidence.**
   - The hard-coded places:
     - the Jira app manifest and panel;
     - the marketing form's API origin;
     - the default `APP_BASE_URL` in five server files;
     - the recipient lists for leads and alerts;
     - the Clerk proxy target.
   - Safety defaults that are wrong for a dedicated environment:
     - startup env validation never runs on the current host;
     - credentials are stored in plaintext when the encryption key is unset;
     - the indexing service accepts unauthenticated requests carrying a GitHub token when its secret is unset;
     - `/api/health` requires sign-in;
     - deleting a workspace **cascades into its audit log** (`audit_log.team_id ON DELETE CASCADE`).
   - For government, three areas dominate:
     - replacing Clerk, whose user ids sit in about 35 columns;
     - leaving the serverless function model (300 s budgets, Vercel cron, Message Batches);
     - authorization evidence that does not exist today (no dependency scanning, SBOM, backup procedure, log shipping or security headers).

---

## A. Tenancy as it is today

### Q1. How workspaces, members, roles and projects are modelled; is every tenant table scoped the same way?

**Answer.**

**Workspaces, members and roles:**
- `teams` holds `id, name, slug, owner_user_id NOT NULL, plan text default 'free', audit_retention_days, sequence_policy, agent_key_source, allow_personal_credentials, created_at` (`lib/db/src/schema/teams.ts:13-62`; columns read from the built database).
- `team_members` is unique on `(team_id, user_id)` with role `admin|member`.
- `team_invites` and `team_integrations` both cascade from `teams`.

**Access checks:**
- `attachTeam` (`AS/middlewares/team.ts:20`, mounted at `AS/routes/index.ts:45`) loads the workspace and sets only `req.teamId` and `req.teamRole`.
- `requireAdmin` reads `req.teamRole` (12 call sites).
- `canAdminister(actor, resource)` (`AS/services/resourceAdmin.ts:36-40`): an admin of the resource's own workspace, or the owner when the resource has no workspace (12 call sites).
- Read rules are not shared:
  - `readableProject` is copied three times (`routes/knowledge.ts:89`, `routes/uiStyle.ts:40`, `routes/domain.ts:35`).
  - The run read rule is inline (`routes/runs.ts:403-411`, `:557-566`).
  - The runs list is owner-only.

**Scoping is not uniform.** There are five patterns:
- **User-scoped with a nullable team pointer:** projects (`team_id`, `visibility`), tasks, runs, run_events, knowledge_*, ui_style_profiles, domain_*, sequence_*, integration_configs, dependency_*. 20 tables carry `user_id`.
- **Team-only, no user:** aegis_overrides, baseline_scans and review_scans carry a nullable `team_id` and no `user_id`.
- **Reached only through a parent:** suggestions, suggestion_files, change_plans(_files), findings, domain_rule_evidence.
- **Platform tables with no tenant at all:** model_*, security_*, waitlist, jira_site_map.
- **Installation-scoped:** jira_installations, jira_link_codes.

**Inconsistencies:**
- `GET /projects` lists projects the whole workspace can see, but `GET /projects/:id` and its work items are owner-only.
- Reports scope by the member user ids, not by `team_id` (surveyed; not re-read).
- `projects.team_id` has no foreign key (catalog read on the built database).
- `repositories` has no `team_id`.

**Read:** `lib/db/src/schema/teams.ts`, `AS/services/teamService.ts`, `AS/middlewares/team.ts`, `AS/services/resourceAdmin.ts`, and the foreign-key catalog of the throwaway database.

**Status:** Verified for the schema, the middleware and the foreign keys. The per-route read rules were surveyed, with `canAdminister`, `attachTeam` and `requireAdmin` re-read.

### Q2. How a workspace comes to exist today; the Request-access path and its redirect problem

**Answer.**

**How a workspace comes to exist:**
- **Self-service only.** Sign-up creates no workspace, and there is no Clerk webhook.
- The app's `useEnsureTeam` (`DC/App.tsx:282-297`) sends a user with no workspace to `/setup`. `TeamSetupPage` calls `POST /api/teams/bootstrap` (`AS/routes/teams.ts:171-190`), which returns 409 if one exists, runs `ensureUserHasTeam` and writes the audit action `team.created`.
- `ensureUserHasTeam` is also called from `POST /projects` (`routes/projects.ts:280`) and from backfill.
- `POST /api/teams` (`teams.ts:145-168`) exists, but the app never calls it.
- No script creates workspaces. Invitations add people to an existing workspace and never create one.

**Request access:**
- On the sign-in page, "Request access →" (`DC/App.tsx:189-206`) links to `marketingUrl("/contact/")`, i.e. `https://kandryn.com/contact/` (`DC/lib/marketing.ts:15-20`).
- The redirect problem is fixed. The old root-relative `/contact/` was caught by the app's signed-in catch-all, and sign-in bounced the visitor back to `/sign-in`. The same bug shipped twice (the sign-in link and the Audit tab "Upgrade" link). A guard test now holds it (`DC/lib/marketingLinks.guard.test.ts`).
- The marketing form (`website/.../ContactView.tsx:127-146`) posts to a hard-coded `https://app.kandryn.com/api/contact` (`website/lib/site.ts:22`).
- The handler emails a fixed internal list with reply-to set to the prospect, and **stores nothing**.
- If `RESEND_API_KEY` is unset, `sendViaResend` returns false (`AS/services/emailService.ts:34-38`) but the route still answers 201, so the lead is lost silently.

**Remaining drift:**
- `dev-copilot/package.json:9` `vercel-build` still defaults `BASE_PATH=/app/`.
- `docs/DEPLOYMENT.md` and `docs/ARCHITECTURE.md` still describe `/app/`.

**Status:** Verified (the contact route and the email no-op were read). The redirect history comes from the guard test's own comments.

### Q3. Any operator or platform-admin concept above workspace admin? How internal routes are guarded

**Answer.** **No operator concept exists.**
- `teams.plan` is the only value meant for Kandryn to set, and no route writes it. The only writes to `teams` are `workspaceSettings.ts:69`, `routes/sequence.ts:131` and `routes/teams.ts:123`.
- Internal routes sit before `requireAuth` and use a constant-time bearer check against `CRON_SECRET`, which refuses when the secret is unset (`AS/routes/internal.ts:60-70`). They are:
  - `GET|POST /internal/dispatch-runs`
  - `/internal/audit-cleanup`
  - `GET /internal/model-settings`
  - `GET /internal/security-data`
  - `GET|POST /internal/encrypt-configs`
- `POST /internal/graphify-callback` uses the `x-service-secret` header instead.
- The audit log has no operator actor: `user_id` is NOT NULL, and the only synthetic actor in use is `jira-installation:<id>`.

**Status:** Verified (`internal.ts` guard read; the `teams` writers grepped).

### Q4. Do plans or entitlements exist? Where would a per-workspace switch be read?

**Answer.**

**Plans:**
- `TeamPlan = free|pro|max|enterprise` (`lib/db/src/schema/teams.ts:3`).
- `PLAN_LIMITS` caps seats when inviting (`shared/types/team.ts:36-41`).
- Audit retention defaults vary by plan.
- The plan is shown in five places in the UI (ContextPanel, CommandRail, AuditTab, TeamTab), but nothing in the app ever changes it.

**Entitlement hooks.** All of these return true and take a **user id**, not a workspace:
- `canUseKandrynAgents` (`modelKey.ts:99`)
- `canUseJiraApp` (`jiraExt/entitlement.ts:9`)
- `canUsePreview`, `canDrawScreenMockup`, `canPrepareBehaviorTable` (`preview/entitlement.ts:8-26`)
- `canRunBaselineScan` (`baselineScanService.ts:141`)
- `canRunReview` (`reviewScanService.ts:69`)

**Other switches:**
- The one real limit is the daily cap on Kandryn-funded runs (`modelKey.ts:228-237`, enforced at `routes/runs.ts:222-230`).
- Global switches are env-only: `ENABLE_DEMO_AGENTS`, `RUN_EVENTS_ENABLED`, `JIRA_EXT_ENABLED`.

**Where a per-workspace switch would be read:**
- On the server, in a getter shaped like `getWorkspaceSettings(teamId|null)` (`AS/services/workspaceSettings.ts:22-56`), which already returns safe defaults for no workspace.
- On the client, from `GET /api/teams/me`, which returns the **whole** `teams` row (`AS/routes/teams.ts:79-92`). A new `edition` column reaches TeamContext with no route change; only the client types (`DC/services/api.ts:1871-1880`, `DC/context/TeamContext.tsx:4-12`) need the field.

**Status:** Verified (`/teams/me` re-read; the hooks were surveyed, and the `modelKey` hook re-read).

### Q5. Can a user belong to more than one workspace; how is the active one picked?

**Answer.**

**What the database and routes allow:**
- The database allows it: the only constraint is `unique(team_id, user_id)`.
- Create and bootstrap refuse a second workspace you own, but accepting invitations to others is allowed.

**How the active workspace is picked:**
- **Server:** the earliest `joined_at` wins (`teamService.ts:26-37`), with no way to choose.
- **Jira panel:** the linked user's workspace is read with no ORDER BY (`jiraExt/issueView.ts:220-225`), so it can differ from the app's choice.
- **App:** there is no switcher (`DC/context/TeamContext.tsx:24-55`), though `AcceptInvitePage.tsx:42` tells the user they can switch.

**Status:** Verified for the server ordering. The client and Jira points were surveyed.

---

## B. The edition

### Q6. Where to store the edition, how to make it unchangeable by a workspace admin, and its audit record

**Answer.**

**Storage:**
- Store it **on `teams`** as `edition text NOT NULL DEFAULT 'standard' CHECK (edition IN ('standard','vista'))`. `/api/teams/me` then carries it for free.
- Put the provisioning facts in a separate table, `workspace_provisioning`: who provisioned it, the environment, the first admin's email, and the checklist with a CHECK that a VistA row has the agreement, the attestation and the platform recorded.

**Making it unchangeable by a workspace admin** takes three layers:
1. **No route writes it.** `PATCH/PUT /teams/:teamId/settings` must keep using an explicit allowlist. The edition column is not in it today, because the route builds its patch from named fields. A test should pin that.
2. **A database trigger refuses any insert of a non-standard edition and any change of edition**, unless the transaction has run `select set_config('kandryn.operator','on', true)`. The setting is transaction-local, so it is safe through the transaction pooler.
   - Tested on a throwaway copy:
     - a plain update was refused;
     - an update in an operator transaction succeeded;
     - a rename was unaffected;
     - inserting `vista` without the setting was refused.
   - **Honest limit:** the app's own database role could set the same flag. The trigger stops accidents and every existing code path, not a compromised server. Real separation needs a second database role, which the current Supabase setup does not have.
3. **Declare the column and CHECK in the Drizzle schema.** Push drops CHECKs it cannot see, as it did `teams_sequence_policy_check` in Q16.

**Audit record:**
- New `AUDIT_ACTIONS` entries: `workspace.provisioned` and `workspace.edition_set`.
- Metadata: `{edition, previous, environment, checklist}`.
- `user_id` holds `operator:<name>`, following the existing `jira-installation:<id>` precedent, because the column is NOT NULL.
- `team_id` holds the workspace, so the row joins that workspace's hash chain.
- Write it inside the same transaction as the edition change, not fire-and-forget. This is the one audit write that must not be lost.

**Status:** Verified (the trigger was tested on a copy of the built database). The settings route's allowlist was surveyed, not re-read.

### Q7. Every server entry point that must check the edition; one shared check

**Answer.** No M feature exists yet, so today the list is "features that do not apply to VistA". The first M pack adds the opposite list.

**Features to gate for VistA, by entry point:**

| Feature | Entry points |
|---|---|
| Screen mockup | `POST /runs/:runId/suggestions/:suggestionId/screen-mockup` (`routes/runs.ts:1041`) |
| UI style | `GET\|POST\|PATCH /projects/:id/ui-style[/extract]` (`uiStyle.ts:93,112,161`), plus the implicit paths: `ensureProfileRow` on project create (`projects.ts:343`), `resetProfile` on repository rebind (`repositories.ts:460`), `resolveStyleGuide`/`loadProfileForRun` and `markStaleIfStyling` in `runService.ts`, dispatcher step 5 |
| Dependency inventory | `POST /repositories/:repoId/dependencies/read`, `GET .../dependencies` (`dependencies.ts:15,34`), dispatcher step 8b |
| Stack dropdowns | Client only; the server ignores the value (`repositories.ts:301`) but the generated `CreateRepositoryBody` requires it (`lib/api-zod/src/generated/api.ts:85-110`) |
| Second generation agent | Inside `executeRun` and the legacy `POST /tasks/:taskId/suggestions` (`taskActions.ts:169`); enforced in `resolveModelKeys` (Q11) |
| Kandryn-funded agents | `PUT /api/config/agents`, workspace settings PUT, `resolveModelKeys` |
| Batch scans (baseline, code review) | `routes/baseline.ts:64,106`, `routes/review.ts:62,99`, collectors at dispatcher steps 4 and 4b, until retention eligibility of the batch API is known (Q11) |
| Graph indexing via the external service | `POST /repositories/:repoId/graph[/rebuild]`, `triggerRepoIndex`/`queueRepoIndex` call sites, dispatcher step 7. It sends a GitHub token and clones the code into a third-party host; decide per Q-decision 4 |
| Runbook push to Confluence or Notion | `POST /runs/:id/runbook` with those targets (egress of change detail) |
| Jira app | `/ext/jira/*`, `/integrations/jira/*`, until decided |
| Knowledge uploads | `POST /projects/:id/knowledge/uploads` and `.../complete`: likely kept, but they are the most probable route for patient data to enter, so tie them to the attestation |

**The shared check, in the existing style:**
- `services/editionPolicy.ts`, pure, like `gitCredsCore`:
  - `type Edition = 'standard'|'vista'`
  - `type Feature = 'screen_mockup'|'ui_style'|'dependency_inventory'|...`
  - `EDITION_FEATURES: Record<Edition, ReadonlySet<Feature>>`
  - `editionAllows(edition, feature): boolean`
  - `editionRefusal(edition, feature): {status: 404, code} | null`. Answer 404, not 403, like Knowledge: a feature that does not exist in your edition should not announce itself.
- A db half, like `workspaceSettings`:
  - `getEdition(teamId|null)`
  - `editionForProject(projectId)`, via `projects.team_id`, else the owner's workspace
  - `editionForOwner(userId)`
  - Each applies the environment override from Q8.
- `attachTeam` also sets `req.edition` (the full row is already loaded there).
- Routes use `requireFeature('ui_style')`, which resolves from the **resource's** project when the route has one, never from the actor alone.
- The entitlement stubs (`canDrawScreenMockup` etc.) are the natural places for background and service-level calls.
- **Guard test** in the `gitWrite.guard.test.ts` style. Every route registration in `AS/routes/*.ts` must appear in one table, `ROUTE_FEATURES`, marked either `common` or a feature name. Files that register a feature's routes must mention `requireFeature("<that feature>")`. A new route that nobody classified fails the build, which is the cheapest defence against the "one route missed" risk.

**Status:** The route list was surveyed, with line numbers taken from the survey. The `repositories.ts:301` claim was re-read and verified. The policy design is a proposal.

### Q8. A deployment-wide default that makes a whole environment VistA; how the two levels combine

**Answer.**

**The value:**
- A server env var, `KANDRYN_EDITION_FORCE=vista`, plus a matching build-time `VITE_KANDRYN_EDITION=vista` for the screens shown before sign-in.

**How the two levels combine:**
- **Forced value set:** the effective edition is the forced value for every workspace.
- **Unset:** the effective edition is `teams.edition`.

**What a forced environment does:**
- refuses `POST /teams/bootstrap` and `POST /teams` (operator-provisioned only);
- refuses use with no workspace;
- `/api/health` (once public) reports the forced edition, so a misconfigured deploy is visible;
- the provisioning script refuses to create a Standard workspace in it.

**Why the forced value wins:** A dedicated healthcare environment must never serve Standard features because one row said so. The reverse case cannot happen, because a Standard deployment has no forced value.

**Status:** Proposal. There is no existing env precedent beyond the global flags in Q4 (verified).

### Q9. App changes by edition, their size, and keeping it to one switch

**Answer.** There is no strings module and no feature-flag system. All wording is inline. One `useEdition()` hook reads `team.edition` from TeamContext (with the build-time forced value as an override). One pure `DC/lib/edition.ts` holds `featureVisible(edition, feature)` and the per-edition label table, so it can be tested; a `.tsx` cannot be. Components ask `featureVisible`, never `edition === 'vista'`. A guard test bans that comparison outside `lib/edition.ts`.

Surfaces and size, from the app survey:

| Surface | Change | Size |
|---|---|---|
| `CommandRail.tsx:39-46` nav array, `TopBar.tsx:9-55` titles, `ContextPanel.tsx:59-64, 328-418` | Filter items, relabel | S–M |
| Repository add form `DC/pages/repositories.tsx:33-40, 185-191, 312-445` | Hide the six stack selects; send a fixed placeholder profile or relax the generated schema; setup options from `lib/repoSetup.ts` | S–M |
| Repository detail `repository-detail.tsx` | Stack panel `:218-227`, graph section `:308`, scan panels `:310-311` | M |
| Project settings `ProjectSettingsPage.tsx:33-35, 162-191, 284-318` | Drop the UI style tab; hide model pinning (it can select any model) | M |
| New-project wizard `new-project.tsx:34-37, 214-231` | Setup options; stop the UI style row being created server-side | S–M |
| Run page `run-detail.tsx` (2,016 lines) | Stack and Context cells `:605-612`, change preview `:880-898` with the mockup and behavior blocks inside `ChangePreviewCard.tsx:190-215`, runbook targets `:1020-1160` | **L** (many blocks, one file) |
| Settings `SettingsPage.tsx:39-160`, `TeamTab.tsx:30-93`, `lib/agentSource.ts` | Hide the second agent's key and "Use Kandryn Agents" | M |
| Help `DC/help/content.ts` (15 sections) | A second content array run through the same `content.test.ts` rules (labels must exist, no vendor names, no em dash, routes must exist) | M |
| Reports `managerPanels.tsx:190`, `adminPanels.tsx:74-85, 245` | Hide panels that do not apply | S–M |
| Product name and logo (55 strings in about 32 files, 19 in help) | Only the shell and sign-in need edition labels in PR 2; the rest is a later wording pass | S now, L for full |

- A full wording pass (Repository, Run, Board, Work item) is a few hundred labels across about 40 files: **L**.
- A navigation-and-hide pass is **M** overall.
- **Do not rename** `PR_TITLE_PREFIX` or `SECURITY_CHECK_CONTEXT` (`shared/types/branding.ts:17,20`), because customers' branch protection matches them.
- The app survey found CLAUDE.md stale in places this plan relies on:
  - the rail also carries Board and Runs;
  - TabBar is not mounted at all;
  - `GET /api/config/agents` returns a different shape;
  - there is no client panel for the dependency inventory.

**Status:** Surveyed with line numbers. Verified only for `/teams/me` and the stack-profile handling.

### Q10. Serving VistA at its own address with its own sign-in title and label

**Answer.** The constraints:
- The app has exactly two build-time values, the Clerk publishable key and an optional proxy URL (`DC/App.tsx:60-63`).
- `index.html` has a static `<title>`.
- Nothing reads the hostname; deriving the Clerk key from it was removed on purpose.
- The sign-in screen renders before any workspace is known, so it can only differ by build or by hostname.

**Same deployment:**
- Add a second Vercel project on the same repository and branch, building the app with `VITE_KANDRYN_EDITION=vista` (title, logo text, sign-in heading) and serving `vista.kandryn.com`.
- `/api/*` can stay on `app.kandryn.com`, or the second project can carry the same API build against the same database.
- One Clerk production instance can serve both, because both are subdomains of `kandryn.com`. **Not verified:** this is from Clerk's documented root-domain model and was not tested; satellite domains are only needed for a different root domain.
- The product name inside Clerk's own card comes from the Clerk dashboard. The page already renders its own heading and logo around the card (`App.tsx:158-168`), so hiding the card header is the portable fix.
- Emails, commit-status links and invites still use `APP_BASE_URL`. For a VistA workspace in a shared deployment, those links need a per-edition base URL (`APP_BASE_URL_VISTA`), read through one helper.

**Dedicated deployment:**
- Everything is per environment: its own Vercel project(s), build values, `APP_BASE_URL`, Clerk instance and domain.
- `KANDRYN_EDITION_FORCE=vista` is set (Q8).

**Status:** Partly verified (build values, no hostname reads). The Clerk multi-subdomain behaviour is not verified.

### Q11. Model policy: forcing zero-data-retention for VistA

**Answer.**

**How model selection works today:**
- `getModel(purpose)` resolves in this order: `MODEL_<PURPOSE>` env, then the `model_settings` row, then `MODEL_DEFAULTS`, cached for 60 s (`AS/services/modelSettings.ts:81-85`). The choice is global per purpose and never per workspace.
- Per-project pins can override the two generation purposes (`aiService.ts:770-779`, `resolvePinnedModel` at `modelSettings.ts:102-118`).

**How retention is handled today:**
- It exists only for the security scanner:
  - runtime Aegis retries on `aegis_zdr` when **every** file failed with the retention error (`aegisService.ts:507-540`);
  - the batch scans try `aegis` and fall back on the retention error (`baselineScanService.ts:95-110`, used by the baseline scan and the code review).
- No other purpose has a retention variant.
- The second provider's calls carry no retention-related parameter (`aiService.ts:1046-1054, 1068-1076`).

**Where a VistA rule would hook:**
1. **Credentials, in `resolveModelKeys` (`modelKey.ts:155-193`).** It already derives the workspace from the run owner. For VistA:
   - refuse the `kandryn` source unless a separate platform key from a retention-configured organisation is set (`KANDRYN_ANTHROPIC_ZDR_API_KEY`);
   - return no second-provider key unless the provisioning checklist records that provider's retention agreement too.
   
   This is the one choke point every model call already passes through, and the existing guard test keeps it that way.
2. **Model choice.** Add `getModelFor(purpose, edition)` beside `getModel`:
   - for VistA it maps `aegis` to `aegis_zdr` directly instead of probing with a failure;
   - it ignores per-project pins.
   
   A test pins the VistA mapping for all 14 purposes, so a new purpose cannot be added without a VistA answer.
3. **Feature refusal** for the batch-based scans until the retention eligibility of the batch API is confirmed (Q7).

**What cannot be enforced in code:** whether a customer's own key belongs to a retention-configured organisation. The only signal is the 400 on a covered model, which shows retention is on but not that it is off. So for workspace-owned keys, the rule is the provisioning attestation plus the forced model mapping.

**Status:** Verified (`resolveModelKeys`, `isRetentionError` and `submitWithRetentionFallback` were re-read). The batch API's retention eligibility and the second provider's retention mechanism are **not verified**.

---

## C. Provisioning

### Q12. Operator flow to create a VistA workspace; smallest safe option

**Answer. Recommendation: a script, not a route or a screen.** Put it in `artifacts/api-server/scripts/provision-workspace.ts`, run by the operator with `DATABASE_URL` for the target environment.

In **one transaction**, with `set_config('kandryn.operator','on',true)`, it:
1. inserts `teams` with the edition;
2. inserts `workspace_provisioning` with the checklist (agreement reference and date, the client's no-patient-data attestation with the attester's name, platform, coding standard);
3. inserts a `team_invites` row for the first admin with role `admin`;
4. writes the `workspace.provisioned` audit row with `operator:<name>`.

It then prints the invite link and sends the email. It shows a summary and asks for typed confirmation before committing.

**Why a script:**
- It adds no new HTTP surface and no new long-lived operator credential.
- Reusing `CRON_SECRET` for an operator route would let anything holding the cron secret create workspaces.
- A screen needs an operator identity system that does not exist.

**Two gaps to fix first:**
- **`teams.owner_user_id` is NOT NULL and names a Clerk user, but the first admin has not signed up yet.** Ownership matters: the owner cannot be removed or demoted (`teams.ts:301, 327`). The script can record `operator:<name>` as owner, and accepting the first admin invite transfers ownership in the same transaction. That is a small change to `acceptInvite`.
- **Invite acceptance must check the invite email against the signed-in user**, and the new-invitee redirect must not reach `/setup` (finding 2). Otherwise the token in an operator's email is the only credential, and a forward is a takeover.

**Status:** Verified (owner constraints and `acceptInvite` read). The flow is a proposal.

### Q13. Marketing request form: what to reuse, where submissions go, what never to collect

**Answer.**

**What to reuse:**
- Reuse `ContactView` and `POST /api/contact`. Add a third `type`, `vista-early-access`. The type is a closed enum in the route (CLAUDE.md §11), so this needs an API deploy before the site change.

**Where submissions go:**
- Today they are only emailed to a hard-coded list and dropped silently without Resend (Q2).
- Store each submission in `access_requests` (proposed SQL) as well as emailing it, so a lead survives a mail outage and the operator has a queue to provision from.

**What the form must never collect, with a sentence on the form saying so:**
- patient or member information of any kind;
- screenshots or extracts of systems;
- repository URLs, code or credentials;
- security details of the client's environment.

Collect only: name, work email, organisation, role, and a free-text field labelled for the business need.

**Rules for the page:**
- The early access page states availability and how to ask, nothing about capability or quality.
- A row goes into `docs/marketing-claims.md` first, saying what may be said.
- `npm run check:copy` is not wired into the build, so a claim could reach the site unchecked. Wire it in (recommendation 12).

**Status:** Verified (route and site constant read).

### Q14. Offboarding: what must be deleted or exported, per environment type

**Answer.**

**Shared environment** (a workspace leaves):
- **Export first:** projects, work items, runs with suggestions and files, audit log for the workspace, uploaded documents.
- **Delete:**
  - `integration_configs` for the workspace and its members;
  - knowledge objects in the storage bucket (not removed by any database cascade);
  - repositories (their scans, snapshots and dependency rows cascade);
  - projects (tasks, runs, run_events and work_item_links cascade);
  - ui_style_profiles, knowledge_*, domain_*, sequence_* (these have no cascade from projects in the catalog I read, so they need explicit deletes);
  - Jira account links;
  - Clerk users who belong to no other workspace;
  - invites.
- **Two foreign-key facts to handle:**
  - `audit_log.team_id` is **ON DELETE CASCADE**, so deleting the workspace row deletes its audit trail and its hash chain. Decide retention first (founder decision 6). Today the safe order is export the audit log, then delete.
  - `projects.team_id` has no foreign key, so deleting a workspace leaves projects pointing at nothing.

**Dedicated environment:**
- Export a database dump and the bucket.
- Then delete:
  - the Supabase project;
  - the Vercel project(s) and domains;
  - the Clerk instance;
  - the Resend domain;
  - the Forge app or its installation;
  - the indexing service instance;
  - the platform model keys (revoke).
- Record the deletion in the provisioning record of the operator's own ledger, since the environment's own audit log goes with it.

**Status:** Partly verified (the cascade rules were read from the catalog of the built database). A complete per-table inventory was not built. The tables with plain `project_id` columns and no foreign key are inferred from the absence of an FK, not from the code that deletes projects.

---

## D. Standing up a dedicated commercial environment

### Q15. Inventory of one environment

Marked **A** automatable by script or API, **M** manual in our repository or CLI, **C** third-party console.

| Part | Contents | Mark |
|---|---|---|
| Hosting | One Vercel project for app plus API from the repo root (`vercel.json`: API function, 300 s, SPA, two crons) | C (A with the Vercel API) |
| Hosting, marketing | Not needed per environment; one marketing site | n/a |
| Indexing service | `graphify-service/` on Render or Railway, env `GRAPHIFY_SERVICE_SECRET`, `PORT` | C |
| Database | Supabase project: Postgres via the transaction pooler (6543), the private bucket `project-knowledge` (must exist before upload) | C, then A for schema (Q16-17) |
| Sign-in | Clerk production instance, domain, DNS records for its Frontend API, sign-up restricted to invitations for VistA, social logins off | C |
| Email | Resend domain with SPF and DKIM DNS records, sending address | C |
| Scheduled jobs | Two Vercel crons (`*/5` dispatcher, `0 3 * * *` audit cleanup), both need `CRON_SECRET` | A (in `vercel.json`) |
| Domains | App domain, Clerk Frontend API subdomain, email domain | C |
| Jira | A separate Forge app per environment: `manifest.yml` `app.id` and remote `baseUrl` are hard-coded to production (`integrations/jira-forge/manifest.yml:46-48, 69`), and so is the panel (`src/panel.ts:231-233`) | M (code change, then `forge register/deploy/install`) |
| GitHub | Personal access tokens per user or workspace, no GitHub App, no webhooks | none |
| Azure DevOps | Personal access tokens only | none |
| Platform model keys | `KANDRYN_ANTHROPIC_API_KEY`, `KANDRYN_OPENAI_API_KEY` (optional), plus a retention-configured key for VistA (proposed) | C |
| Security data | Seed workflow `security-data-seed.yml` with `SECURITY_DATA_DATABASE_URL` for npm advisories, then dispatcher step 11 fills the rest over two or three ticks | M |

**Environment variables (names and purpose only):**

*Required:*
- `DATABASE_URL`: database
- `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY`, `VITE_CLERK_PUBLISHABLE_KEY`: sign-in
- `CRON_SECRET`: dispatcher and internal routes
- `CONFIG_ENCRYPTION_KEY`: must be set; without it credentials are stored in plaintext (`configCrypto`)
- `APP_BASE_URL`: links in email, status checks, invites and callbacks; defaults to production
- `CORS_ALLOWED_ORIGINS`

*Email:*
- `RESEND_API_KEY`
- `WAITLIST_FROM_EMAIL`
- `PLATFORM_ALERT_EMAIL`

*Storage:*
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `KNOWLEDGE_BUCKET`

*Indexing:*
- `GRAPHIFY_SERVICE_URL`
- `GRAPHIFY_SERVICE_SECRET` (the service is open when unset, `graphify-service/main.py:15-21`)

*Jira:*
- `FORGE_APP_ID`
- `JIRA_EXT_ENABLED`
- `ALLOW_FORGE_DEV_ENV`

*Platform models:*
- `KANDRYN_ANTHROPIC_API_KEY`, `KANDRYN_OPENAI_API_KEY`
- `KANDRYN_AGENTS_DAILY_RUN_CAP`
- `MODEL_<PURPOSE>` overrides (14 names)

*Switches:*
- `RUN_EVENTS_ENABLED`
- `ENABLE_DEMO_AGENTS`
- `LOG_LEVEL`
- `NODE_ENV`
- `GIT_PROVIDER`

*Build:*
- `BASE_PATH`, `PORT`, `ENABLE_EXPERIMENTAL_COREPACK`
- `VITE_CLERK_PROXY_URL` (optional)

*Diagnostic, never in production:* `AEGIS_FORCE_FAIL_PATH`

*Must be absent:* `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` (the SDKs read them silently, CLAUDE.md §12)

*Declared and unread:* `SESSION_SECRET`

**Hard-coded production values a second environment must change in code:**
- the Forge manifest and panel;
- `website/lib/site.ts:22` (only if that environment has its own marketing site, which it does not need);
- `CONTACT_TO` and `NOTIFY_TO` recipient lists in `emailService.ts`;
- the Clerk proxy target `frontend-api.clerk.dev` (`AS/middlewares/clerkProxyMiddleware.ts:26`);
- the app's `MARKETING_ORIGIN` (`DC/lib/marketing.ts:15`).

**Status:** Verified for the env reads (hosting survey, plus re-reads of the proxy target, `serverless.ts`, the indexing auth and the config crypto fallback). Console steps were not exercised.

### Q16. The database from zero, tested

**Method:** Postgres 16 in a temporary directory, four databases:
1. `docs/db` alone, in filename order;
2. `drizzle-kit push --force` alone;
3. push, then every `docs/db` file in order;
4. database 3 pushed again.

Each was compared with a catalog query (tables, columns, defaults, constraints, indexes, functions, triggers, extensions) and `pg_dump --schema-only`.

**Results:**
- **`docs/db` alone fails.** 47 of 58 files error. The first is `0001`, on `relation "public.repositories" does not exist`.
  - No file creates `repositories`, `tasks`, `integration_configs` or `waitlist`. Several files alter tables only push creates.
  - Files `0003`–`0006` do not exist.
  - `0061` and `0062` are applied in production with no file in the repository (CLAUDE.md §6). **A new environment cannot reproduce them, and I cannot say what they contain.**
- **Push alone** creates 47 tables. Columns match the SQL-built result exactly.
- **Push, then all SQL:** every file applies with zero errors, so the files are idempotent over a pushed schema. The SQL adds 55 objects push lacks and removes none:

| Kind | Objects |
|---|---|
| Foreign keys | `repositories_project_id_fkey`, `runs_repository_id_fkey` (both ON DELETE SET NULL) |
| CHECK | `teams_sequence_policy_check` |
| Extension | `pgcrypto` and its functions |
| Functions | `audit_log_chain`, `audit_log_row_digest`, `audit_log_verify`, `sequence_overrides_block_update` |
| Triggers | `audit_log_chain_trg`, `sequence_overrides_immutable` |
| Indexes (9) | `aegis_overrides_same_actor_idx`, `baseline_scans_active_idx`, `projects_team_idx`, `repositories_graph_built_at_idx`, `runs_parent_run_id_idx`, `runs_review_status_idx`, `runs_run_by_idx`, `runs_security_gate_idx`, `suggestions_test_cases_idx` (GIN) |

- **Push again after the SQL drops** the two foreign keys, the CHECK and all nine indexes. The triggers and functions survive.
  - CLAUDE.md warns that push drops indexes it cannot see. This confirms it, and shows the same happens to foreign keys and CHECKs.
  - The two foreign keys and the CHECK appear in no Drizzle file, so every `db:migrate` against production would remove them.
  - **Whether production currently has them cannot be known from here** (no access).
- **Push never converges.** Even on a database it built itself, it reissues 12 statements on every run:
  - `SET DEFAULT null` on eight nullable text columns (`repositories.setup_choice`, `runs.agent_key_source`, `github_source`, `review_status`, `security_scan_status`, `security_gate`, `runbook_status`, `projects.setup_choice`);
  - `SET DEFAULT '{}'::text[]` on four security-data array columns.
  
  "Push shows nothing to do" can therefore never be the drift signal.
- **Triggers:**
  - On the push-plus-SQL database, audit rows chained correctly: the second row's `prev_hash` matched the first row's `row_hash`, and `audit_log_verify` returned true over two rows.
  - On the push-only database, the same insert left `row_hash` NULL. That is the silent gap CLAUDE.md describes.
  - Note: a row with no team starts its own chain, and `verifyAllChains` only loops over workspaces, so that chain is never verified (surveyed).

**Status:** Verified.

### Q17. Keeping several environments current

**Answer.** Proposed design, in order:

1. **Make the files complete.**
   - Commit `0061` and `0062` exactly as applied (production read access is needed to get them).
   - Write `0000_baseline.sql`: a schema-only dump of a database built by push-plus-SQL today, reviewed once.
   - Declare the two foreign keys, the CHECK and the nine indexes in Drizzle, so push stops dropping them.
   - Then stop using push on any shared environment.
2. **Ledger table `schema_migrations`** (proposed SQL): `filename`, `sha256`, `applied_at`, `applied_by`, `reviewed_by`, `environment`.
3. **Script `scripts/migrate/` with two commands:**
   - `status` lists every `docs/db` file, applied or pending. It flags an applied file whose checksum changed, and a ledger row with no file (the 0061/0062 case).
   - `apply <file>` prints the SQL, requires the reviewer's name and typed confirmation, then runs the file and its ledger row in one transaction.
   - Nothing applies more than the one named file. A file that cannot run in a transaction (for example `CREATE INDEX CONCURRENTLY`) is marked in a header and applied alone.
   - **Review stays a human step.** The script only makes it recorded.
4. **Drift detection:**
   - A committed `docs/db/expected-schema.txt` is the output of a stable catalog query: tables, columns, types, defaults, NOT NULL, constraints with definitions, indexes with definitions, triggers and functions with a hash of their bodies, and extensions. This is the query used for Q16.
   - `status --drift` runs the same query against an environment and diffs it.
   - A CI job rebuilds the expected file from a throwaway database on every migration PR and fails if it was not updated.

**Status:** Proposal. The catalog-diff method was exercised in Q16.

### Q18. Runbook for a new environment; time per step; monthly idle cost

| # | Step | Time | Scriptable |
|---|---|---|---|
| 1 | Create the Supabase project, choose the region, note the pooler URL | 15 min | Partly (Management API) |
| 2 | Create the private bucket | 5 min | Yes |
| 3 | Build the schema: `0000_baseline` then pending files via the ledger script; verify with `status --drift`, and verify both triggers by inserting a test audit row | 20 min | Yes |
| 4 | Create the Clerk production instance, add DNS for its Frontend API, restrict sign-up to invitations, turn off social logins | 45 min plus DNS wait | No |
| 5 | Resend: add the domain, DNS records, verify | 20 min plus DNS wait | Partly |
| 6 | Vercel project from the repository root, Node 24, corepack, `BASE_PATH=/`, all env vars from Q15, domain | 40 min | Partly (Vercel API and CLI) |
| 7 | Generate and set `CRON_SECRET`, `CONFIG_ENCRYPTION_KEY`, `GRAPHIFY_SERVICE_SECRET` | 10 min | Yes |
| 8 | Indexing service instance with the same secret | 30 min | Partly |
| 9 | Platform model keys (if Kandryn-funded), with the organisation's retention setting confirmed for VistA | 30 min | No |
| 10 | Seed security data: run the seed workflow against the new database, then wait for three dispatcher ticks | 30 min plus about 20 min of ticks | Yes |
| 11 | Jira app (only if used): new Forge app, manifest `baseUrl` and `app.id` changed, build, deploy, install, `FORGE_APP_ID` set | 60 min | Partly (Forge CLI) |
| 12 | Smoke test: sign in, provision the first workspace with the script (Q12), connect a repository, run one work item, check the timeline, email and audit verify | 60 min | Partly |
| 13 | Record the environment in the operator's register: URLs, owners, retention configuration, schema version | 10 min | Yes |

Total: about 6 to 7 hours of work plus DNS waiting, so one working day for the first and half a day once steps 3, 7, 10 and 12 are scripted.

**Monthly idle cost per environment. This is an estimate from published list prices found by web search on 2026-12-14; several figures were not confirmed on the vendor's own page.**

| Item | Commercial, no BAAs | Healthcare with BAAs |
|---|---|---|
| Vercel | Pro, $20 per seat; no extra seat if in the existing team; plus usage near zero at idle | HIPAA BAA is a paid Pro add-on, reported at about $350/month (not verified on vercel.com) |
| Supabase | Pro, $25 plus a small compute instance covered by the included $10 credit | HIPAA needs the Team plan, about $599/month (seen on AWS Marketplace, not on supabase.com), plus a HIPAA add-on (price not found) |
| Clerk | Pro about $25/month | BAA reportedly needs Enterprise (custom price, not verified) |
| Resend | $0 to $20 | Same |
| Indexing service | About $7 to $25 (not verified) | Same, and needs its own BAA review if it sees code from a healthcare client |
| **Total** | **about $70 to $120/month** | **at least about $1,000/month, plus Enterprise sign-in pricing** |

### Q19. Releases: one commit to every environment, and holding one back

**Answer.**
- There is no deploy CI. The only workflow is the hand-started security-data seed.
- Deployment is through the Vercel Git integration. That is an inference: nothing in the repository configures it.

**Proposal:**
- Each environment's Vercel project tracks its own production branch: `env/prod`, `env/<client>`.
- A release is a tagged commit on `main`, fast-forwarded to each `env/*` branch.
- An environment is held back by not fast-forwarding its branch, and recorded in the environment register.
- **Before a release reaches an environment, its pending migrations must be applied there** (Q17 `status` shows them). The release checklist runs `status` first and refuses when files are pending without approval.
- The API build must be the same commit as the schema it expects. Today nothing checks that. Recommendation 10 adds a startup check that reads the newest ledger filename and logs a warning when the code expects a newer one.

**Status:** Not verified. No deploy configuration is in the repository to read.

---

## E. Government deployment (measure only)

### Q20. Hosting dependencies on the current host; running as containers

**Answer.** What ties the code to the current host:

**Function time limit (300 s):**
- the dispatcher batch of 2 runs;
- the 20-minute stuck sweep and 10-minute stranded-manual sweep;
- 240 s budgets on the model check and security data;
- 120 s on the dependency reader;
- 170 s on mockup and behavior table;
- 90 s per Aegis file.

Message Batches are used for whole-repository scans precisely because they do not fit in a function. In a long-running container these become ordinary limits and can be relaxed, but nothing requires them to change.

**Other ties:**
- **Scheduled jobs:** two Vercel crons calling HTTP routes with a bearer. A container needs any scheduler calling the same two URLs with the same secret, which is easy.
- **Post-response freeze:** the code already awaits everything that matters, and guard tests enforce it.
- **Build output:** `api/index.js` imports `dist/serverless.mjs` (esbuild), and the SPA is static in `dist/public`.
  - `AS/index.ts` already runs `validateEnv()` and `app.listen`, so a container entry point exists.
  - There is no Dockerfile.
- **Body limit:** 4.5 MB on the host, the reason for signed uploads. The upload flow works anywhere, provided the storage is reachable from the browser.
- **File system:** the server writes no files. The indexing service writes temporary clones.
- **Edge features:** none used.

**Needed for containers:**
- two images (API on Node 24; static app behind any web server, or served by the API);
- a scheduler;
- a reverse proxy with TLS;
- `trust proxy` set, since forwarded addresses are parsed by hand today;
- security headers (none are set);
- rate limiting (only one route has it, a TODO at `AS/app.ts:74-85`);
- a public health route (today `/api/health` sits behind sign-in, `AS/routes/index.ts:30-50`, verified).

**Size: medium.**

**Status:** Verified for health, `validateEnv` and the body-limit configuration. The budgets were surveyed.

### Q21. Database features beyond plain Postgres

**Answer.** Little is Supabase-specific:
- **No** row-level security, policies, auth schema or GRANTs in `docs/db`.
- The only extension is `pgcrypto`, available on every managed Postgres.
- Full-text search is core Postgres.
- Advisory locks are transaction-scoped (`_xact_`), which is pooler-safe.
- No LISTEN/NOTIFY, no session state.

**What needs replacing:**
- **Storage.** `knowledgeStorage.ts` is the only Supabase client use: signed upload URLs, download, delete. It must be replaced with S3 or Azure Blob presigned URLs. That means one file, plus the browser upload, which posts directly to the signed URL.
- **The pooler.** The code assumes a transaction pooler and caps the pool at 5. Plain managed Postgres needs either PgBouncer, RDS Proxy, or a larger direct pool; the code works with any of them.
- **TLS.** There is no `ssl` option in the client (`lib/db/src/index.ts`). It relies on the URL, which is fine if `sslmode=require` is in the connection string.

**Size: small.**

**Status:** Verified (catalog of the built database, which has no policies, and a grep of `supabase-js`).

### Q22. Sign-in: how deep Clerk goes; OIDC or SAML with smart cards; stable user ids

**Answer.**

**Server:**
- `clerkMiddleware` (`AS/app.ts:72`);
- `requireAuth` reads `getAuth(req).userId`;
- the Frontend API proxy at `/api/__clerk` (production only, hard-coded target);
- `clerkClient.users.getUser` for email addresses (`runService.ts:74-81`, `sequenceGate.ts:293-300`);
- `getUserOauthAccessToken` in GitHub sync (`routes/config.ts:148-178`).
- **No Clerk webhooks, and no Clerk organisations.** Invitations are Kandryn's own table.

**App:**
- `ClerkProvider`, `SignIn`, `SignUp`, `RedirectToSignIn`, `ClerkLoading`;
- `useAuth` in four files;
- `useUser` and `useClerk` in four.

**Data:** Clerk user ids are untyped text in about 35 columns across 25 tables, including the audit log.

**Replacing Clerk with an agency's OIDC or SAML identity provider (smart cards are handled at the IdP):**
- an OIDC client library on the server (session or token validation in `requireAuth`);
- sign-in pages;
- a user directory for the email lookups;
- dropping the GitHub OAuth sync.

**Keeping user ids stable:** add a `users` table mapping `external_subject` (the IdP's `sub`) to the existing text id. An existing user keeps their Clerk-format id as Kandryn's id; a new government user gets a generated one. No data column changes. The audit chain stays valid, because its rows are never rewritten.

**Size: large**, mostly front-end and session work, not data.

**Status:** Surveyed, with the middleware and proxy re-read.

### Q23. Models through a government cloud's model service

**Answer.**

**What the code relies on:**
- `messages.create` with `system` and `max_tokens`;
- the `thinking` field via `thinkingOffFor` (`modelIds.ts:97-102`);
- stop-reason checks for `max_tokens` and `refusal`;
- **Message Batches** (two scan types);
- the **Models list** API (the daily model check);
- for the second provider, `chat.completions` with `response_format: json_object`.

**What it does not use:** streaming, tools, prompt caching, structured outputs or beta headers.

**Construction:** every client is built as `new Anthropic({apiKey})` or `new OpenAI({apiKey})`, with no base URL (16 call sites, listed in the app survey). Test connection calls the providers' URLs directly (`routes/config.ts:228, 239`).

**What changes through a government cloud.** These items come from general knowledge of those services and were **not verified** in this session:
- **Authentication:** cloud credentials (for example SigV4) replace API keys, and the vendor's cloud-specific SDK client replaces `new Anthropic(...)`.
- **Model ids:** the cloud's prefixed identifiers replace first-party ids.
  - `CLAUDE_ID` in `modelUpdateCore.ts:27` would reject them, so the daily check would find no candidates.
  - `thinkingOffFor` would send nothing.
- **Batches:** the cloud's batch inference is a different job-and-storage shape, not the Message Batches API.
- **Models list:** that cloud's catalogue API replaces the first-party list.
- **Retention:** a government cloud's model service is generally not retained by the model vendor, which would satisfy the VistA rule by construction (not verified).
- **Availability:** which model families are offered in which government region, and at what authorization level, is **not verified**.

**Work needed:**
- a client factory (`makeModelClient(provider)`) behind `resolveModelKey`, so 16 constructors become one;
- a provider dimension in `model_settings`;
- a second id parser;
- the two batch scans rewritten or disabled;
- the second provider through that cloud's own service, or dropped.

**Size: medium to large**, driven by the batch scans and the model check.

**Status:** Call sites surveyed. The government cloud behaviour is not verified.

### Q24. Outbound traffic

**Every host the server calls:**

| Area | Hosts |
|---|---|
| Models | the first-party APIs of both providers; Test connection also calls a third provider's API |
| Code hosting | `api.github.com` (hard-coded; no GitHub Enterprise Server; only github.com URLs accepted), `dev.azure.com` |
| Trackers and docs | the customer's Jira and Confluence hosts, `api.notion.com` |
| Email | `api.resend.com` |
| Storage | `SUPABASE_URL` (also called by the browser) |
| Sign-in | `api.clerk.com`, `frontend-api.clerk.dev` (proxy target) |
| Jira app keys | the Forge key-set host |
| Indexing | `GRAPHIFY_SERVICE_URL`, plus the callback to `APP_BASE_URL` and the service's own git clone |
| Security data | `storage.googleapis.com`, `www.cisa.gov`, `epss.empiricalsecurity.com`, `endoflife.date` (allowlisted) |

**Browser hosts:**
- `fonts.googleapis.com` and `fonts.gstatic.com`;
- `cdnjs.cloudflare.com` (a charting library, `useChart.ts:20`).

**No HTTP proxy support exists anywhere** in the server.

**What a restricted network could not reach, with the fallback:**

| Unreachable | Fallback |
|---|---|
| Models | the cloud model service (Q23) |
| github.com | GitHub Enterprise Server needs a configurable API base: one file, `gitService`, plus URL validation |
| Clerk | an agency IdP (Q22) |
| Resend | the cloud's mail service, or SMTP |
| Security data hosts | a mirror refreshed from outside and imported |
| Fonts and CDN | bundle them (small) |
| Indexing service | run it inside the boundary |
| Notion | disable it |

**Status:** Surveyed, with the security-data allowlist and Clerk proxy target re-read. The app survey also flagged that Clerk telemetry may call out; not verified.

### Q25. Evidence an authorization reviewer would ask for that is missing

Gaps only:

- **Logging:**
  - pino to stdout, redacting only authorization, cookie and set-cookie headers;
  - no log shipping, retention or tamper-evidence for application logs;
  - no request ids exported to a central store.
- **Encryption in transit:** relies on the host. There is no explicit database TLS setting and no security headers (HSTS, CSP, frame options).
- **Encryption at rest:**
  - stored credentials are encrypted only when `CONFIG_ENCRYPTION_KEY` is set, and silently plaintext otherwise;
  - database and bucket encryption is the provider's, with no documented key management;
  - no key rotation procedure for `CONFIG_ENCRYPTION_KEY` (the `encrypt-configs` route encrypts, it does not rotate).
- **Audit trail integrity:**
  - the hash chain exists, but append-only is enforced by a static test, not a database trigger;
  - the no-workspace chain is never verified;
  - deleting a workspace cascades into its audit rows;
  - audit writes are fire-and-forget, so a lost write leaves no trace;
  - there is no operator actor.
- **Backup and restore:** no scripts, no documented restore test, no stated recovery point or time objective.
- **Vulnerability scanning:**
  - no Dependabot or equivalent, no code scanning, no secret scanning configuration in the repository;
  - `dangerouslyAllowAllBuilds` is set for pnpm (install scripts of every dependency run);
  - a one-day `minimumReleaseAge` is the only supply-chain control.
- **SBOM:** none produced. The dependency inventory feature reads customers' repositories, not Kandryn's own.
- **Access control evidence:**
  - no rate limiting except one route;
  - health checks behind sign-in;
  - no CODEOWNERS;
  - no security.txt;
  - no documented incident response.
- **Configuration baseline:** startup env validation does not run on the current host (`AS/serverless.ts`, verified), so a missing critical value is discovered by the first failing request.

**Status:** Verified for the items re-read (config crypto fallback, validateEnv, audit cascade, health). The rest was surveyed.

### Q26. Size per area; the three that dominate

| Area | Size |
|---|---|
| Hosting to containers | Medium |
| Database | Small |
| **Sign-in** | **Large** |
| **Models** | **Medium to large** |
| Outbound traffic | Medium |
| **Authorization evidence and controls** | **Large** |
| Edition and provisioning work in this plan | Medium |

The three that dominate are **sign-in replacement**, **authorization evidence** (logging, backup, scanning, SBOM, headers, key management: each modest, together the largest), and **the model service move**, because of the batch scans and the daily check.

---

## F. Order and risk

### Q27. Build order as small PRs

**PR 1: Make environments reproducible**
- **Files:**
  - commit `0061` and `0062`;
  - `docs/db/0000_baseline.sql`;
  - Drizzle declarations for the two foreign keys, the CHECK and the nine indexes;
  - `schema_migrations` SQL;
  - `artifacts/api-server/scripts/migrate/` (status, apply, drift);
  - `docs/db/expected-schema.txt`;
  - `docs/environments.md` (the Q18 runbook).
- **Tests:**
  - a throwaway-database script builds from zero and diffs against the expected file;
  - a push after the SQL shows no drops.
- **Risk:** low (no runtime change).
- **Size:** M.
- **Leaves out:** the CI job, and the release branches.

**PR 2: Workspace correctness before editions**
- **Files:**
  - `teamService.acceptInvite` (email check, ownership transfer for an operator-owned workspace);
  - the invitee redirect;
  - a deterministic active workspace (fix the Jira panel ordering; refuse a second membership in a forced environment);
  - `AcceptInvitePage` copy;
  - the audit cascade replaced by `ON DELETE RESTRICT` plus an explicit offboarding path.
- **Tests:** data-layer races in the `scripts/*-verify` style.
- **Risk:** medium (touches sign-up).
- **Size:** M.
- **Leaves out:** a workspace switcher.

**PR 3: Edition storage and server enforcement**
- **Files:**
  - `teams.edition`, the trigger and `workspace_provisioning` (SQL plus Drizzle);
  - `services/editionPolicy.ts` and its db half;
  - `attachTeam` sets `req.edition`;
  - `requireFeature` on every route in Q7;
  - the dispatcher steps check through `editionForProject`/`editionForOwner`;
  - `resolveModelKeys` and `getModelFor` VistA rules;
  - `KANDRYN_EDITION_FORCE`.
- **Tests:**
  - the route-classification guard;
  - pure policy tests;
  - the 14-purpose VistA mapping;
  - a data-layer test that the trigger refuses;
  - a planted regression (remove one `requireFeature`, see the guard fail).
- **Risk:** medium (a missed route is the main risk, and the guard is the answer).
- **Size:** M–L.
- **Leaves out:** any UI.

**PR 4: Operator provisioning script**
- **Files:**
  - `scripts/provision-workspace.ts`;
  - new audit actions;
  - invite email with an edition-aware base URL.
- **Tests:** a data-layer script run against a throwaway database (the transaction rolls back as a whole on any failure).
- **Risk:** low.
- **Size:** S–M.
- **Leaves out:** an operator screen.

**PR 5: App switch**
- **Files:**
  - `DC/lib/edition.ts`, `useEdition`;
  - navigation, repository form, project settings, run page blocks, settings, help array, reports (Q9);
  - `VITE_KANDRYN_EDITION` for the sign-in page;
  - a guard against `edition ===` outside the lib.
- **Tests:** pure tests on `featureVisible`; the help content test runs over both arrays.
- **Risk:** medium (large run page).
- **Size:** L. Can be split into shell-and-sign-in first, then pages.
- **Leaves out:** the full wording pass.

**PR 6: Early access page and stored requests**
- **Files:**
  - the claim ledger row first;
  - `access_requests`;
  - the contact route enum;
  - `ContactView`;
  - the early access page;
  - `check:copy` wired into the site build.
- **Risk:** low, except a claim reaching the site; the wired check is the control.
- **Size:** S–M.

**Must exist before the first M pack PR:**
- PR 1, so the M pack's tables can be migrated reproducibly;
- PR 2;
- PR 3 including the guard test, so an M route cannot ship ungated.

PR 5 can follow the first M pack.

### Q28. Top risks with the cheapest early check

| Risk | Cheapest early check |
|---|---|
| An edition check missed on one route | The route-classification guard test in PR 3: every route must be classified, and the build fails otherwise. Plant a regression once to prove it fails |
| An edition read from the actor instead of the resource | Guard: `getEdition(req.teamId)` is banned in routes that take a project or run id; only `editionForProject` is allowed |
| Two environments drifting | `status --drift` against the committed expected schema, run before every release, and the CI rebuild of the expected file |
| A hand-applied migration skipped | The ledger plus `status` refusing a release with pending files; the 0061/0062 situation is exactly this today |
| `drizzle-kit push` silently dropping constraints | Declare them in Drizzle (PR 1), and stop running push against shared environments |
| A claim reaching the site early | Wire `check:copy` into `build`; add a ledger row before the page exists; the early access page lists no capability |
| Patient data entering through uploads or repositories | The provisioning attestation, form wording, and a decision on knowledge uploads for VistA (founder decision 5) |
| Retention broken through the second provider, a pin, or the platform key | The 14-purpose mapping test, and a test that `resolveModelKeys` returns no second-provider key and no `kandryn` source for VistA |
| A VistA user landing in a Standard workspace | PR 2's invite and active-workspace fixes, plus the forced edition refusing bootstrap |

---

## Recommendations (accept or reject one by one)

1. Commit `0061` and `0062` exactly as applied in production before anything else. Until then no new environment matches production.
2. Write `docs/db/0000_baseline.sql` from a push-plus-SQL build, so a database can be built from files alone.
3. Declare the two foreign keys, `teams_sequence_policy_check` and the nine SQL-only indexes in the Drizzle schema, then check production for them (they may already be gone).
4. Stop running `drizzle-kit push` against shared environments. Replace it with the ledger script (`status`, `apply`, `--drift`) and a committed expected-schema file.
5. Fix invite acceptance (email must match), the invitee redirect to `/setup`, and the Jira panel's unordered workspace lookup before provisioning any VistA workspace.
6. Store the edition on `teams` with a CHECK and an operator-only trigger, and the provisioning checklist in `workspace_provisioning`.
7. Resolve the edition from the resource (`editionForProject`, `editionForOwner`), never from the actor alone, and enforce it with a route-classification guard test.
8. Enforce zero data retention for VistA in `resolveModelKeys` and a new `getModelFor`. Refuse the Kandryn source without a retention-configured platform key, drop the second provider unless attested, and ignore per-project pins.
9. Disable the batch-based scans for VistA until the batch API's retention eligibility is confirmed in writing.
10. Run `validateEnv()` in `serverless.ts` too. Refuse to start in production without `CONFIG_ENCRYPTION_KEY`, and refuse indexing calls when `GRAPHIFY_SERVICE_SECRET` is unset.
11. Move `/api/health` before `requireAuth`, returning only status and, once it exists, the forced edition.
12. Wire `npm run check:copy` into the website build.
13. Provision workspaces with a script run by the operator, not with an internal route or a screen.
14. Store early access requests in `access_requests` as well as emailing them, and stop answering 201 when the email was not sent.
15. Change `audit_log.team_id` from cascade to restrict, and make offboarding an explicit, exported, recorded step.
16. Make every production-only value configurable: the Forge manifest and panel base URL, the internal recipient lists, the Clerk proxy target, and `APP_BASE_URL` per edition where shared.
17. Use one production branch per environment's hosting project, with a release checklist that runs migration `status` first.
18. Do not build government hosting now. Do start the cheap evidence items that help any healthcare client too: Dependabot or equivalent, secret scanning, an SBOM step, security headers, and a backup-restore test.

---

## Proposed SQL (PROPOSED ONLY; apply nothing)

Tested only on a throwaway copy of a push-plus-SQL database:
- it applies cleanly twice (idempotent);
- the trigger refuses a non-operator insert of `vista` and any non-operator change;
- it allows an operator change and an unrelated update;
- the checklist CHECK refuses a VistA row without the agreement and attestation;
- the edition CHECK refuses an unknown value.

The Drizzle schema must declare `edition` and its CHECK, or push will drop the CHECK.

```sql
-- PROPOSED ONLY. Not applied anywhere but a throwaway copy.
BEGIN;

-- 1. The edition, on the workspace row (so GET /api/teams/me carries it unchanged).
ALTER TABLE teams ADD COLUMN IF NOT EXISTS edition text NOT NULL DEFAULT 'standard';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'teams_edition_check') THEN
    ALTER TABLE teams ADD CONSTRAINT teams_edition_check CHECK (edition IN ('standard','vista'));
  END IF;
END $$;

-- 2. Only an operator transaction may set or change it:
--    BEGIN; SELECT set_config('kandryn.operator','on', true); ... COMMIT;
CREATE OR REPLACE FUNCTION teams_edition_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('kandryn.operator', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.edition <> 'standard' THEN
    RAISE EXCEPTION 'teams.edition can only be set by the operator' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.edition IS DISTINCT FROM OLD.edition THEN
    RAISE EXCEPTION 'teams.edition can only be changed by the operator' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS teams_edition_guard_trg ON teams;
CREATE TRIGGER teams_edition_guard_trg BEFORE INSERT OR UPDATE OF edition ON teams
  FOR EACH ROW EXECUTE FUNCTION teams_edition_guard();

-- 3. The provisioning record: who provisioned the workspace, and the checklist.
CREATE TABLE IF NOT EXISTS workspace_provisioning (
  team_id             integer PRIMARY KEY REFERENCES teams(id) ON DELETE RESTRICT,
  edition             text NOT NULL CHECK (edition IN ('standard','vista')),
  operator            text NOT NULL,
  environment         text NOT NULL,
  first_admin_email   text NOT NULL,
  agreement_ref       text,
  agreement_signed_at timestamptz,
  no_phi_attested_at  timestamptz,
  no_phi_attested_by  text,
  platform            text,
  coding_standard     text,
  notes               text,
  provisioned_at      timestamptz NOT NULL DEFAULT now(),
  offboarded_at       timestamptz,
  CONSTRAINT workspace_provisioning_vista_checklist CHECK (
    edition <> 'vista' OR (agreement_signed_at IS NOT NULL AND no_phi_attested_at IS NOT NULL
                           AND no_phi_attested_by IS NOT NULL AND platform IS NOT NULL)
  )
);

-- 4. Migrations ledger, one per database.
CREATE TABLE IF NOT EXISTS schema_migrations (
  filename     text PRIMARY KEY,
  sha256       text NOT NULL,
  applied_at   timestamptz NOT NULL DEFAULT now(),
  applied_by   text NOT NULL,
  reviewed_by  text NOT NULL,
  environment  text NOT NULL,
  notes        text
);

-- 5. Early access requests, stored as well as emailed (the contact form stores nothing today).
CREATE TABLE IF NOT EXISTS access_requests (
  id           serial PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN ('request-access','walkthrough','vista-early-access')),
  name         text NOT NULL,
  email        text NOT NULL,
  organization text,
  role         text,
  message      text,
  status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','provisioned','declined')),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS access_requests_created_idx ON access_requests (created_at DESC);

-- 6. (Recommendation 15) keep the audit trail when a workspace row is deleted.
--    Proposed, not tested here: find the actual constraint name first.
-- ALTER TABLE audit_log DROP CONSTRAINT <audit_log_team_id_fkey>;
-- ALTER TABLE audit_log ADD CONSTRAINT audit_log_team_id_fkey
--   FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE RESTRICT;

COMMIT;
```

Notes:
- `access_requests`, `schema_migrations` and `workspace_provisioning` are platform tables. Like `model_settings`, they are the documented exceptions to "every query filters by user id", and are read only by operator scripts.
- The audit actor for provisioning is the string `operator:<name>` in `audit_log.user_id`; no schema change is needed.

---

## Open decisions for the founder (with my recommended answer)

1. **Can one person belong to a Standard and a VistA workspace at once?** Recommended: **no** in a VistA-forced environment, enforced. In the shared environment, also no until a workspace switcher exists, because today the earliest-joined workspace silently wins.
2. **Shared environment for VistA pilots, or dedicated from day one?** Recommended: early access pilots that attest no patient data may use the shared environment as VistA workspaces. Any paying healthcare client gets a dedicated environment, as already decided.
3. **Who pays for and owns the model keys in VistA?** Recommended: **the client's own keys, in an organisation the client attests is configured for zero retention.** Kandryn-funded agents are off for VistA until Kandryn holds a separate retention-configured key.
4. **Is the external indexing service allowed for VistA?** It receives a GitHub token and clones the repository onto a third-party host. Recommended: **off for VistA in the shared environment; inside the boundary in a dedicated one.**
5. **Are document uploads allowed in VistA?** Recommended: **yes, behind the attestation**, with upload copy that says patient data must not be uploaded. The extra cost is one sentence; refusing would remove the feature that best carries business context.
6. **What happens to the audit trail when a workspace leaves?** Recommended: **export it to the client and keep Kandryn's copy for a fixed period** (for example the plan's retention), then delete. Change the cascade to restrict either way.
7. **The second generation agent in VistA?** Recommended: **off by default**, available only when the provisioning record names that provider's retention agreement.
8. **Wording pass scope for VistA in the first release?** Recommended: **navigation, sign-in, help and hidden features only.** Do the full relabel (Repository, Run, Board) once the M pack shows which words the users actually use.
9. **Domain for VistA.** Recommended: **a subdomain of `kandryn.com`** (for example `vista.kandryn.com`). That keeps one sign-in instance in the shared environment, avoids satellite-domain setup, and leaves dedicated environments on a client-specific subdomain.
10. **Government: when to start measuring for real?** Recommended: not before the first dedicated healthcare environment exists and the evidence items in recommendation 18 are done. Those are needed by healthcare clients anyway.

---

## What I could not determine, and why

- **Contents of migrations `0061` and `0062`.** They are applied in production, not in the repository, and I have no production access.
- **Whether production still has the two SQL-only foreign keys, the sequence-policy CHECK and the nine SQL-only indexes.** Every `db:migrate` since they were added would have dropped them, but I cannot read production's catalog.
- **Whether the Message Batches API is eligible under zero data retention, and how the second provider's retention works.** Both are provider account terms, not visible in code.
- **Which model families are available in each government cloud region and at what authorization level.** Not researched to a primary source in this session.
- **Clerk behaviour across two subdomains with one production instance, and where the card's product name comes from.** Configuration in Clerk's dashboard, not in the repository.
- **How deploys are wired.** Nothing in the repository configures Vercel's Git integration. Branch settings live in the Vercel dashboard.
- **Vendor prices with BAAs.** Several figures came from third-party pages (Vercel's HIPAA add-on, Supabase Team on AWS Marketplace, Clerk Enterprise) and are marked as estimates.
- **The invite-then-`/setup` second-workspace bug.** Inferred from the redirect chain (`forceRedirectUrl=/dashboard` at `DC/App.tsx:177,185`, then `useEnsureTeam`). Not reproduced, because sign-up needs a live Clerk instance.
- **A complete per-table offboarding inventory.** The cascade rules were read; the delete paths in code for tables without foreign keys were not traced.
