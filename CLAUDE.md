# Kandryn — Project Knowledge for AI Assistants

> Single source of truth for continuing development. Covers **what the product does**,
> the **UI/UX**, the **functional flows**, and the **technical architecture**. Kept current
> with the shipped app (kandryn.com + app.kandryn.com). Sections 1 to 10 were
> reconciled line by line against the code on **2026-12-02**, through migration
> `0053`; sections 11 to 15 the same day. §11 (the marketing site) was checked
> and needed no correction: its route count, redirect count, fixture count and
> ledger keys all match. Where this file and the code disagree, the code won and this file was
> corrected; the corrections are noted inline so a reader can see what moved.

---

## 1. What this project is

Kandryn is an **AI-powered developer delivery assistant**. It connects to Azure DevOps, Jira, and GitHub, syncs a project's work-item hierarchy (epic → story → task), and uses multiple AI agents (Claude + OpenAI) to generate, rank, and commit code. From a work item a user can:

- **Run** the agent pipeline — now (inline) or on a **schedule** (background, via cron).
- Review ranked suggestions and **commit** the chosen one → branch + PR.
- **Create** work items from Kandryn (optionally pushed into the PLM) and **break down** an epic/story into children with AI.
- **Generate tests** for a committed change, commit the test script to the same PR, and **push test cases** back into the PLM.
- Be **warned when an item is out of order** — a prerequisite that has not landed on the default branch is invisible to a run — then override with a reason, which is stored as an immutable, attributed decision record.

Three deployables share one backend + database:
- **Marketing website** (`website/`) — public Next.js site at `/` (kandryn.com)
- **App** (`artifacts/dev-copilot`) — authenticated React SPA at `/` on app.kandryn.com
- **API** (`artifacts/api-server`) — Express 5 REST server at `/api` on app.kandryn.com

> `artifacts/blue-mantis` (older Vite marketing site) and `artifacts/mockup-sandbox` still exist but are **not deployed** — the Next.js `website/` superseded the Vite site. The directory is `blue-mantis`, not `kandryn`; this file called it `artifacts/kandryn` until 2026-12-02 and no such directory has ever existed.

---

## 2. Deployment & routing (Vercel)

**Two** Vercel projects (Vercel **Pro**), split by #127. **No shared reverse proxy** — each project has its own `vercel.json`:

| Project | Root dir | Domain | Serves |
|---|---|---|---|
| `kandryn_marketing` | `website/` | **kandryn.com** | Next.js 15 static export (`out`), `website/vercel.json` |
| `kandryn-ai-app` | repo root | **app.kandryn.com** | root `vercel.json`: `/api/*` → `artifacts/api-server/api/index.js` (`@vercel/node`, `maxDuration: 300`); `/*` → `artifacts/dev-copilot` Vite static (`dist/public`) |

The app project builds with `BASE_PATH=/`, so the SPA and its sign-in route live at the
root of app.kandryn.com (`/sign-in`, not `/app/sign-in`). It also needs
`ENABLE_EXPERIMENTAL_COREPACK=1` and Node 24 — Vercel otherwise infers pnpm 9 from
`lockfileVersion: 9.0` and the pnpm-workspace overrides fail to match.

- **Cron: there are TWO**, both in the root `vercel.json` — `/api/internal/dispatch-runs` every five minutes (`*/5 * * * *`), and `/api/internal/audit-cleanup` daily at 03:00 UTC (`0 3 * * *`). Only the first was documented here before 2026-12-02.
- Always use **relative URLs** (`/api/...`) or `import.meta.env.BASE_URL` in app code.
- **Runtime testing happens on the Vercel deploy.** The sandbox has no live Supabase/Clerk/PLM/Git/Resend/cron — verify with typecheck + build + the esbuild bundle, then smoke-test flows after deploy. (You *can* stand up an ephemeral local Postgres for data-layer checks: `initdb`/`pg_ctl` as the `nobody` user, `drizzle-kit push`, then a `tsx` script inside `artifacts/api-server`.)

---

## 3. Monorepo layout

```
website/            Next.js 15 marketing site (/) — standalone npm project, NOT in the pnpm workspace
artifacts/
  api-server/       Express 5 REST API (/api); esbuild → dist/serverless.mjs for Vercel
  dev-copilot/      React + Vite app (app.kandryn.com, built with BASE_PATH=/)
  blue-mantis/      Legacy Vite marketing site — not deployed
  mockup-sandbox/   Local component preview — not deployed
graphify-service/   Python knowledge-graph microservice (clones a repo, runs
                    `graphify extract`, POSTs the graph back). Top level, not in
                    artifacts/, and not in the pnpm workspace
integrations/
  jira-forge/       Jira Cloud app (Forge) — standalone npm project, NOT in the pnpm workspace
lib/
  api-spec/  api-client-react/  api-zod/   OpenAPI + Orval codegen (LEGACY task flow only)
  db/               Drizzle ORM schema + Supabase Postgres client (24 schema files)
shared/types/       23 files, not the three this file used to name. task.ts,
                    codeSuggestion.ts and stack.ts plus aegisResult, agentKey, cssColor,
                    auditLog, branding, changePlan, coherence, domainRule,
                    changePreview, graphifyGraph, logo, narratiaResult, repoSetup, reviewResult,
                    reviewScan, runEvent, scoreBreakdown, sequence, team, testCase
attached_assets/    Static design assets; nothing imports from it at build time
docs/
  ARCHITECTURE.md   End-to-end structure (companion doc)
  db/*.sql          Idempotent DDL to apply in Supabase by hand (49 files)
scripts/            @workspace/scripts
```

---

## 4. Tech stack

| Layer | Choice |
|---|---|
| Runtime | Node.js 24 · TypeScript `~5.9.2` at the root (strict). **`website/` pins its own `typescript@5.7.3`** because it is outside the workspace |
| Package manager | pnpm **11.8.0** (`packageManager` in the root package.json), workspaces, except `website/` = npm. Shared dependency versions live in the **`catalog:`** block of `pnpm-workspace.yaml`, so a package.json showing `drizzle-orm: catalog:` is resolved there (currently `^0.45.2`) |
| API | Express 5 |
| DB | PostgreSQL (Supabase) + Drizzle ORM |
| Validation | Zod (`zod/v4`) — inline in newer routes; `drizzle-zod` for insert schemas |
| App frontend | React + Vite + **wouter** + **TanStack Query** + Tailwind + shadcn/ui |
| Marketing | Next.js 15 (static export) |
| Auth | Clerk (standalone **production** instance, `pk_live`, domain kandryn.com) |
| Email | Resend |
| Models | Claude `claude-sonnet-5-5` (since 2026-12-10; `claude-sonnet-4-5` retired 2026-11-30), OpenAI `gpt-4o`. **Every id lives in `services/modelIds.ts`** (see §15) |

---

## 5. Authentication

Standalone **Clerk production instance** (`pk_live_…`), Frontend API at `clerk.kandryn.com`, not Replit-managed.
- **The publishable key is the single source of truth** — it base64-encodes its own Frontend API host. Do **not** derive it from the request/browser host (removed in `d2f13ed`): on app.kandryn.com that yields `clerk.app.kandryn.com`, which does not exist. `CLERK_PUBLISHABLE_KEY` must be set server-side or `clerkMiddleware()` throws "Publishable key is missing" on every request.
- **Backend:** `@clerk/express` — `clerkMiddleware` in `app.ts`; `requireAuth` gates all authenticated `/api` routes and sets `req.userId`.
- **Frontend:** `@clerk/react` — `ClerkProvider` wraps the app; unauthenticated → **`/sign-in`**. `App.tsx` derives it as `import.meta.env.BASE_URL` with the trailing slash stripped, and the app project builds with `BASE_PATH=/`, so in production there is no `/app` prefix. This file said `/app/sign-in` until 2026-12-02, contradicting §2 two screens earlier.
- **Sign-in is intentionally simplified** (`App.tsx` + `HideClerkDevBadge`): Clerk "Development mode" badge hidden, GitHub/Google social logins hidden, "Sign up" replaced by **"Request Your Access"** → a full-page link to the marketing **`/contact/`** page. Clerk sign-up still exists at **`/sign-up`** (not `/app/sign-up`; same `BASE_URL` derivation).
- **GitHub OAuth auto-sync:** `POST /api/auth/github-sync` upserts the Clerk-held token as `GITHUB_TOKEN` (via `useGitHubSync`). Since GitHub login is hidden, in practice users paste a `GITHUB_TOKEN` PAT in **Settings**.
- Env: `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY`, `VITE_CLERK_PUBLISHABLE_KEY`.

---

## 6. Database schema

PostgreSQL on **Supabase**. Schema in `lib/db/src/schema/`. **All PKs are `serial` integers** (a uuid FK can't reference a serial PK). **Every query scoped to `userId`** — no global data. Production connects through the **transaction pooler (port 6543)**, and `lib/db/src/index.ts` caps each instance's pool at **`max: 5`, 10 s idle, 10 s connect**; nothing may depend on a session (no LISTEN/NOTIFY, session `SET`, temp tables or named prepared statements; advisory locks must be `_xact_`). The widest parallel read today is five (`modelKey.ts`).

`pnpm run db:migrate` = **`drizzle-kit push`**. For **additive** prod changes, also add an idempotent `docs/db/NNNN_*.sql` and apply it in the Supabase SQL editor before deploying (else the new column 500s the write path). Applied so far: `0001_projects_runs_hierarchy.sql`, `0002_runs_committed_suggestion.sql`. Later additive migrations to apply in Supabase before deploy: `0007_test_cases_rich.sql` (**that is the filename on disk**; this file said `0007_test_cases.sql`), `0008_score_breakdown.sql`, `0009_veria_review.sql`, `0010_graphify_graph.sql`, `0011_run_graph_context.sql`, `0012_test_script.sql`, `0013_run_stack.sql`, `0014_aegis.sql`, `0015_narratia.sql`, `0016_aegis_remediation.sql`, `0017_multitenancy.sql`, `0018_audit_log.sql`, `0019_repositories_project_scope.sql`, `0020_per_project_repositories.sql`, `0021_graph_status.sql`, `0022_suggestion_files.sql`, `0023_suggestion_file_source_sha.sql`, `0024_suggestion_file_diff.sql`, `0025_change_plans.sql`, `0026_suggestion_file_deviation.sql`, `0027_suggestion_superseded.sql`, `0028_coherence.sql`, `0029_confidence_gate.sql`, `0030_model_pinning.sql`, `0031_audit_retention_override.sql`, `0032_segregation_of_duties.sql`, `0033_audit_hash_chain.sql`, `0034_aegis_override.sql`, `0035_baseline_scan.sql`, `0036_baseline_file_paths.sql`, `0037_baseline_model.sql`, `0038_sequence_guard.sql`, `0039_agent_failures.sql`, `0040_context_manifest.sql`, `0041_project_knowledge.sql`, `0042_ui_style_profiles.sql`, `0043_jira_forge.sql`, `0044_run_events.sql`, `0045_agent_key_source.sql`, `0046_workspace_settings.sql`, `0047_graph_index_claim.sql`, `0048_repository_setup_choice.sql`, `0049_baseline_scan_scope.sql`, `0050_baseline_actual_cost.sql`, `0051_review_scans.sql`, `0052_domain_rules.sql`, `0053_personal_credentials_default.sql`, `0054_change_preview.sql`, `0055_model_settings.sql`, `0056_runbook_claim.sql`, `0057_jira_acceptance_criteria.sql`, `0058_suggestion_apply_reason.sql`, `0059_security_data.sql`, `0063_security_data_alerts.sql`, `0060_dependency_inventory.sql` (SD-1b; already applied in production, committed byte for byte as applied), `0064_dependency_read_claim.sql` (SD-1b; apply before deploying it) (0061 and 0062 are applied in production too), `0066_workspace_access.sql` (TA-2; check it afterwards with the read-only `docs/db/verify/0066_workspace_access.sql`), `0067_run_action_claims.sql` (TA-5), `0068_team_access_finish.sql` (TA-8: `team_members.selected_at`, `projects.deleting_at`).

> **`drizzle-kit push` does not create triggers.** `0033` (audit hash chain) and `0038` (override immutability) both install one, and a database brought up by push alone has the tables without them — every other check passes while the rows are silently mutable. Those two must be applied by hand.

| Table | Key columns |
|---|---|
| `repositories` | `id`, `user_id`, `name`, `provider` (`github`\|`azure-repos`), `url` (nullable — cleared when flagged), `default_branch`, `project_id` (**owning project — single source of truth for the binding (0020); resolve via `repositories WHERE project_id=…`**, plain int FK in SQL only), `needs_reconfiguration` bool, `needs_verification` bool (set on migration-cloned rows), `stack_profile` jsonb, `graph_json`/`graph_built_at`/`graph_node_count`, `graph_status` (`idle`→`queued`→`indexing`→`succeeded`\|`failed`\|`stale`; `queued` added 0048)/`graph_error`, `graph_started_at`/`graph_triggered_by` (**0047 — what makes `indexing` a CLAIM rather than a state; stale after 30 min so a lost callback cannot wedge a repository**), `setup_choice`/`setup_completed_at`/`setup_error` (0048 — the connect-time instruction, whether it was acted on, and why not), `created_at` |
| `projects` | `id`, `user_id`, `name`, `plm_provider` (`jira`\|`azure-devops`), `plm_project_key`, `plm_project_name`, `repository_id` (**@deprecated 0020 — no longer written; nullable; the binding lives on `repositories.project_id`**), `default_target`, `setup_choice` (0048 — the wizard's answer, kept as a DEFAULT because the wizard asks before a repository exists), `jira_ac_field_id`/`jira_ac_field_name` (0057 — the Jira custom field acceptance criteria are read from; optional; a CHECK holds the id to `customfield_<digits>` because it goes into the search URL), `last_synced_at`. **Unique (user_id, plm_provider, plm_project_key)** |
| `tasks` (= work items) | base task fields + `project_id` FK (cascade), `parent_id` self-FK (set null), `item_type` (`epic`/`story`/`task`/`bug`/`test_case`), `plm_url`, `plm_status`, `plm_updated_at`, `acceptance_criteria_source` (0057: `kandryn`\|`jira_field`\|`jira_description`, CHECKed; null = written before 0057 or by Azure DevOps sync, and read as "not from Jira"). Status: `open`/`in-progress`/`review`/`done`/`blocked`. Indexed on user_id, project_id, parent_id |
| `runs` | `id`, `user_id`, `project_id`, `work_item_id`, `repository_id` (**snapshot of the target repo taken at run creation (0020); `executeRun`/`commitFromSuggestion` read it via `getRunRepository`**, plain int FK in SQL), `status` — the full `RunStatus` union is `scheduled`/`queued`/`running`/**`awaiting_review`** (the confidence gate parked it, 0029)/**`held`** (Sequence Guard held a scheduled run, 0038)/`succeeded`/`failed`/`canceled`. **Both middle states were missing from this row until 2026-12-02** even though §9 describes them: each is deliberately NOT `running` so the dispatcher's stuck-run sweep cannot reap something waiting on a person. `trigger` (`manual`\|`scheduled`), `trigger_context`/`parent_run_id` (the Aegis remediation link, 0016), `run_by_user_id`, `approved_by_user_id`/`approved_at` (the gate decision), `refine_prompt`, `auto_commit`, `scheduled_at`/`started_at`/`finished_at`, `error`, `pr_url`, `commit_hash`, `committed_suggestion_id` (plain int, no FK — avoids a schema import cycle), `agent_key_source` (`own`\|`kandryn`, 0045 — **whose model credentials this run spent, stamped at creation from the run OWNER's preference; the source only, never a key**; null = created before the column), `context_manifest` jsonb (**what project context the run's prompts carried (0040) — identifiers, paths and counts only, never the pack text**), `event_seq` (the counter `run_events.seq` is claimed from, 0044), `stack_desc` (0013), `used_graph_context` (0011), `agent_failures` (0039), `review`/`review_status` (Veria, 0009), `security_scan`/`security_scan_status`/`security_gate` (Aegis, 0014), `runbook`/`runbook_status`/`runbook_target`/`runbook_url` (Narratia, 0015), `runbook_started_at` (0056, the time of the current runbook claim). Indexed on user_id, (status, scheduled_at). **The agent-result and counter columns are on `runs` itself, not on side tables** — this row named only a third of them before 2026-12-02 |
| `suggestions` | `id`, `run_id` FK, `agent` (`claude`/`openai`/`copilot`/`antigravity`), `explanation`, `language`, `score`, `recommendation`. **`code`/`file_path` @deprecated (0022) — nullable, no longer written; the change set lives in `suggestion_files`**. `preview` jsonb + `preview_status` (`not_applicable`\|`preparing`\|`ready`\|`partial`\|`failed`; **null = written before 0054, and the card then renders nothing**) — the change preview (PV-1, 0054): **which KINDS of change this suggestion contains, as paths, file operations and rule ids only, never file content**, the same rule `runs.context_manifest` and `run_events.data` follow. **One exception, the ui kind's `detail` (screen mockup step, no new column):** `styleChanges` (selector, property, value before and after, from postcss, capped 5 files × 40 changes) and `mockup` (status `none`\|`drawing`\|`ready`\|`failed`\|`too_large`, `requestedAt`/`completedAt`, `screens` with before/after body HTML, a `state` (`new`\|`changed`\|`removed`, decided by the server from the file ops through `shared/types/screenState.ts`, never by the model; a delete+create pair with the same name, or the same folder and extension, is one `changed` screen with `fromPath`), `after` null exactly when removed (the drawing is in `before`, read from the repository only when its sha equals the stored `source_blob_sha`), and an optional per-state `heightPx` (the drawing's height at 1024 wide, clamped 160 to 2400 by `clampHeightHint` in `shared/types/changePreview.ts`; absent = the 720 default) (After may carry the one extra attribute `data-changed` on changed elements, which the gates allow and strip from Before; the frame head, not the model, styles it), `notDrawn`, `contextFiles`, `failure {code}`, `outdated` (set after a commit re-applied an edit onto newer code)). The drawing is model output, capped 120,000 chars per state and 300,000 per record, and is **untrusted: it is rendered only inside the empty-sandbox frame (§10), never in our own page**. `drawing` is claimed by one conditional jsonb UPDATE (`mockupService.claimMockupSql`), reclaimable after 3 minutes. **The behavior kind's `detail.table`** (behavior table step, also no new column): status `none`\|`preparing`\|`ready`\|`failed`\|`too_large`, `criteria` `{n, text, truncated?}` (the numbered AC a row cites), `rows` `{scenario, before{value, basis, note?}, after{…}, criterion, files}` (six, or one per criterion when there are more, capped at 20 (`rowLimit`); a trim keeps the first row per criterion first and is counted in `dropped.overCap`; 240/80/200 chars), `uncovered`, `assumptions` (10), a row citing only created files has its before forced to unknown with `newInChange` (the model is told there is no before, and `checkBehaviorRows` now enforces it), `outdated` as for the mockup, **`concerns`** `{text, files, severity: check|likely}` (5, 240 chars, likely first; `likely` only when the given code clearly shows the change will not build or breaks a behavior a user relies on, everything else `check`; developer observations kept out of the rows, added after run 50, absent on older tables), `filesRead`, `notRead {path, reason}`, `failure {code}`. A value's basis is `expected` or `unknown` (value null, with a note); `observed` is in the type and **never written**, because nothing is run. `preparing` uses the same claim, through `preview/detailClaim.ts`, which both steps now share |
| `suggestion_files` | `id`, `suggestion_id` FK (cascade), `seq`, `op` (`create`/`edit`/`delete`), `file_path`, `content` (resolved content for create/edit), `hunks` jsonb (edit search/replace pairs, 0023), `source_blob_sha` (source read at generation, for staleness, 0023), `diff` jsonb (structured server-computed diff, 0024), `resolved`, `apply_status` (`pending`/`applied`/`failed`), `apply_error`, `lines_added`, `lines_removed` (0022), `apply_reason` (0058: `no_match`\|`multiple_matches`\|`overlap`\|`missing_file`\|`create_exists`\|`repair_failed`\|`other`, CHECKed; null = applied, or written before 0058) and `apply_detail` jsonb (0058: `hunkIndex`, `hunkCount`, `repairAttempted`, `repairOutcome` `fixed`\|`no_reply`\|`still_no_match`\|`declined`\|`cut_off`\|`error`, `contextTruncated`, `deleteMissing`, and for the path repair `repairKind` (`hunk`\|`path`), `originalPath`, `chosenPath`, `pathCandidates`, with the outcomes `none_fits`/`not_a_candidate` added; set on an applied file only when a repair ran or a delete found nothing). **After a path repair `file_path` is the chosen real path**, and `originalPath` is what the agent sent. **The reason is the key, never `apply_error`'s wording**, which stays as text for the attempted edit. **Unique (suggestion_id, seq)**. Generation emits one file. Read via `loadSuggestionFiles`/`suggestionPrimaryFile` (`services/suggestionFiles.ts`) |
| `teams` / `team_members` / `team_invites` / `team_integrations` | multi-tenancy (0017). `teams.audit_retention_days` (0031), `teams.sequence_policy` (`off`\|`warn`\|`admin_override_only`, 0038), **`teams.agent_key_source`** (`kandryn`\|`workspace_keys`, 0046; null = the default `workspace_keys`) and **`teams.allow_personal_credentials`** (0046; **not null, default false**, but every workspace that existed before 0046 was backfilled `true` so nothing broke) |
| `audit_log` | immutable action trail (0018) + tamper-evident per-team hash chain `prev_hash`/`row_hash`, set by a DB trigger (0033). Writes are **fire-and-forget, never awaited** |
| `change_plans` / `change_plan_files` | the pre-generation plan (0025): `candidate_files` jsonb, `retrieval_mode`, `confidence_score`/`confidence_signals` (0029), `notes` (records context truncation) |
| `aegis_overrides` | immutable record of a cleared security gate (0034) — frozen findings, mandatory reason, `same_actor` |
| `baseline_scans` | whole-codebase security scan via Anthropic Message Batches (0035–0037). `path_prefix` (0049 — the folder it was limited to, so two scans of one repository are comparable); `actual_cost_usd`/`input_tokens`/`output_tokens` (0050 — the tokens are the provider's facts, the cost is those tokens through the one rate table in `baselineScanCore`, so an old scan can be re-priced) |
| `review_scans` / `review_findings` | whole-codebase **code review** (0051). Its own tables, not a `kind` column: a different prompt, eight review categories rather than ten OWASP classes, three severities with **no `critical`**, and a different reader. Shares only the batch machinery (`mapWithConcurrency`, `loadTarget`, `submitWithRetentionFallback`, exported from `baselineScanService`). `file_paths` frozen at submit, `path_prefix`, spend columns, and the same mandatory-reason CHECK on a dismissal |
| `work_item_links` | dependency edges (0038). `link_type` `blocks`\|`parent`\|`relates`, `source` `tracker`\|`inferred`\|`manual`. Only `blocks`/`tracker` is written today; `source` is in the unique key so a human-confirmed edge can coexist with the tracker's |
| `sequence_checks` | snapshot of a run-order check as **shown to a user** (0038) — findings, facts, `fingerprint` (staleness), cached `impact`, 15-min expiry |
| `sequence_overrides` | **immutable** decision record (0038). A DB trigger blocks every UPDATE except the four `ON DELETE SET NULL` FKs, so deleting a run leaves the record standing. `record_hash` excludes those FKs for that reason |
| `integration_configs` | composite PK (`user_id`, `key`), `value` — **encrypted at rest** via `configCrypto.ts` (AES-256-GCM) when `CONFIG_ENCRYPTION_KEY` is set. **Never log** |
| `knowledge_sources` | an uploaded project document (0041): `doc_type` (`architecture`\|`requirements`\|`design`\|`other`), `title`, `file_name`, `mime_type`, `size_bytes`, `storage_path`, `content_hash`, `status` (`pending`→`parsing`→`ready`\|`failed`), `error`, `chunk_count`, `parsed_at`. **Partial unique (project_id, content_hash) WHERE content_hash IS NOT NULL** — one upload of the same bytes per project. **Document text never lives here** |
| `knowledge_chunks` | a retrievable passage (0041) — the **only** place document text lives. `source_id` FK (cascade), `user_id`/`project_id` **denormalised so retrieval filters both without a join**, `seq`, `heading` (path, e.g. "Architecture > Billing"), `page` (pdf), `text`, `tsv` **stored generated tsvector + GIN index**. Unique (source_id, seq) |
| `ui_style_profiles` | how a project's UI is already styled (0042) — **one row per project** (`UNIQUE (project_id)`). `status` (`pending`→`extracting`→`ready`\|`not_applicable`\|`failed`), `stale`, `enabled`, `revision`, `ui_root`/`ui_root_options`, `source_ref` (HEAD at extraction), `framework`/`tokens`/`components`/`conventions`/`exemplars`/`warnings` jsonb, `claimed_at` (the claim three callers race for). **Extracted by static parsing only — no repository code is ever executed, and no file CONTENT is stored**, only validated values with evidence (file, line) |
| `jira_installations` | a Jira site with the Forge app installed (0043). `installation_id` (**unique**), `cloud_id`, `site_url` (from the token's signed `context.siteUrl`, normalized), `environment`, `status` (`active`\|`disabled`), `installed_at`/`last_seen_at`. Created on the first verified call, so a missed install event is not a broken install |
| `jira_account_links` | which Jira user is which Kandryn user (0043). `installation_id` FK, `atlassian_account_id` (**the token's `principal` claim** — Atlassian does not document it as the account id, so it is an opaque bounded string), `user_id` (Clerk), `revoked_at`. **Partial unique (installation_id, atlassian_account_id) WHERE revoked_at IS NULL** — revoked rows stay for audit, and a second active link raises 23505 → 409 |
| `jira_link_codes` | the typed linking codes (0043). **`code_hash` only — the code itself is never stored**; `installation_id`, `atlassian_account_id`, `expires_at` (10 min), `used_at`, `failed_attempts` (dead at 5) |
| `jira_site_map` | `cloud_id` → normalized `site_url` (0043), fed from the signed token claim. A cache for display and normalization, never a substitute for the token |
| `run_events` | the live run timeline (0044) — one row per structured step an agent took, for the live feed and the replayable record. `run_id` FK (cascade), `user_id`/`project_id` **denormalised so a read filters without a join, mirroring `runs`; there is deliberately no `team_id`** (runs has none; team visibility derives from `projects.team_id`), `seq` bigint (**the cursor — claimed from `runs.event_seq` inside the insert's own transaction**), `agent`/`type`/`status` (text + DB CHECK), `summary` (≤160, template-built), `data` jsonb (**allowlisted keys per type**), `duration_ms`. Unique (run_id, seq). Insert-only. **No hash-chain trigger** — `audit_log`'s (0033) serializes on the team's chain head, which is wrong for ~80 rows per run |
| `domain_extractions` / `domain_rules` / `domain_rule_evidence` | what a project MEANS, with a review gate (0052; written by PR 2b). One extraction = **one model call over one bundle** of the project's sources, not a request per file: a domain rule can live in an epic, a status enum and a validator at once, so per-file requests would return shallow observations and leave deduplication as a second model problem. An extractor may write **`proposed` and nothing else**, enforced in the service and by the CHECK that a `confirmed` row names its reviewer. Evidence is **identifiers only, taken from the bundle the server built, never from the reply**, and there is deliberately no `quote` column. `fingerprint` is hash(project, kind, normalised statement) and is what stops a rejected rule returning as new because the model reworded it |
| `model_settings` / `model_change_log` / `model_provider_state` | **Platform tables (0055), not tenant tables**: no user, team or project id, read and written only by `modelSettings.ts`, `modelUpdate.ts` and the CRON_SECRET-guarded internal routes, never behind `requireAuth`, which is why they are the one exception to "every query filters by userId". `model_settings`: one row per purpose (`purpose` text PK), `provider`, `model_id`, `fallback_ids` jsonb (ordered), `family` (the tier an update stays in), `auto_update`, `status` (`ok`\|`missing`\|`failing`\|`unchecked`), `last_checked_at` (**NULL = due now**), `updated_at`, `updated_by` (`system`\|`admin`\|`seed`). `model_change_log`: append-only `from_model`/`to_model`/`reason`/`actor`/`detail`. `model_provider_state`: `listed_ids` (the provider's last list, what a pin is checked against), `listed_at`, `claimed_at` (the job's claim). Seeded by the job's first run, not the migration |
| `security_*` (seven tables) | **Platform tables (0059, 0063), like 0055's**: Kandryn's own copy of public vulnerability data, with no user, team or project id. `security_advisories` + `security_advisory_packages` (npm, NuGet, Maven, PyPI and Go only, a CHECK), `security_kev`, `security_epss` (only CVE ids found in an advisory alias or the exploited list), `security_lifecycle`, `security_data_state` (one row per source: `cursor`, `record_count`, `last_success_at` (what "data as of" reads), `last_error_code` (a failureCopy code, never raw text), `claimed_at`, and from 0063 `consecutive_failures`/`alerted_at`) and `security_data_change_log`. **Nothing reads it yet (SD-1a)** |
| `dependency_snapshots` / `repository_dependencies` / `dependency_alerts` | **Tenant tables (0060, SD-1b)**. Rows carry the repository's `user_id` (the creator's, as `tasks.user_id` does since TA-4) and every query filters by it; who may read them is the repository's project (TA-1), decided in the route. What one read of a repository's default branch found: a snapshot (`status` `reading`\|`ready`\|`partial`\|`failed`, `source_ref`, `manifests` jsonb with one `{path, kind, ecosystem, parsed, entries, reason}` per file, `error_code` a failureCopy code) and its rows (`ecosystem`, `name`, `version`, **`version_exact` false for any range: a version is never guessed**, `direct`, `manifest_path`). **A file that could not be read or parsed makes the snapshot `partial`, never empty and `ready`.** Latest 3 kept. `repositories.dependencies_requested_at`/`dependencies_claimed_at` (0064) are the request and the claim (stale after 10 min; the dispatcher's claim also requires the repository to still be due, so two ticks never read one twice). Read by dispatcher step 8b (`dependencyInventoryService`), never in a request, with the **project's own repository connection** through `resolveProjectCredential` (a shared project without a workspace connection fails as `workspace_repository_missing`, never falls back to a person's token), and never for a project being deleted (TA-8); parsers in `services/dependencies/` are pure and never execute anything; `.env*` is never requested. Runtime and framework versions go on `stack_profile.versions` (optional, no SQL). `dependency_alerts` is unused until SD-1c |
| `waitlist` | marketing signups |

### Config keys (`configService.ts → CONFIG_KEYS`)
`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GEMINI_API_KEY`, `GITHUB_COPILOT_TOKEN`, `GITHUB_TOKEN`, `AZURE_REPOS_ORG`, `AZURE_REPOS_TOKEN`, `AZURE_DEVOPS_ORG`, `AZURE_DEVOPS_PROJECT`, `AZURE_DEVOPS_PAT`, `JIRA_DOMAIN`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, `CONFLUENCE_DOMAIN`, `CONFLUENCE_EMAIL`, `CONFLUENCE_API_TOKEN`, `CONFLUENCE_SPACE_KEY`, `NOTION_API_TOKEN`, `NOTION_PARENT_PAGE`, **`AEGIS_JIRA_ISSUE_TYPE`** (the Jira issue type Aegis files a finding as; missing from this list until 2026-12-02), `AGENT_KEY_SOURCE` (**not a credential** — the person's own preference, `own`\|`workspace`; the retired `kandryn` value reads as `workspace`). **Ownership split (0046): admins own workspace credentials and policy, users own identity only.** `TEAM_CONFIG_KEYS` (`routes/teams.ts`) holds **18 keys** (re-read 2026-12-15; this file said 15): `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GITHUB_TOKEN`, `AZURE_REPOS_ORG`, `AZURE_REPOS_TOKEN`, `AZURE_DEVOPS_ORG`, `AZURE_DEVOPS_PROJECT`, `AZURE_DEVOPS_PAT`, `JIRA_DOMAIN`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, `CONFLUENCE_DOMAIN`, `CONFLUENCE_EMAIL`, `CONFLUENCE_API_TOKEN`, `CONFLUENCE_SPACE_KEY`, `NOTION_API_TOKEN`, `NOTION_PARENT_PAGE`, `AEGIS_JIRA_ISSUE_TYPE`. In other words **every credential a workspace could own is ownable by the workspace**; what is NOT in the list is `AGENT_KEY_SOURCE` (a personal preference) and the Gemini/Copilot keys (Notion IS in it, which this file used to deny). **The note that these stay personal is gone**; a personal copy is an override the workspace permits, not the only home. The Zod schema for `PUT/PATCH /api/config` is auto-built from this array.

---

## 7. Functional flows (the product lifecycle)

The end-to-end user journey, mapped to the code paths:

1. **Connect** — in **Settings**, save per-user credentials (Anthropic, GitHub PAT, Jira or ADO). Connect a **repository** (stack auto-detected).
2. **Create a project** (`/projects/new`) — 3-step wizard binds one **PLM project** + one **repository**. Create validates both bindings live and rejects a duplicate PLM binding with a friendly 409.
3. **Sync** (`POST /projects/:id/sync`) — pulls the epic→story→task hierarchy from Jira/ADO into `tasks`, matched on `(project_id, external_id)`, unique since 0066 (`tasks_project_external_uq`, partial on both being non-null); resolves parents; cancels pending runs on items that closed upstream.
4. **Author work** — **New item** (local or pushed to the PLM) and **Break down** an epic/story into AI-proposed children you edit/approve.
5. **Run** — from a work item, **Run now** (inline) or **Schedule**. The **run-order check** (0038) runs first: clear items start with no dialog, out-of-order ones open the Sequence dialog and need an explicit, recorded override. `runService.executeRun` fetches Git context, runs Claude + OpenAI, ranks with the SynthesisEngine, and persists suggestions. Scheduled runs are claimed by the cron dispatcher.
6. **Commit** — commit the chosen suggestion → branch `task/<id>` → PR `[Kandryn] <title>`; the item moves to **review**; `committed_suggestion_id` is recorded.
7. **Test** — generate Given/When/Then cases + a runnable script, commit the script onto the **same PR**, and push selected cases back to the PLM (mirrored locally as `test_case`).

---

## 8. API endpoints

Public (mounted **before** `requireAuth`): `POST /api/waitlist`, `POST /api/contact`, and the cron dispatcher. Everything else requires `requireAuth`.

- **Repositories:** `GET/POST /api/repositories`, `GET/PATCH/DELETE /api/repositories/:id`, `GET /api/repositories/:repoId/stack`. **Graphify:** `GET /api/repositories/:repoId/graph` (status: `built`/`builtAt`/`nodeCount`/`stale`), `POST /api/repositories/:repoId/graph` (upload graph.json), `POST /api/repositories/:repoId/graph/rebuild` (re-index via the microservice; `202`, `503` when unconfigured, **`409` while one is already pending, and `canAdminister` rather than owner-only since 0047**). **Connect-time setup (0048):** `POST /api/repositories/estimate` prices a scan from a URL, before any repository row exists. **Code review (0051):** `GET /api/repositories/:repoId/review/estimate`, `POST /api/repositories/:repoId/review`, `GET /api/repositories/:repoId/review`, `GET /api/review-scans/:id`, `POST /api/review-findings/:id/acknowledge` (a reason is mandatory, in the route and in a DB CHECK).
- **Projects:** `GET /api/projects` (with counts), `POST /api/projects`, `GET/PATCH/DELETE /api/projects/:id`, `POST /api/projects/backfill`, `GET /api/plm/:provider/projects`, `GET /api/projects/:id/jira-fields` (0057: the site's custom text and list fields from Jira's `GET /rest/api/3/field`, which needs no Jira admin, plus the current choice; owner or `canAdminister`, like PATCH, which takes `jiraAcField: {id,name}|null`; Jira's text never reaches the response), `POST /api/projects/:id/sync`, `GET /api/projects/:id/work-items`, `POST /api/projects/:id/work-items` (`pushToPlm`).
- **Work items:** `PATCH /api/work-items/:id` (local edit; `done` propagates via `closeTask`), `POST /api/work-items/:id/breakdown` (proposals, not saved), `POST /api/work-items/:id/push-to-plm` (promote a local-only item into Jira/ADO → records externalId/source/plmUrl; `409` if already linked).
- **Runs:** `POST /api/work-items/:id/runs` (**always `202` with the run row** since 0044 PR3 — a manual run is created `queued` and started by a separate `POST /api/runs/:id/execute` the client fires **without awaiting**, so it can open the timeline while the run is in flight; it used to `await executeRun` here and answer `201` with the finished run. `scheduledAt` future ≤30d → the dispatcher starts it; ≤20 pending/user). **`POST /api/runs/:id/execute`** — **owner-only** (narrower than the read rule: starting work on someone else's run is not a team action), claims with a conditional `UPDATE … WHERE status='queued'` so a double-click or a retry gives one execution and one `202`, then runs inline and answers `{run,suggestions}`. It passes **`reusePlan` when `approved_by_user_id` is set**, so the same endpoint resumes an approved parked plan without re-planning or re-entering the gate. **`GET /api/runs/:id/events?since_seq=&limit=`** — the timeline (0044); `since_seq` exclusive, `limit` ≤500 (default 200), `hasMore` from a +1 read, and the page carries `runStatus`/`startedAt`/`finishedAt` so a poller can stop without a second request. Authorized exactly like `GET /runs/:id` (owner, or a team member of a team project, else **403**). **Gated by Sequence Guard (0038):** an out-of-order item is refused `409 SEQUENCE_CHECK_REQUIRED` / `403 OVERRIDE_NOT_PERMITTED` / `409 SEQUENCE_STALE`, each carrying a freshly recomputed `check`; an optional `sequence` block overrides, and the run + decision row are written in **one transaction**, `GET /api/runs?projectId=&status=&limit=`, `GET /api/runs/:id`, `POST /api/runs/:id/cancel`, `POST /api/runs/:id/commit`, `POST /api/runs/:id/review` (Veria; a conditional claim (`postCommitClaim.claimReviewSql`) so two requests make one call, the claim time held in `runs.review` jsonb while running and reclaimable after 5 minutes; a lost claim is `202`), `POST /api/runs/:id/security` (Aegis; body `{again?: boolean}`, SEC-1: the same conditional claim (`postCommitClaim.claimSecuritySql`), its time merged into `runs.security_scan` as `claimedAt`, reclaimable after 5 minutes; a lost claim is `202`, a finished scan is served unless `again`, and `again` on a gate an admin overrode or a critical or high finding blocks is refused `409` (`scan_again_overridden`/`scan_again_blocked` in failureCopy; one rule, `scanAgainRefusal`, for the route, the claim SQL and the button)), `POST /api/runs/:id/runbook` (Narratia; body `{target: markdown|confluence|notion}`; the same conditional claim as Veria's, its time in `runs.runbook_started_at` (0056), reclaimable after 5 minutes; a lost claim is `202`). **Confidence gate (Phase 4):** `POST /api/runs/:id/plan/approve` (generate the parked plan as-is), `POST /api/runs/:id/plan/reject` (run → `canceled`, no suggestions); edit-then-approve reuses `POST /api/runs/:id/plan/revise`. **Approve and revise start the work themselves, in the same request** (RUN SAFETY 2, 2026-12-16): each records its decision (conditional on `awaiting_review`), leaves the run `queued`, then claims it with the same conditional `UPDATE … WHERE status='queued'` as `/execute` and runs it inline, answering `200` once it has finished, or `202` when another request (a second approval, a late browser start) claimed it first and nothing was started. `POST /api/runs/:id/execute` and **`POST /api/runs/:id/plan/regenerate`** stay for older browsers and answer `202` without starting anything once the decision's own request has the run. Until 2026-12-16 the client fired those after the decision, so a closed tab left the run to the 10-minute release. They used to call `void executeRun(…)` / `void regenerateFromPlan(…)` after the response, which does not survive on serverless — see §9.
- **Sequence Guard (0038):** `POST /api/work-items/:id/sequence-check` → `SequenceCheck`; `POST .../sequence-check/:checkId/impact` → `ImpactAnalysis`; `POST .../sequence-check/:checkId/event` (`heeded`\|`canceled`, 204). `GET /api/projects/:id/run-order` (waves + `waitsOn` per item). `GET|PUT /api/team/sequence-policy` (PUT admin-only). Admin reads: `GET /api/sequence-overrides`, `/:id`, `/export.csv`.
- **Project knowledge (0041):** `GET /api/projects/:id/knowledge` (sources only, never chunk text; also returns `storageConfigured` + `canUpload`), `POST /api/projects/:id/knowledge/uploads` (→ `{sourceId, uploadUrl, expiresIn}`; validation then access then capability, so a bad file is `400` and an unconfigured deploy `503`), `POST .../uploads/:sourceId/complete` (download, **magic-byte type check**, sha256, parse+chunk inline; duplicate → `409`), `PATCH /api/projects/:id/knowledge/:sourceId` (title and/or docType; at least one), `DELETE /api/projects/:id/knowledge/:sourceId`. **Replace a file** by passing `replaceSourceId` to `uploads` *and* to `complete`: the new source is indexed first and the old one deleted only once the new one is `ready`, so a failed replace leaves the original untouched; a replace does not consume a second slot against the 25-document cap. **Storage failures are classified**: `503 STORAGE_BUCKET_MISSING` (names the bucket + `KNOWLEDGE_BUCKET`), `503 STORAGE_AUTH`, `502 STORAGE_ERROR` — the key and project URL never appear in a response or a log. Read uses the *list* rule (owner or team member of a team-visible project); **write uses `canAdminister`**; anything out of scope is `404`, never `403`.
- **UI style (0042):** `GET /api/projects/:id/ui-style` (profile, or `{status:'none'}`), `POST /api/projects/:id/ui-style/extract` (atomic claim then extract inline; `202` + the current row when another caller holds a claim under 5 min), `PATCH /api/projects/:id/ui-style` (`enabled`, `uiRoot` — must be one of `ui_root_options`; a new root re-queues the extraction). Read uses the *list* rule; write uses `canAdminister` (**403** when the project is visible but not the caller's to change, unlike Knowledge's 404-everything).
- **Jira app (Forge, 0043) — `/api/ext/*` uses `forgeAuth`, NOT `requireAuth`:** `POST /api/ext/jira/v1/link/start` (mints a typed code; returns `pageUrl` with **no code in it**), `GET /api/ext/jira/v1/issue?key=&issueId=` (→ `not_linked` \| `not_in_kandryn` \| `ready`; `issueId` is validated but unused — see §9), `POST /api/ext/jira/v1/lifecycle/uninstalled` (the `preUninstall` endpoint; idempotent, 204). Mounted **before `requireAuth`** with the public routes, because the caller is Atlassian with a signed Forge token, not a browser with a Clerk session. Kandryn-side, under normal `requireAuth`: `POST /api/integrations/jira/link/complete` (body `{code}`), `GET /api/integrations/jira/links`, `DELETE /api/integrations/jira/links/:id` (404 for a non-owner, never 403).
- **Domain extraction (0052, PR 2b):** `POST /api/projects/:id/domain/extract` — `202` with the queued row; dispatcher step 9 does the work. `canAdminister` to start, `404` (never `403`) for a project the caller cannot read, `409` while one is already queued or extracting. **There is deliberately no read endpoint and no rule listing**: the review queue is PR 2c, and handing out `proposed` statements before anything can mark them confirmed invites a caller to treat them as settled.
- **Dependency inventory (0060, SD-1b):** `POST /api/repositories/:repoId/dependencies/read` (class `admin`: an admin of the repository's project's workspace, via `requireRepositoryAdmin`, a member `403 admin_only`; `202` queued, the read happens in dispatcher step 8b, never inline; `400 dependency_repository_no_url` without a URL) and `GET /api/repositories/:repoId/dependencies` (status, commit, read time, counts per ecosystem with exact and direct, and each manifest's outcome; **no package list**, no user id; class `project-read` via `repositoryAccess`, and an admin reading a missing-connection failure gets the `_admin` wording). Anyone who cannot read the project gets `404` on both, never `403`.
- **Tests:** `POST /api/work-items/:id/tests/generate`, `.../tests/commit-script` (same branch/PR), `.../tests/push`.
- **Legacy task flow (closed since TA-8, still mounted):** every write refuses `410 legacy_task_flow_retired` (`services/legacyTasks.ts`): `POST /api/tasks`, `PATCH|DELETE /api/tasks/:id` (after the checks they had, so whoever was refused before still is), `POST /api/tasks/:taskId/suggestions`, `.../commit`, `.../complete`, and `POST /api/projects/backfill`. `GET /api/tasks` and `GET /api/tasks/:id` read only the caller's own tasks with **no project**.
- **Internal (cron):** `GET|POST /api/internal/dispatch-runs` — `CRON_SECRET` bearer-guarded, before `requireAuth`. **`GET /api/internal/model-settings`** (0055, same bearer, no UI): every `model_settings` row, each provider's `listed_at`/count/claim, and the last 50 `model_change_log` rows.
- **Agent credentials source ("Use Kandryn Agents"):** `GET /api/config/agents` → `{source, platformAvailable, entitled}` (**no key material, no env var name**), `PUT /api/config/agents` body `{source}`. Its own pair rather than a key on `/api/config`, because this one setting needs validation, an availability check, a refusal and its own audit action. The server **refuses `kandryn`** when the platform keys are absent or the account is not entitled, so a client ignoring `platformAvailable` cannot park a user in a mode the deployment cannot serve.
- **Config/stats/health:** `GET /api/config`, `PUT|PATCH /api/config`, `DELETE /api/config/:key`, `GET|POST /api/config/test/:integration` (**both verbs exist**), `POST /api/auth/github-sync`, **`GET /api/stats/dashboard`** — note the order: this file said `/api/dashboard/stats` until 2026-12-02 and no such route exists — plus `GET /api/stats/tasks-by-status`, `/api/stats/tasks-by-source`, `/api/stats/recent-activity`, and `GET /api/health` and `GET /api/healthz`.

**Six route families this section never documented.** They are real, mounted and in use; the list above was written feature by feature and nobody swept the router afterwards. The server declares **167 routes** in `routes/` (counted 2026-12-16 after TA-8; this file said 146, then 161, then 163), every one classified in `routes/routeAccess.ts`.

- **Reports (`routes/reports.ts`), ~20 endpoints, the largest undocumented surface.** Manager reads: `GET /api/reports/summary`, `/executive`, `/throughput`, `/time-to-pr`, `/agent-win`, `/coherence`, `/plan-acceptance`, `/planning-cost`, `/confidence-distribution`, `/retrieval-attribution`, `/security-posture`. Admin reads under `/api/reports/admin/`: `access-changes`, `aegis-failures`, `aegis-overrides`, `baseline-scans`, `config-audit`, `failed-by-stage`, `parked-runs`, `repo-health`.
- **Teams (`routes/teams.ts`):** `GET /api/teams/me`, `POST /api/teams`, `POST /api/teams/bootstrap`, `GET/PATCH/PUT /api/teams/:teamId/settings`, `GET /api/teams/:teamId/members`, `PATCH|DELETE /api/teams/:teamId/members/:userId`, `GET|POST /api/teams/:teamId/invites`, `DELETE /api/teams/:teamId/invites/:inviteId`, `GET|POST /api/teams/:teamId/integrations`, and `POST /api/invites/accept`.
- **Audit (`routes/audit.ts`):** `GET /api/audit` and `/api/audit/export.csv` (the workspace log, admin), `GET /api/audit/mine` and `/api/audit/mine/export.csv` (TA-8: the rows about the caller's own personal projects, anyone), `/api/audit/actions`, `/api/audit/verify` (the hash-chain check from 0033, admin, the whole chain).
- **Baseline security scan (`routes/baseline.ts`):** `GET /api/repositories/:repoId/baseline`, `GET /api/repositories/:repoId/baseline/estimate`, `POST /api/repositories/:repoId/baseline`, `GET /api/baseline-scans/:id`, `POST /api/baseline-scans/:id/push`, `POST /api/baseline-findings/:id/acknowledge`. The code-review family (0051) was documented; its security twin was not.
- **Screen mockup:** `POST /api/runs/:runId/suggestions/:suggestionId/screen-mockup` (body `{redraw?}`). **Owner-only** to draw (it spends the run owner's key, via `resolveModelKey`; no key is `424` with `noModelKeyMessage`); reading the result is `GET /api/runs/:id`, under its rule. `200` with a stored or just-drawn result, `202` while another request holds the drawing, `409` when the suggestion has no drawable screen, and **`409` with `mockup_not_applicable` copy when the suggestion did not apply** (checked first, before any stored drawing is served: a failed edit is stored with empty content and no diff, so there is nothing to draw). A screen whose changed file is empty (`no_source`) or is an edit whose before cannot be rebuilt (`no_before`, never sent as new) goes to `notDrawn` before the call; if none is left the record is `failed` with `mockup_no_source` and no call is made. After the safety checks, a state with no visible text and no element given both a width and a height is empty (`isEmptyDrawing`): an empty After fails the drawing as `mockup_empty`, an empty Before on an edit is dropped to null. Entitlement hook `canDrawScreenMockup` (true for everyone). The draw is awaited inside the request, never `void`, and the call and its one retry share a 170 s budget (`MOCKUP_CALL_TIMEOUT_MS`; no retry with under 20 s left), under the 3-minute stale window. A profile that is not `ready` or is turned off counts as no profile (`usableProfile`), so the drawing uses neutral styling.
- **Behavior table:** `POST /api/runs/:runId/suggestions/:suggestionId/behavior-table` (body `{redo?}`). The mockup route's shape: **owner-only** to prepare (the run owner's key via `resolveModelKey`, `424` without one), read through `GET /api/runs/:id`, `200` ready, `202` while another request holds `preparing`, **`409 behavior_not_applicable`** when the suggestion did not apply and **`409 behavior_no_kind`** when it has no behavior kind (both before any claim or call). Entitlement `canPrepareBehaviorTable`. One call (`getModel("behavior_table")`) over the work item's title and numbered AC (`splitCriteria`), up to 6 behavior files and 120,000 chars, largest change first, before rebuilt from the stored diff (after only, and the agent told, when it cannot be), plus any stored test cases as reference. One retry on a format failure inside a shared 170 s budget. `GET /runs/:id`'s `workItem` gained `hasAcceptanceCriteria`.
- **More on runs:** `GET /api/runs/:id/tree`, `POST /api/runs/:id/security/override` and `GET /api/runs/:id/security/overrides` (the audited gate clearance, 0034), `POST /api/runs/:id/remediation-draft`.
- **More internal and repositories:** `POST /api/repositories/:id/verify`; `GET|POST /api/internal/audit-cleanup` (**the second cron**), `GET|POST /api/internal/encrypt-configs`, `POST /api/internal/graphify-callback`.

---

## 9. Server architecture

```
artifacts/api-server/src/
  app.ts             Express setup: clerk middleware, routes, error handler, rate limit
  index.ts           Local entry; Vercel uses api/index.js → dist/serverless.mjs
  lib/env.ts         Startup env validation      lib/logger.ts  pino singleton
  middlewares/       requireAuth.ts, team.ts (attachTeam + requireAdmin), clerkProxyMiddleware.ts,
                     forgeAuth.ts (Forge invocation tokens — the Jira app's only gate)
  routes/            index.ts (mounts: public before requireAuth, then attachTeam, rest after).
                     All 26: repositories, projects, runs, sequence, workItems, knowledge,
                     tests, baseline, review, domain, uiStyle, dependencies, extJira, integrationsJira,
                     teams, reports, audit, tasks, taskActions, stats, config,
                     waitlist, contact, internal, health
  services/
    configService    per-user credential store (+ configCrypto: AES-256-GCM at rest)
    modelKey         THE one place a model credential is chosen (own vs platform);
                     nothing else reads ANTHROPIC_API_KEY/OPENAI_API_KEY
    modelSettings    getModel(purpose): THE one way a call learns its model id (0055)
    modelUpdate      the scheduled model check, dispatcher step 10, and the ONLY writer
                     of model_settings.model_id (+ modelUpdateCore pure, modelSmoke)
    gitService       GitHub (Octokit) + Azure Repos; branch/commit/PR; commitChanges(baseSha), branchHeadSha
    repoResolver     getProjectRepository / getRunRepository (0020 binding)
    aiService        AIOrchestrator + SynthesisEngine + generateBreakdown + generateTests (+ AIFormatError)
    patchService     search/replace hunk application (strict: exact, once, no fuzzy)
    diffService      server-side structured diffs    commitResolver  staleness re-check before commit
    planningService  runPlanning + candidate retrieval + assemblePlanContext
    confidenceScore  pure scoring core  ·  confidence  db-backed signals
    contextPack      pure project-context pack compiler  ·  contextService  loadAncestors + per-run pack
    runEventCore     pure: the per-type data allowlist, the field kinds, the summary templates
                     runEvents  the per-run emitter (buffered, fire-and-forget, writer
                     injectable) + dbWriter (claims seq from runs.event_seq and inserts in
                     ONE transaction)
    documentParser   pure: magic-byte sniff, private-key refusal, md/txt/csv/pdf/docx chunking
    knowledgeStorage private Supabase bucket: signed upload URLs, download, delete (no-op unless configured)
    knowledgeRetrieval  websearch_to_tsquery + ts_rank_cd over knowledge_chunks
    uiStyle/         pure extractors: cssTokens (postcss), tailwind (@babel/parser, NEVER executed),
                     manifest, components, validate; styleGuide = the prompt block, the
                     injection rule and the staleness predicate (PR-B)
                     uiStyleService  claim + extract + dispatch + loadProfileForRun
    jiraExt/         the Jira app's backend (0043): codes (pure: alphabet, normalize,
                     hash), entitlement (canUseJiraApp — the one gating hook),
                     installations (registry, retention, limiter), linking,
                     issueView (the panel's read model)
    coherence/       static cross-file coherence check
    plmService       closeTask across ADO + Jira
    plmProjects      list/validate PLM projects; normalizeJiraDomain(); PlmError
    plmWrite         create PLM work items + test cases (Jira/ADO)
    plmItemType      db-free type mapping (test-case label handling)
    plmLinks         db-free parsing of Jira issuelinks / ADO relations (0038)
    syncService      project-scoped PLM hierarchy sync → tasks (+ reconcileTrackerLinks)
    runService       executeRun() + commitFromSuggestion() + approvePlan/rejectPlan (+ RunError)
    veriaService     post-commit review      aegisService / aegisPlmService / aegisOverrideService
    baselineScanService (+ baselineScanCore)  whole-codebase scan via Message Batches
    narratiaService / narratiaPushService     runbooks → markdown/Confluence/Notion
    graphifyService  knowledge-graph indexing (+ graphUsability)
    securityStatus   db-free commit-status publishing (GitHub/ADO)
    pullRequestState db-free live PR state lookup (0038)
    sequenceService  run-order analysis (+ sequenceGraph, pure)
    sequenceImpactService (+ sequenceImpact, pure)  grounded impact narrative
    sequenceGate     the run-request gate + scheduled hold + outcome hooks
    sequenceRecordHash  pure canonical hash for the decision record
    auditService     fire-and-forget audit log + retention + chain verification
    teamService / resourceAdmin               teams, and canAdminister(actor, resource)
    workspaceSettings  the workspace's agent source + personal-credential policy (0046)
    gitToken         resolveGitCreds — THE one place a git credential is chosen (see §15)
    gitCredsCore     pure: gitWriteRefusal, the refusal every git WRITE must call first
    repoSetup        the connect-time setup choice (0048)
    suggestionFilesUtil  pure helpers beside suggestionFiles
    failureCopy      pure: a failure → {code, sentence, action}. THE one table of
                     what a reviewer is told when an agent or a run failed;
                     `publicRun` replaces `runs.error` with the sentence on every
                     run response, so raw text (SQL, provider replies, ids) stays
                     in the server log with the run id. The scheduled
                     run-failed email (`emailService.runFailedText`) sends the
                     same sentence and action, never `runs.error`
    preview/         the change preview (PV-1, 0054): classifyRules (pure rule
                     tables), classify (pure, never throws), previewService
                     (best effort, injectable writer), entitlement.
                     **Level 1 NEVER executes customer code and NEVER calls a
                     model** — file text is read as TEXT and matched with regular
                     expressions, the rule 0042 follows; preview.guard.test.ts
                     fails the build on child_process, eval, a model client, a
                     network call, or a reuse of baselineScanCore's EXCLUDED_PATH
                     (which excludes migrations/, the one thing this must report).
                     Screen mockup step: styleDiff (pure, postcss, runs inside the
                     preview step for ui.styles files; tokens resolve only against
                     the UI style profile), mockupCore (pure: screen choice,
                     context, prompt, parser, the marker and sample-data gates),
                     mockupService (the claim, the one model call, the route body).
                     Behavior table step: behaviorTableCore (pure: the AC splitter,
                     file choice, prompt, parser, row checks; rows cite only sent
                     paths and listed criteria, the sample-data gate drops a row,
                     no rows is failed), behaviorTableService (claim, call, route
                     body), detailClaim (the conditional jsonb claim/complete SQL
                     both steps share, by kind and key).
                     **mockupService.ts and behaviorTableService.ts are the guard's
                     TWO exceptions to the model and network bans**, and only
                     because each is a separate, owner-requested route, never part
                     of a run
    emailService     Resend: contact, waitlist, run-completed/failed/parked/held
  adapters/          gitService, azureDevOpsAdapter, jiraAdapter  (LEGACY task flow only)
  scripts/           FIFTEEN data-layer check suites (this file said twelve and left out invite-verify). Each needs DATABASE_URL and
                     truncates the tables it uses: access-verify (TA-1), agentkey-verify, context-verify,
                     domain-verify, jiraext-verify, knowledge-verify, model-verify
                     (the model check's claim, raced directly; 0055), preview-verify
                     (the mockup claim and the behavior table claim, each raced directly, with a planted regression),
                     reposetup-verify, runevents-verify, security-data-verify, sequence-verify, uistyle-verify,
                     dependency-verify (SD-1b: the claim raced directly, team access, the workspace connection),
                     invite-verify, schema-verify (TA-2: the sync race, the shared-project
                     CHECK, and what each delete keeps). sequence-verify's
                     README has the throwaway-Postgres recipe the others assume
  stack/             detector.ts (path-based StackProfile), prompts.ts
```

### Subsystem notes
- **Runs engine** (`runService.executeRun`, never throws — failures land on the run row): load (scoped to `run.userId`) → keyword-extract → Git context → Claude+OpenAI → SynthesisEngine rank → persist suggestions → if `auto_commit`, commit top (branch `task/<id>` → PR), set `committed_suggestion_id`, item → `review` → mark `succeeded`; scheduled runs email the owner. **Dispatcher** (`routes/internal.ts`, cron 5-min, `CRON_SECRET`): sweep `running` >20 min → `failed`, then claim ≤2 due `scheduled` rows with `FOR UPDATE SKIP LOCKED` → `queued` → run each. Steps 3 to 8 are additive and each records its own failures: baseline sweep + collect, **the same two for code reviews (0051)**, UI style extraction, Jira retention, **step 7 drains graph indexes waiting in `queued` (0048) with a conditional claim so two ticks cannot start the same repository**, and **step 8 acts on an outstanding connect-time setup choice**, waiting for the index to settle first because file discovery prefers a parser-built graph. **Step 8b reads dependency inventories (0060, SD-1b)**: up to 2 repositories a tick, requested first, then never read, then a snapshot over 7 days old, one claim per repository, nothing started after 120 s. It is its own step rather than part of 8 because step 8 only sees repositories whose setup choice needs dispatching, and most connects are stamped complete in the request. Step 9 runs one domain extraction; **step 10 is the model check (0055)**, bounded so it starts nothing after 240 s into the tick. **Step 11 refreshes the security data (0059, `services/securityData/`)**, same claim pattern (one per source, stale after 4 min, due when never loaded or over 24 h old, nothing started after 240 s). Requests go only to the four hosts in `securityData/sources.ts`, through `fetcher.ts` (timeout, size cap, redirects re-checked), and **carry nothing from a customer**; a guard test holds that only the fetcher makes requests and that no server code touches a bulk export. Advisories walk each ecosystem's change list from a cursor, so step 11 seeds NuGet, Maven, PyPI and Go itself across two or three ticks; **npm is skipped until the seed script has set its cursor**, because its 224 MB export must never be downloaded in a function (`scripts/security-data/seed.ts`, run by the hand-started `.github/workflows/security-data-seed.yml`; steps in `docs/security-data-first-load.md`). Freshness (`freshness.ts`: advisories 48 h, exploited list 7 d, scores 3 d, lifecycle 14 d) maps to `security_data_stale`/`security_data_unavailable`; one platform alert per tick at most, only for a source stale or failed 3 times running, once a day. Operator view: `GET /api/internal/security-data` (CRON_SECRET), codes only.
- **Acceptance criteria from the tracker (0057):** `services/acceptanceCriteria.ts` (pure) reads a Jira item's criteria from the project's chosen custom field, else from a section of the description's **ADF** (not the flattened text, which loses heading levels, bold and list numbering): a heading, an all-bold line, or a line ending in a colon reading Acceptance Criteria, Acceptance, AC, Definition of Done or Success Criteria (case-insensitive), to the next heading of the same or higher level (a bold or colon label: to the next heading, rule, label or bold line ending in a colon). The colon form is what Kandryn's own push writes (`plmWrite.composeBody`), so an item created here reads back the same. Lists keep their markers, nested items become continuation lines, a table gives one `- a | b` line per body row (header row dropped), and only the most preferred label kind is taken (AC beats Definition of Done beats Success Criteria). Capped at `AC_CHAR_CAP` = 10,000 characters, cut at a line. The description itself is unchanged. **Jira wins**: criteria from Jira replace what is stored; no criteria from Jira clear ones that came from Jira and keep ones entered in Kandryn or of unknown origin (`mergeCriteria`). The sync skip rule compares the merged criteria too, which is what lets the first sync after 0057 fill items nobody edited. Azure DevOps sync now actually requests `Microsoft.VSTS.Common.AcceptanceCriteria` (it read the field but never asked for it, so it was always null), keeping its old rule and recording no source.
- **Sync engine** (`syncService.syncProject`): project-scoped fetch, a select-then-insert on `(project_id, external_id)` whose insert is `ON CONFLICT DO NOTHING` with no target, so two syncs of one project create each item once under 0066's unique index and the code is still safe on a database without it, two-pass parent resolution, ADO `Feature`→`epic`, cancels pending runs on close. Jira uses the **enhanced** `GET /rest/api/3/search/jql` (classic `/search` is **410 Gone**), paginating by `nextPageToken`/`isLast`; domains normalized via `normalizeJiraDomain` (users enter `acme.atlassian.net` without a scheme).
- **AI shapes:** `AIOrchestrator.generateSuggestions` runs both models in parallel; `SynthesisEngine` scores/ranks, flags top as `Recommended`. `generateBreakdown`/`generateTests` are zod-validated with one retry → else `AIFormatError` → 422. Mock agents (`antigravity`,`copilot`) gated behind `ENABLE_DEMO_AGENTS=true`.
- **Stack-aware prompting:** the run's `repositories.stack_profile` is threaded through the whole pipeline — `services/stackPromptBuilder.ts` (`buildStackAwarePrompt` + `describeStack`) prepends a language/framework/db/test/package-manager conventions block (+ "don't introduce a new stack" guardrail) inside `stack/prompts.ts:buildPrompt`, shared by both agents; SynthesisEngine's convention dimension is stack-explicit via `describeStack`; `gitService.fetchFileContext` already filters context files by stack extension. `runService.executeRun` logs the stack and persists `runs.stack_desc` (`0013`), surfaced in the run-detail **Stack** info cell. All graceful no-ops when `stack_profile` is null.
- **Security rules for the generators (SEC-2):** `services/securityRules.ts` (pure) holds `SECURITY_RULES`, ONE list read two ways. The Aegis scanner prompt renders each rule's `scanner` line, MOVED there word for word and never to be edited, because scans must stay comparable with older scans and with the baseline scan; `securityRules.test.ts` pins the whole scanner prompt and the baseline variant byte for byte against `services/__fixtures__/aegis*Prompt.txt`. **The runtime prompt was re-pinned on purpose at SEC-1** (the change instead of the first 8,000 characters, no INFO); the baseline prompt was not, and a test holds the checklist inside the two equal character for character. Both generation prompts (`buildPrompt`, `buildPlanPrompt`) render a "Security rules" block (`buildSecurityRulesBlock`) after the stack section and before the task: one framing line, each rule's `generator` line (one per scanner line, none added or dropped), a do-not-weaken-an-existing-check line and a no-secrets-in-code line, about 220 tokens (`ceil(chars/4)`, tested). Never the planner, ranking, review, test or repair prompts; a guard test holds that. Each rule records its OWASP (2021) categories, and a test fails when the specific rules and the `OwaspCategory` type disagree. Past findings are deliberately not given to the generators.
- **Honest counting and scanning the change (SEC-1):** `services/aegisRegions.ts` (pure) decides what the scanner is shown of each file from the stored full-context diff: the whole file, numbered and with added or modified lines marked `+` (deleted ones shown `-` with no number), when it fits **16,000 characters** (`SCAN_CHAR_BUDGET`; 8,000 raw before); otherwise each change with **40 lines either side**, overlapping regions merged, as many WHOLE regions as fit, largest change first, the rest recorded in `partialFiles` with their line ranges (only when the largest region alone does not fit are its first lines sent). **Then the file's start**, in the budget the regions left: the lines within its first 8,000 characters (`FILE_START_CHARS`, what the scanner always read before SEC-1), as parts of their own after a `...` line, never repeating a region's line; a finding there is labelled already in the file and gates exactly as before, and what does not fit is reported unsent, so the file reads as partly scanned. A partly scanned file counts as scanned for the gate and shows in amber. **The server labels every finding, never the model** (`labelFinding`): `introduced` (a create, an added or modified line, or within 3 lines of a change in the same region), `existing` (anywhere else it was sent), `unknown` (no lineRef, an unparseable one, or a line it was not sent). An edit with no stored diff labels every placed finding introduced (fail closed). `shared/types/aegisCounts.ts` (pure, shared with the client) holds the three rules: an `info` finding is an **observation**, never counted, never gating (`normalizeAegisScan`, applied where a scan leaves the server: `publicRun`, reports, the runbook list, the override snapshot; stored rows are never rewritten); **new = introduced + unknown**, apart from already-in-the-file (`countFindings`); and the wording (`gateSummary`: "Approved: no new findings. 2 already in the file.", "Blocked: 1 new high finding.", "Blocked by a high finding that was already in this file.") follows the gate decision, which is **unchanged**: any critical or high finding anywhere in what was scanned, or an unscanned file. Scans from before SEC-1 have no origin and read as plain "findings". The parser (`parseFileScan`, shared with the baseline) moves `info` to observations; the baseline keeps storing those rows as `info` (`infoNotes`) and only stops counting them. **Scan again** (`{again: true}`) is refused on a gate an admin overrode and on one a critical or high finding blocks (a blocked result is cleared only by the override; scanning again could only re-roll it), and offered after a failed scan, an approved one, a partly scanned one and one blocked only because a file could not be scanned. It replaces the result and re-posts the status; `carryForwardFindings` gives a new finding the ticket and remediation fields of a previous one (same file and OWASP id, within 3 lines, or the same title when either has no line) so no ticket is filed twice. A ticket push is refused while a scan runs. **Both security purposes are in `NEVER_AUTO_UPDATE`**. Data-layer race: `scripts/preview-verify/securityClaim.ts`.
- **Aegis** (`aegisService.ts`, `aegisPlmService.ts`): the sixth agent — a post-commit security scan on `POST /runs/:id/security` (mirrors Veria's guard: needs `committedSuggestionId`, per-user `ANTHROPIC_API_KEY`, model **`AEGIS_MODEL`** in `modelIds.ts`). Persists `runs.security_scan`/`security_scan_status`/`security_gate` (`0014`). The **stop gate** blocks on any High/Critical finding; each High/Critical finding files a PLM child (`bug`, via `createPlmWorkItem` with `parentExternalId`) and the result posts a GitHub commit status check `kandryn/security` (`postSecurityStatus` in `gitService.ts` — non-fatal). Surfaced on run detail (gate banner + findings); repo detail shows a one-time branch-protection setup notice. **Remediation loop** (`POST /runs/:id/security/remediate`, body `{findingId, action: push|remediate-now}`, `0016`): per-finding **Push to PLM** (or bulk) files the ticket + mirrors a board `bug` task (`ensureFindingTask`, keyed on project+externalId so a later sync upserts) + syncs the board; **Remediate Now** additionally starts a remediation run on the new task (`triggerContext='remediation'`, `parentRunId`, fix-only `buildRemediationPrompt`) via `executeRun` in the background, then navigates to that run. Board cards for `[SECURITY]` items show a red square. `GET /runs` gains `?trigger=&parentRunId=` filters.
- **Narratia** (`narratiaService.ts`, `narratiaPushService.ts`): the seventh agent — post-commit runbook generation on `POST /runs/:id/runbook` (per-user `ANTHROPIC_API_KEY`, model `RUNBOOK_MODEL`, guard on `committedSuggestionId`). Enriches the prompt with Veria/Aegis findings + generated test cases. Persists `runs.runbook`/`runbook_status`/`runbook_target`/`runbook_url` (`0015`). Targets: **markdown** (commits `docs/runbooks/<key>.md` onto the PR branch via `branchHeadSha`+`commitChanges`), **confluence**, **notion** (both push via per-user creds — new `CONFLUENCE_*`/`NOTION_*` `CONFIG_KEYS`; each returns `null` when unconfigured, so the runbook still saves). Surfaced on run detail (target pills, generate, gate/preview with an inline md→html render). Settings gains a Documentation group.
- **Commit/PR:** branch is deterministic `task/<id>`. `GitService.commitChanges(baseSha?)` defaults to the default-branch HEAD; the **test-script commit** passes the branch's own HEAD (`branchHeadSha`) so it stacks on the existing PR instead of overwriting the implementation commit.
- **Graphify** (`graphifyService.ts`, `graphify-service/` microservice): a per-repo knowledge graph (`repositories.graph_json`/`graph_built_at`/`graph_node_count`) gives runs precise, low-token file context. `runService` picks the graph path when `isGraphServable(graphStatus, graphBuiltAt)` — **`graph_status='succeeded'` AND fresh <24h** → `git.fetchFileContextWithGraph` returns `{context, usedGraph}`; a graph marked **`stale`** (set on a repository **URL change**, since the old graph reflects different content), or `indexing`/`failed`/`idle`, is refused and retrieval falls back to tree-only (`retrievalMode='keyword'`). A URL change also fires a self-healing `triggerRepoIndex` when the microservice is configured (`stale`→`indexing`→`succeeded`). So `retrievalMode='graph'` on a plan means the graph is **current**, not merely that one exists. (`isGraphUsable` remains the age-only helper used for the repo-detail staleness badge.) `usedGraph` persists to `runs.used_graph_context` (surfaced as a "Graph context" badge on run detail). **Phase 2:** the Python microservice (`/index`) clones + runs `graphify extract` and POSTs the graph to `POST /api/internal/graphify-callback` (guarded by `GRAPHIFY_SERVICE_SECRET`); triggered fire-and-forget on repo connect. **Phase 3:** `triggerRepoIndex()` (shared helper) also re-indexes after every commit (auto + manual) and on the **Rebuild graph** button (`POST /repositories/:repoId/graph/rebuild`, `503` when `GRAPHIFY_SERVICE_URL` unset). Re-indexing is a full re-extract via `/index` (a partial sparse-checkout would drop cross-file edges); developers without the microservice can still upload a `graph.json` by hand. Graph work is a **no-op unless `GRAPHIFY_SERVICE_URL` + `GRAPHIFY_SERVICE_SECRET` are set** — the keyword fallback (`fetchFileContext`) always runs otherwise.
- **Confidence gate** (`confidenceScore.ts` pure core + `confidence.ts`, Phase 4): a pre-generation HITL check. `runPlanning` scores each `ready` plan 0–1 and persists `change_plans.confidence_score`/`confidence_signals` (raw inputs, for recalibration). Score = renormalised weighted average over available signals (absent = neutral, not a penalty): **score gap** 0.40 (top-two candidate scores, retained on `candidate_files.score`), **retrieval_mode** 0.20 (graph=1.0/keyword=0.5, relative), **candidate density** 0.20, **historical acceptance** 0.20 (exact file-set-match on prior committed, un-revised plans; neutral at 0 priors). Weights + the `projects.confidence_threshold` default **0.6 are uncalibrated placeholders**. `executeRun` gates AFTER the plan is written, BEFORE generation, covering interactive + scheduled alike: `confidence_score < threshold` → plan + run become **`awaiting_review`** (a distinct `RunStatus`, so the dispatcher's `running`-only stuck-sweep can't reap it) and generation does not start. A run with **no `ready` plan** (no key / planning failure) is not gated — Phase 1 fallback. **Exits:** approve (`executeRun(reusePlan)` — no re-plan/re-gate), edit-then-approve (`/plan/revise`), reject (run → `canceled`, nothing downstream since all guard on `committedSuggestionId`). **Both generating exits are started inline by the route that took the decision, awaited inside its own request, never after the response** (since RUN SAFETY 2; before that a second, client-fired request started them, and a closed tab left the run to the 10-minute release). `approvePlan` and `reviseAndRegenerate` ended with a fire-and-forget `void executeRun(…)` / `void regenerateFromPlan(…)` after the response; on `@vercel/node` the invocation ends when the route answers and the container is frozen, so generation got a few seconds of borrowed time and died mid-model-call, leaving the run `running` until the dispatcher's 20-minute sweep failed it with a timeout message naming neither cause nor remedy (seen on run #41). It is **not** the 300s `maxDuration` ceiling — that timer only runs while the invocation is open. The remediation path had already worked around the same thing by handing off to the dispatcher. `services/backgroundWork.guard.test.ts` fails the build if `executeRun`/`regenerateFromPlan`/`regenerateCurrentPlan` is called with `void` or a bare `.catch()` again. Because both exits park the row in `queued` with a `created_at` as old as the run, the dispatcher's stranded-manual sweep gained **`started_at IS NULL`**: without it the 10-minute predicate is already true the instant they queue, and a cron tick landing in the second before the client's start call would fail a run about to begin (measured on a throwaway database — the old predicate reaped a plan approved one second earlier). Scheduled parks email the owner (`sendRunParked`); no auto-approve/retry/expiry — it waits indefinitely. Surfaced by the run-detail banner (signal-derived reason via `confidenceReason`), the runs-list "Needs review" badge, the left-rail counter, and the right-panel `awaiting_review` view (tags scheduled vs manual).

- **Sequence Guard** (`sequenceService` + pure `sequenceGraph`, `sequenceImpactService` + pure `sequenceImpact`, `sequenceGate`, `0038`): run-order checking with an audited override. Kandryn generates against the **default branch**, so a prerequisite that has not landed there is invisible to a run — the whole feature follows from that one fact. `analyzeWorkItem` is deterministic and model-free (≈19 ms on a 400-item project) and produces eight finding types: `unmet_blocker`, `blocker_pr_unmerged`, `blocker_gate_blocked`, `children_incomplete`, `file_overlap`, `dependency_cycle`, `out_of_rank`, `inferred_prerequisite` (the last is unused — step 9 was skipped, so **every edge in the graph came from a tracker or a human**). A **blocked Aegis gate is tested before an open PR**, because a gate-blocked item always has a PR and checking the PR first would silently demote it from warning to caution. `sequenceGate.evaluateGate` is the single place the run-request rules live, shared by the route and the dispatcher; the server recomputes on every request and **never reads a client-supplied verdict**. A `clear` verdict writes no rows at all (`computeCheck` is split from `persistCheck` for this). **Impact** is two layers: a deterministic template assessment that is always available, then an optional model narrative (`SEQUENCE_IMPACT_MODEL`), zod-validated, 8 s abort, with every risk required to cite fact ids — anything citing a fact not in the bundle is dropped, and if nothing survives the deterministic layer is used. The override flow therefore never depends on a model being up. Tracker titles and acceptance criteria travel as `untrusted` facts and render inside `<untrusted>` tags; facts carry **paths, never file contents**. **Scheduled runs are re-checked at dispatch** (`holdIfOrderChanged`) — a warning the scheduling user never acknowledged sets the run to `held` and emails them; cautions do not hold. Aegis remediation is **exempt** and audited as such. Known limits: "done" is read from the tracker, not the PR (Kandryn never learns a PR merged — the impact step does a live lookup and corrects it, so the error is in the safe direction); Jira has no backlog rank, so `out_of_rank` is ADO-only; parent edges are not stored because `tasks.parent_id` already is the source of truth.
- **Project context (0040, part 1):** a run's prompts now carry the work item's **ancestor chain** — the epic and story above it — compiled once per run and given to the planner and both generators, so a plan is never made from different background than the implementation. `contextPack.ts` is the pure compiler (budget **1800 tokens**, `ceil(chars/4)`, each field clipped at 700 chars, the most **distant** ancestor dropped first because the nearer one constrains the item more); `contextService.ts` is the db-backed half — `loadAncestors(userId, projectId, taskId, maxDepth=3)` walks `tasks.parent_id` with **every hop filtered by user_id AND project_id** (a repointed parent must not pull another tenant's item into a prompt), cycle-guarded, and `buildRunContextPack` never throws. Ancestor text is tracker-authored, so it renders inside `<untrusted>` tags and the delimiter is neutralised in the text. Injection is a single point — `taskSection()` in `stack/prompts.ts`, shared by `buildPrompt` and `buildPlanPrompt` — plus `buildPlannerPrompt`. `runs.context_manifest` records what went in (counts, tracker keys, token cost); an item with no ancestors gets exactly the prompt it got before, and a null manifest. Surfaced as the run-detail **Context** info cell.
- **Project knowledge (0041, part 1 PR-B):** a customer uploads the architecture or requirements documents they already have, and a run retrieves the passages that bear on its work item. Upload is a **signed-URL** flow (browser → bucket directly) because `@vercel/node` caps a request body at 4.5 MB and a real architecture PDF is larger; the server mints the path (`<userId>/<projectId>/<random>/<sanitized name>`) and the client never chooses it. `complete` verifies the **real type by magic bytes** (not the extension, not the client's mime type), hashes, parses and indexes inline. Retrieval is **Postgres full-text, not embeddings** — `websearch_to_tsquery` with the terms **OR-joined** (an AND query over a title plus acceptance criteria matches no single passage) ranked by `ts_rank_cd`, with a **rank floor of 0.25** so weakly-matching noise is not injected; below the bar the pack simply carries no reference section. References get **1000 of the pack's 1800 tokens**, the parent chain claims its share first, and the budget drops the **lowest-ranked** passage first. **Framing is deliberate: documents are REFERENCE, never authority** — unreviewed, often out of date, and the work item's acceptance criteria govern. Reviewed authoritative knowledge is a later feature; no UI or prompt text here may call a document a rule. Two refusals: a file whose bytes contradict its extension, and any document containing a private key block (object deleted, match never echoed). Everything is a **no-op unless `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` are set**.
- **UI style profile (0042, part 2 PR-A):** what a project's interface already looks like, read from the repository so a generated UI matches it instead of inventing a second design language. **Everything is deterministic — no model extracts the profile**, because a style rule the model guessed is exactly the failure the domain-context design notes warn about, and a wrong token is visible on every screen. The customer's repository is untrusted input and is **never executed, imported, required or eval'd**: `uiStyle/cssTokens.ts` parses CSS variables with postcss and keeps the declaring **selector** (`:root`, `.dark`, `[data-theme=…]`, `@theme`) so the light and dark value of one name stay distinct; `uiStyle/tailwind.ts` reads a Tailwind or theme config with `@babel/parser` (`errorRecovery`) and walks the AST — a value that is not a literal (a spread, `require()`, a computed group) becomes a **warning**, never a guess; `uiStyle/manifest.ts` reads `package.json`, `components.json` and tsconfig path aliases (a `catalog:`/`workspace:` specifier is a resolution, not a version, so it reads as null); `uiStyle/components.ts` finds UI roots by **file markers** (a package.json with a UI dependency, `angular.json`, a `.csproj` beside `.razor`), picks the root with the most component files, resolves import paths through the aliases, and reports used-by counts **only from a servable Graphify graph** — `null`, rendered "not measured", rather than a fabricated number. `stack_profile.frontend` is deliberately **not** used as the applicability signal: it is `has("angular.json") ? angular : has("vue.config") ? vue : has("package.json") ? react : none`, so every repository with a package.json claims react. Bounded by construction: **40 files, 200 KB each, a 60 s budget**, and per-category caps (40 colours, 12 typography, 8 radius, 12 spacing, 6 shadows, 20 other) applied *after* theming is computed from the uncapped set. Every extracted string is validated before storage (`uiStyle/validate.ts`: a conservative CSS value pattern, max 80 chars, rejecting `url(`, `expression(`, `javascript:`, angle brackets and backticks; names `^[A-Za-z0-9_.$@/-]{1,80}$`; paths must appear in the fetched tree) and anything that fails is dropped and counted. **Values and evidence only — no file contents are stored**; exemplars are `{path, sha}`. `uiStyleService.ts` is the db half: `claimProfile` is a **single conditional UPDATE**, so the three things that can start an extraction (the row written at project creation, the settings page, the cron dispatcher) produce one winner and one no-op without a lock table; a claim older than 10 min is reclaimable, a fresh one is answered `202`. `runExtraction` never throws — a failure lands on the row, like `executeRun`. `dispatchPendingProfiles` is an additive **step 5** in the dispatcher, after the run claim, so a slow extraction can never delay a scheduled run. A repository **URL change** resets the profile in the same block where the graph goes `stale`.
- **UI style in a run (0042, part 2 PR-B):** the profile reaches the **generation prompt only** — both agents and the edit-repair hook — and never the planner, Veria, Aegis, Narratia, test generation or breakdown. It travels as its own `styleGuide` field on the prompt `Task` rather than folded into the part-1 context pack string, so `buildPlannerPrompt` (which takes only `contextPack`) **cannot** receive it by accident; `taskSection()` renders it, which is why both generation prompts are byte-identical. `buildStyleGuideBlock` (pure, in `uiStyle/styleGuide.ts`) emits a `<ui_style_guide>` block inside **700 tokens** (with a never-trimmed `TOKEN_RULE` line, added after run 48 replaced `var(--card)` with `#ffffff`: write a token as `var(--name)`, never its value), trimming spacing → shadows → lowest-ranked components → lowest-ranked colours, and carries only component names that were genuinely **read from source**: the extractor falls back to the file stem for files it did not sample, and `button from "@/components/ui/button"` in a prompt reads as the HTML element. (The extractor now samples **primitives first** for the same reason — a path-order sample never reached `components/ui`.) **The decision is made after planning**, in `runService.resolveStyleGuide`, because the plan's file list is what says whether the change touches the interface at all: inject when the profile is `ready` + `enabled` + has a `uiRoot` **and** at least one planned file is a UI file under that root (`.tsx .jsx .vue .svelte .html .css .scss .razor`, `*.component.ts`); with **no plan at all**, fall back to `stack_profile.frontend` present **AND** UI words in the item text — conjoined because `frontend` alone reports `react` for every repo with a package.json. A `uiRoot` of `""` is the repository root, so the test is `!= null`, not truthiness. A **stale** profile is still used: out-of-date tokens are still this project's tokens, and the tab already says so. The profile is resolved through the **project owner** (`loadProfileForRun`), not `run.userId` — the same tenancy trap 0040 hit. Everything is best-effort: a profile that cannot be read leaves the run with exactly the prompt it had before. `runs.context_manifest` gains `uiStyle: {profileId, revision, injected, approxTokens}` via the pure `mergeUiStyleManifest`, and the manifest **version moves to 2** (readers tolerate 1, 2 and null); the run-detail **Context** cell adds "UI style rN". A Kandryn commit touching a styling file (`.css/.scss/.sass/.less`, `tailwind.config.*`, `theme.*`, `tokens.*`, `components.json`, anything inside a `ui/` folder) marks the profile **stale** via `markStaleIfStyling` — fire-and-forget beside the existing `triggerRepoIndex`, on both the auto-commit and manual-commit paths, and deliberately **not** a re-extraction.
- **Jira app (Forge), phase 1 (0043):** Kandryn appears inside Jira Cloud as a **read-only** issue panel. Nothing is written to Jira and nothing can be started from Jira; later phases add a Run button, a board view and Azure DevOps. Every request from the panel arrives as a **Forge Invocation Token**, and `middlewares/forgeAuth.ts` is the only thing that says who is calling: the whole JWT is verified against Atlassian's key set (`forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json`, issuer `forge/invocation-token`, audience `FORGE_APP_ID`) with the **algorithm pinned** and `alg: none` and HS256 confusion refused, then and only then are the claims read. **The panel cannot assert its own identity** — installation, Jira user (`principal`) and Jira site (`context.siteUrl`) all come out of the signed token, and a `siteUrl` in the query is ignored. A key-server outage is **503, never an allow**; an unset `FORGE_APP_ID` is 503 too, because a middleware that cannot check the audience must not pass anything. **Identity is a one-time link, by a TYPED code.** `/link/start` mints a 10-character code from an alphabet with no `0/O`, `1/I/L` or `U`, stores **only its sha256**, and returns a `pageUrl` carrying **no code**. That is the whole security design: a clickable link would let an attacker mint a code against their own Jira account, send the URL to a Kandryn user, and have that user's click bind the attacker's Jira account to the victim's data — so the code must be read off the person's own panel and typed into their own session. Codes die after 10 minutes, one use, or 5 wrong guesses; a new code burns the old one; every failure answers with **identical text**, because the difference between "wrong" and "expired" is what a guesser wants. A Jira account already linked to another Kandryn user is a **409, never an overwrite**. The issue endpoint reads **as the linked user** under the same predicate the Knowledge routes use (owner, or a member of the team owning a team-visible project), and **"no access" and "no match" are byte-identical** — saying an issue exists in a project someone cannot open is itself a leak. Matching is **site + key**: the site is compared against the host inside `tasks.plm_url` (which sync writes as `<domain>/browse/<KEY>`), the only site identifier Kandryn stores, which keeps this feature away from the PLM credentials in `integration_configs` — **the extension never uses them**. `tasks.external_id` holds the Jira **key**, not the numeric id, so **moving an issue between Jira projects breaks the link until the next sync** (a known, accepted limit; `issueId` is accepted by the route so the contract need not change when it is fixed). Only the contract's fields leave `issueView.ts` — no logs, diffs, prompts, context pack or document names — and a failing sub-service degrades that one section into `degraded[]` with a **200**, because a 500 in a Jira sidebar reads as "Kandryn is broken". **Kill switch:** `JIRA_EXT_ENABLED=false` answers 503 on every ext route *before* any token or database work, so the feature turns off in Vercel without a deploy. **Entitlement:** `canUseJiraApp(userId)` returns true for everyone today and exists so a plan check lands in one file. Retention is an additive **step 6** in the dispatcher: an installation disabled 30 days loses its links and unused codes, keeping the installation row for audit. Declaring a Forge remote means egress, which **forfeits the "Runs on Atlassian" badge** — accepted deliberately.
- **Live run timeline (0044, PR1 — schema + emitter only; the agents do not emit yet):** `run_events` is a structured, content-free record of what an agent did, step by step, for the live feed during a run and the replayable record after it. **Events carry names, paths, counts, ids, categories, statuses and durations and never the text of a work item, a document, a diff, a prompt or a model reply** — the same rule `runs.context_manifest` follows. Enforcement is two-layered and lives in the pure `runEventCore.ts`: `data` is filtered to an **allowlist per event type** and every surviving value is coerced to a declared **kind** (`num`/`bool`/`code`/`token`/`path`/`url`/`refs`), and `summary` is **built from a template** over those coerced values, never from caller text. Kinds rather than "string, truncated" because several fields look like metadata and are a hair from being prose: `stage.failed.reason` would accept `err.message`, and writing the structural leak test found two real holes — `refs` truncating a document passage to 64 chars, and `path` (which reaches the summary) accepting free text. Both now drop rather than shorten; a `path` must contain no whitespace. `runEvents.ts` is the db half: `createRunEmitter(scope)` returns a **fire-and-forget** `emit()` that validates in memory, buffers, and writes on a **400 ms timer or at 20 events** — a timer rather than at stage boundaries, because flushing at the end of a stage would make a whole generation step appear at once and put the 2-second freshness target out of reach. Every write error is logged and swallowed: **a run must be able to succeed with the timeline entirely broken**. `seq` is the client's cursor and is claimed from **`runs.event_seq` inside the insert's own transaction**, which holds the run row's lock to commit so `seq` order equals commit order. Nothing else is safe — a global sequence, and equally `run_events.id`, is allocated outside the transaction, so a writer holding a lower number can commit after a higher one and land behind a reader's cursor forever. Measured both ways: `scripts/runevents-verify/seq.ts` check 2b passes on this design and, with a global sequence substituted, loses 7 of 80 events. Retention is the run's lifetime (`ON DELETE CASCADE`, no purge job); the knob is `RUN_EVENT_RETENTION_DAYS` in `shared/types/runEvent.ts`, null today. Investigation and the PR plan: `docs/investigations/live-run-timeline.md`.
- **Live run timeline — the agents emit (0044, PR2):** observe-only, behaviour-identical. `executeRun` creates one emitter and closes it in a `finally`, so the park that returns from inside the `try` flushes like any other exit; **`regenerateFromPlan` emits too**, continuing the same run's sequence, or an edit-then-approve run would show a blank timeline. `aiService` takes an **injected `onEvent` callback** rather than importing the emitter, so it still knows nothing about `runId` or the database and `aiServiceRepair.test.ts` still runs without one. Per-agent generation durations come from `.finally` stamps on the two job promises: without them both would read as the slowest agent's, because every result is handled after `allSettled`. `emitScoreDimensions` is exported for its test (the precedent `validateFindingPaths` set) because the filtering is the part worth proving — `scoreBreakdown` also carries `overallNarrative` and `recommendation`, and each dimension carries `verdict` and `reason`, all model prose. **Attribution choices:** the change planner is `system`, not Raptia, because it is orchestration even though the call underneath is a Claude one; the confidence park emits `gate.result` with **no score** (the weights are uncalibrated, so a number on a feed would read as more precise than it is) and **no terminal run event**, because the run has not completed; Aegis emits the OWASP **id** (`A07`), since the full label contains a space and the `token` kind refuses whitespace by design; `run.failed` carries `failureReason(err)`, a closed code set matched against **our own** thrown message prefixes, never `runs.error` itself. **Kill switch:** `RUN_EVENTS_ENABLED=false` makes `createRunEmitter` return `NULL_EMITTER`, so every call site is unchanged and nothing is buffered, templated or written (verified against a real database: 0 rows).
- **Live run timeline — the endpoint and the UI (0044, PR3):** `GET /runs/:id/events` is a **polled cursor**, not SSE: the run occupies the invocation handling its own POST, so an SSE handler would be a second invocation that has to poll Postgres anyway — it would buy no freshness, hold a function and a pooled connection open for the run's length per viewer, and still be cut at `maxDuration: 300`. **The blocking-POST fix is what makes any of it visible.** A manual run was `await executeRun(...)` inside its creating request, so the response — the only place the client learns the run id — was held for the whole run and the reader arrived when there was nothing left to watch. Creation now answers `202` with the row and the client fires `POST /runs/:id/execute` without awaiting it. Every validation, the Sequence Guard gate, the pending cap and the transaction still happen before that `202`, so the dialog surfaces the same refusals. A tab closed between the two calls leaves a row nobody will execute, so the dispatcher gained **step 1b**: manual `queued` runs older than 10 minutes are failed with a message that says to run it again. Scoped to `trigger='manual'` deliberately — a scheduled run also passes through `queued`, but its `created_at` can be 30 days old, so the same predicate would reap one claimed a second ago. Client-side, `startRunNow` is the **one** place create-and-start live, so no caller can create a run and forget to start it. UI: `lib/runTimeline.ts` holds the merge (de-duplicating on `seq`, because a reconnect replays from the last cursor the client is sure about), the grouping (**consecutive** by agent, split when a new stage opens after one closed — Raptia and Fovea interleave, and `system` works several times, so collecting an agent's events into one block would claim a duration spanning the run), the collapse rule (finished clean groups collapse; the current one and anything amber stay open) and the cadence (**1.5 s** active, 15 s hidden, nothing once the run is terminal, parked or held). `components/runs/RunTimeline.tsx` owns only markup, scroll and timers: it follows the feed unless the reader scrolls up, then offers **Jump to latest**. Status travels as a glyph **and** a screen-reader word, and `warn`/`failed` share **amber** — no red. A finished run renders through the same component from stored events, with no polling.
- **Connect-time setup and the index queue (0047, 0048):** a customer connecting a repository chooses what happens to it: nothing, index, index plus security scan, or index plus scan plus code review. The question is asked in **two places meaning two things**, because `POST /repositories` requires a projectId and so the wizard asks before a repository exists on the common path: `projects.setup_choice` is a DEFAULT the connect form arrives on, `repositories.setup_choice` is the INSTRUCTION, acted on once and stamped with `setup_completed_at`. The choice is **never cleared once honoured** — what was asked for is what an auditor wants when a scan appears nobody remembers starting — and a refusal lands in `setup_error` in words, shown beside the scan list, rather than being retried every five minutes for ever. `POST /repositories/estimate` prices a scan from a URL so the paid options carry a number before they can be confirmed (`canConfirm` in `lib/repoSetup.ts` refuses until the cost is on screen, and above the file cap where the server would refuse anyway). **Indexing now survives the response**: the handoff to the microservice was `void fetch(...)`, so on `@vercel/node` it could be frozen before leaving and the row sat reading `indexing` for an index that never started — the same class of failure as run #41. It is awaited with a timeout, a failed handoff parks the row as **`queued`** (never `failed`, which is what the service's own callback means) and dispatcher step 7 retries it, and the post-commit re-index queues rather than paying for a handoff the next run does not need. `graph_started_at` turns `indexing` into a **claim** (`isIndexInFlight`, stale after `INDEX_CLAIM_STALE_MINUTES = 30`): without the timestamp a lost callback would pin the row and refuse every future rebuild, leaving the repository permanently un-indexable. `indexClaim.guard.test.ts` fails the build if a claim write is not awaited, which TypeScript cannot catch.
- **Whole-repository code review (0051):** `reviewScanCore.ts` (pure: the prompt, the parser, the estimate, the fingerprint) + `reviewScanService.ts` (the batch lifecycle) + `routes/review.ts` + `components/repository/ReviewScanPanel.tsx` with its display logic in `lib/reviewView.ts`. It shares the security scan's **machinery only** — `mapWithConcurrency`, `loadTarget` and `submitWithRetentionFallback` are exported from `baselineScanService` rather than copied, because that part is about surviving a 300s function and the retention fallback is provider behaviour that must not have a second place to be forgotten. Everything else is its own: tables, taxonomy, severity scale. **The prompt is the feature.** It rules out formatting and naming (a model with no constraint returns preferences that bury the real defects), rules out **security findings** (Aegis already reads every file; duplicates across two tables with two scales are worse than none), and states that the file is seen **alone** with what not to claim because of it — no callers, no tests, so a confident finding about a caller it never saw is the most expensive false positive here. A clean file is named as the normal outcome. A reply that will not parse marks the file **unreviewed, not clean**; the file path comes from the frozen `file_paths` list and never from the reply (the rule 0036 paid for). Three severities and **no `critical`**: high means a reviewer would block the PR, and sharing Aegis's top level would let a duplicated helper and an injection flaw sit under one word. Amber at the top of the scale for the same reason; red stays with what can be exploited.
- **Folder scoping and real spend (0049, 0050):** both whole-repository actions take a `path_prefix`, so a repository above the 5,000-file cap is scannable a folder at a time instead of being a dead end, and a re-scan of the part that changed is affordable. A scope is **refused, never cleaned up** (`normalisePathPrefix` returns `false` for an absolute path or a `..` segment): rewriting it would scope the work to something the customer did not ask for, and the frozen file list is what every finding is attributed to. A scope matching nothing in the graph **does not fall back to the tree**, which would quote a whole-repository count against a narrowed folder. `actual_cost_usd` + `input_tokens` + `output_tokens` are recorded at collection from the provider's reported usage, including requests whose body would not parse (they were charged for). One rate table in `baselineScanCore` serves the estimate and the charge, pinned by a test that reconstructs the estimate's assumptions and prices them as an actual charge; an unpriced model records **null, not zero**.

- **Domain extraction (0052, PR 2b):** `domainExtractCore.ts` (pure: the bundle, the prompt, the parser, the fingerprint) + `domainExtractService.ts` (sources, claim, call, persistence) + `routes/domain.ts` + dispatcher **step 9**. **One call over one bundle**, for the reason given in §6. Sources for v1 are **tracker epics and stories, then uploaded document passages** — tasks and bugs are excluded because a single change's requirement is exactly what the prompt tells the model not to return, and a tracker item with **no external id is excluded at source** because `tracker` evidence must carry a plm_key (the 0052 locator CHECK), so it could be cited but never stored. Documents are taken **round-robin**, so one long architecture file cannot silence the requirements file beside it. The bundle has a **40,000-token ceiling** and fills in the caller's priority order, so a tight budget keeps the caller's first choices and the remainder is counted in `sources_counted.droppedForBudget`. **The prompt is the feature**: separate a standing rule from one ticket's request, refuse the technical (the stack profile already has it), cite or be dropped, and prefer few. **Two refusals in the parser, both counted**: a citation naming an id that is not in the bundle is dropped rather than resolved to something near it (the rule 0036 paid for), and a statement left with no surviving citation is dropped whole, because the gate asks a person to confirm a statement against evidence and a statement with none can only be believed. The **owner's** key, never the actor's. `runExtraction` never throws; failures land on the row. `claimQueuedExtraction` is exported so the claim can be raced directly — through two dispatcher ticks it would pass with the condition deleted (verified: removing it turns `[true,false,false]` into `[true,true,true]`). Data-layer checks: `scripts/domain-verify/extract.ts`.
- **Generation resilience (0039):** `generateSuggestions` returns `{suggestions, failures}` rather than swallowing a rejected agent. Failures persist to `runs.agent_failures` and surface as an amber note on run detail, because a run quietly dropping from two candidates to one is what turns a single bad reply into a failed run. A run where **every** agent failed now throws instead of reporting success with zero suggestions. Both providers share one `OUTPUT_CONTRACT` system prompt (the Claude call previously had none), and a reply that stops on `max_tokens` says it was cut off mid-JSON instead of surfacing as a parse error. **Edit reliability (0058).** Every failed file records `apply_reason` and `apply_detail` (§6), set in `resolveFileOps`. Matching is unchanged and stays strict: a search must match exactly once. A `no_match` or `multiple_matches` hunk gets **one** repair call per file (`repairHunk`, `buildRepairInstruction`): it is sent the path, the whole file, the failing search, the replace it was meant to make, the reason in words, the work item title inside `<untrusted>`, and the count of the other hunks, and it answers **one** hunk. The other hunks are kept exactly; the candidate is the original list with that one hunk swapped and goes through the same `applyHunks`, so a reply matching zero times, more than once, or overlapping fails as `repair_failed`. When a second hunk also fails, the file fails with that hunk's reason and no call is made. `overlap` is never repaired. The outcome (`fixed`, `no_reply`, `still_no_match`, `declined`, `cut_off`, `error`) is stored even on success and logged as "Edit repair attempt" with the run id. **A create of a path that exists fails as `create_exists`** and is never repaired. Existence is read from the repository tree (`fetchFileTree`, which now reports GitHub's `truncated`), with one direct read when the tree is truncated, empty or unreadable (`makeExistsCheck`); when neither can answer, the create fails as `other` rather than risk an overwrite. A delete of a missing path still succeeds and records `deleteMissing`. `contextTruncated` marks a failed file whose context was cut on any of the three paths (plan, keyword, graph). `FILE_OP_OUTPUT_RULES` gained two rules (every search matches the original file, never an earlier hunk's result; `create` only for a new path), and both agents' system text is the one `OUTPUT_CONTRACT` constant. A suggestion with any failed file is still never committed in part. **Real paths (Edit reliability 2).** Both generation prompts carry a "Files in this repository" block (`services/repoPaths.ts`, pure): with a plan, every file in the planned folders, files whose name matches a title word, then the top two levels (folders end in `/`); without one, the top two levels then the rest by work item words. Capped at **300 lines and 12,000 characters**; lockfiles, build output, vendored, generated (the preview's `ignore.lockfile`/`ignore.generated`, via `excludedFromFileList`) and binary files are left out; one line says when the list is partial, which GitHub's `truncated` (`githubTree`, now read) always forces. The planner keeps its 600 paths and is told when the tree was truncated. The tree is fetched once per run (`treeOnce`) and shared by the planner, the block, the create check and the path repair. **An edit to a path that does not exist** is offered up to 5 real candidates (`pathCandidates`: same path under a sub-folder, same name elsewhere, same stem with a paired extension; never a path already in the change set) in one call (`buildPathRepairInstruction`, 60,000 characters of candidate content, larger ones named only). The answer is accepted only for an offered path whose hunks all match it exactly once with no overlap; otherwise the file stays `missing_file`. A file gets the path repair or the search repair, never both. Ranking reads the move as a "Kandryn note" in `renderChangeSet`; the reviewer sees `describePathRepair`'s amber line on the applied file, or "Similar files:" under the missing_file sentence. The reviewer sees `describeApplyReason`'s sentence with "Re-run this item." and the file named under it; a null reason shows the old generic text. **Veria's and Narratia's failure codes live in the same column** under `veria`/`narratia` (`postCommitClaim.withAgentFailure` replaces that agent's entry and removes it on success), so the failure line survives a reload; the client keeps them out of the generation Failed tabs (`POST_COMMIT_AGENTS`). **A declined request** (Anthropic `stop_reason: "refusal"`, OpenAI `finish_reason: "content_filter"`) is detected in one place, `failureCopy.throwIfDeclined`, called after every generation, test, Veria, runbook, mockup and behavior-table call, and maps to `declined` (`mockup_declined`/`behavior_declined` for the two preview steps). **Since the run-page follow-up to PV-1, `agent_failures` stores `{agent, code}` only** (`failureCopy.classifyAgentFailure`); the raw message is logged with the run id. Rows written before carry `message` and are served as `unknown`, never echoed. **The list is written inside `generateAndPersistSuggestions`, on every generation** (first run and regeneration against a revised plan), so a regeneration REPLACES it: an agent that succeeded this time loses its Failed tab. A **ranking** failure is stored in the same column under `RANK_FAILURE_AGENT` (`synthesia`), which the client splits out (`splitFailures`) and renders as "Not scored", never as a Failed tab. **When ranking fails the suggestions are stored unscored**: `score`, `recommendation` and `score_breakdown` null, a rank `stage.failed` with the failure code, and `pickAutoCommit` refuses an unscored suggestion, so an auto-commit run finishes uncommitted with its suggestions for review. Suggestions are read `ORDER BY score DESC, id ASC`, so two unscored ones keep agent order. Runs from before this change may hold the old invented rank-position score (`suggestions.length - i`) and cannot be told apart from real scores.

### Error-handling conventions
- Express 5 auto-propagates async throws → global handler in `app.ts` returns `{ error }`. Use try/catch only to return a non-500.
- Typed errors → HTTP: `PlmError` → 424 (`not_connected`) / 502; `RunError` → its `.status`; `AIFormatError` → 422.
- **A run row leaves the server through `publicRun`** (`services/failureCopy.ts`). `runs.error` can hold a Drizzle "Failed query: …" with its params (run 47 showed SQL and a user id on screen); the response carries the fixed sentence in `error` and `{code, sentence, action}` in `failure`. A new route returning a run row must wrap it too.
- **Unique-constraint (pg `23505`) → 409.** Drizzle wraps the pg error in `DrizzleQueryError`, so the SQLSTATE is on **`err.cause.code`**, not `err.code` — the global handler and route catches check both. Routes also pre-check (e.g. duplicate project binding) for a friendlier message + `existingProjectId`.
- **Logging:** never `console.log` — `req.log.*` in handlers, `logger.*` elsewhere. **Rate limit:** only `POST /api/tasks/:taskId/suggestions` (20/min).

---

## 10. UI/UX — the app (`/app`, dev-copilot)

**Shell** = `AppShell`, which composes **six** layout components and four providers.
**There is no `Sidebar.tsx`.** This section described one in detail until
2026-12-02; the file does not exist and the features it listed (a ⌘K task search,
Azure/Jira status dots, a theme toggle) are not in the components that replaced it.
Read the real ones before trusting any older description:

| Component | What it is |
|---|---|
| `CommandRail.tsx` | The narrow icon rail on the left. Logo to Dashboard, then **Repositories, History, Reports**, with Help, Settings and an account menu at the foot |
| `TopBar.tsx` | A thin bar across the top; carries a link to the in-app guide. Slot-filled per page via `TopBarContext` |
| `TabBar.tsx` | The open-views chips, with an "Open a view" menu. Still driven by `TabsContext.open(href)` |
| `ContextPanel.tsx` | The project panel: Board, Runs, Repository, Bugs, Manage. **The GitHub and Jira credential hints live here now**, not on a rail |
| `RightPanel.tsx` | The contextual right-hand panel (All / Open / Bugs), via `RightPanelContext` |
| `ReportsSidebar.tsx` | The Reports section's own nav |

Global `Toaster`. Routing = **wouter**, data = **TanStack Query** + a plain-`fetch`
client. **The workspace nav is Dashboard / Repositories / History / Reports** —
Tasks is no longer on it, and Reports was never in this file.

### Design language
**Rewritten 2026-12-02: every value this section carried was stale.** It
described a dark-default, teal-accented palette. The app is now **light by
default with a blue accent**, and the old token names survive only as aliases,
which is why they still grep while their values do not match.

- Tokens live in **`src/index.css`**, in a single **`:root`**. There is **no
  `.dark` block**: the only mention of `dark` is the Tailwind
  `@custom-variant` on line 6, so the "dark is default, light mirrors" note was
  backwards.
- The real base palette is the **`--c-*`** set: `--c-bg:#ffffff`,
  `--c-surface:#f7f8f9`, `--c-raised:#f0f2f4`, `--c-border:#e2e5e9`,
  `--c-ink:#141618`, **`--c-blue:#1a56db`**, plus `--c-green` and
  `--c-amber` with their `-bg` pairs. There is no red token (removed
  2026-12-16, see §15 Run safety leftovers).
- **The old names are aliases now**, not literals: `--bg-surface:
  var(--c-surface)`, `--hairline: var(--c-border)`, `--text-primary:
  var(--c-ink)` and, the one most likely to mislead, **`--accent-blue:
  var(--c-blue)`** — a name that was called "misnamed" for being teal and is
  now accurate. `--bg-app` is a literal `#ffffff`.
- Fonts **Inter** + **JetBrains Mono**.
- `src/styles/tokens.css` still exists and **nothing imports it**. The old
  warning here said not to re-point at its "legacy blue palette"; the live
  palette is blue, from `index.css`, so that warning now reads as the opposite
  of the truth. Treat the file as dead until someone deletes it.

### CommandRail (`components/layout/CommandRail.tsx`)
The left rail, and **the file that replaced `Sidebar.tsx`**. Monochrome
single-colour icons, muted, brightening on hover and active. Top to bottom: the
logo, linking to Dashboard, then **Repositories, History, Reports**; at the foot,
**Help**, **Settings** and an account menu.

**What the old `Sidebar.tsx` description claimed that is now nowhere:** a
Projects switcher, a repository switcher, a "New task" button, a ⌘K task search,
Azure and Jira status dots, a theme toggle, and a Tasks entry in the nav. The
project switching and the credential hints moved to `ContextPanel.tsx`; the rest
has no equivalent in the current shell. A 2026-12-02 pass replaced the §10
shell paragraph but left this subsection standing, so the file described a
deleted component twenty lines after saying it did not exist. If you find
another description of a `Sidebar`, it is this one's sibling and it is wrong.

### TabBar (`components/layout/TabBar.tsx`)
Renders open views as tab chips (icon + label + close ✕) with a "+" dropdown to open Tasks/Repositories/Dashboard/History/Settings. `open(href)` focuses an existing tab or opens a new one.

### Routes & pages (`src/App.tsx`)
| Route | Page | UX |
|---|---|---|
| `/dashboard` | `dashboard.tsx` | Stats overview via `useGetDashboardStats()` → **`GET /api/stats/dashboard`** (not `/api/dashboard/stats`, which this file claimed until 2026-12-02 and which does not exist) |
| `/projects/new` | `new-project.tsx` | **3-step wizard**: Name → PLM project → Repository. Stepper header (check/active states). Step 2 = provider toggle (Jira/ADO) + live project list (skeletons; not-connected → link to Settings; error; empty). Step 3 = repo list (empty → connect link), plus one line: "Next you can add documents for background (optional)." Create → **Project settings → Knowledge with `&welcome=1`** (the optional post-create document step), not the board. **On 409 duplicate → "Already connected" toast + "Open project" action** (unchanged). |
| `/p/:projectId/board` | `project-board.tsx` | **Kanban**: header (name, provider·key, N items, last-synced) + actions (Runs, Sync, New item). Epic **filter pills**. 4 columns: Open(+blocked)/In progress/Review/Done. Cards: type badge, externalId, title, plmStatus, external PLM link, **scheduled clock badge**; hover actions **Break down** (epic/story) and **Run** (non-epic). States: loading skeletons, empty ("Click Sync…"), error. |
| `/p/:projectId/runs` | `runs.tsx` | Runs list — rows (title, #id, trigger, time, status badge, cancel ✕ for scheduled/queued); live-refresh while any run is active; empty state; click → run detail |
| `/p/:projectId/settings` · `/projects/:projectId/settings` | `ProjectSettingsPage.tsx` | **Project settings**, tabbed on `?tab=` (same read-once pattern as the user Settings page — the URL is not rewritten on switch). **General** = name, PLM binding, confidence threshold, segregation of duties, model pinning, governance link, repository, delete. **Knowledge** = `components/knowledge/KnowledgePanel.tsx` — the single home for project documents (0041). A drop zone + **multi-file** picker builds a **queue** (one row per file: name, size, type select, title, remove), with a "Type for all" select above it; client validation flags a bad file *on its row* and never blocks the others. Uploads run **3 at a time** with per-row progress (XHR `upload.onprogress` — `fetch` cannot report request progress in Safari), states queued → uploading → processing → done/failed; a done row leaves the queue for the table, a failed row stays with a **Retry**. Below sits the **documents table** (Title, Type, File, Size, Status, Chunks, Added, Actions) sorted newest-first, sortable by header, polling every 3 s only while a row is pending or parsing. Actions are two icon buttons: **Change** (pencil → Radix dialog: rename, retype, optionally replace the file) and **Delete** (trash → Radix alert dialog; the confirm button is neutral, not red). The pure logic — `validateFile`, the queue reducer, `sortSources`, the display helpers — lives in `lib/knowledgeQueue.ts` so it can be tested (a `.tsx` cannot be). A storage misconfiguration shows an amber banner and hides the add area; the table still works. Both path shapes render the same page. `GET /projects/:id` is **owner-only**, so for a non-owner team member the General tab is hidden and only Knowledge opens — it has its own server-side rule and must not lose the read access 0041 granted. With `?welcome=1` the Knowledge tab shows the optional post-create banner: "Add project documents (optional)", primary **Skip for now** → board (label becomes **Continue to board** once a document exists), secondary **Add documents** → scrolls to and focuses the upload area. The banner is driven **only** by the URL flag — nothing is stored, reloading shows it again, opening the tab normally never does. Storage unconfigured ⇒ no banner, straight to the board. **UI style** = `components/uistyle/UiStylePanel.tsx` — the project's read-only UI style profile (0042): a status chip (Ready / Analyzing / Out of date / Not applicable / Failed) with the commit it was read at, a **Re-extract** button, an **enabled** switch (whether runs carry it), and a **UI location** select when more than one UI root was found — changing it re-queues the extraction, because the tokens on the row describe the old root. Below, collapsible sections: framework + libraries, design tokens as **swatches grouped light/dark** (a token declared under `.dark` is the dark value of the same name, so one list would put two colours under one label), the components table (name, group, import path, used-by — **"not measured"** when no graph is servable, never a faked count), conventions, and exemplar files. Each value hovers to its evidence (`src/index.css:14`). Extraction warnings render in **amber**; the swatches show the customer's own colours as data, which is the one place colour outside the token set is allowed. The display logic — `statusLabel`, `isSettling`, `groupColorsByScheme`, `swatchColor`, `orderComponents`, `evidenceLabel` — lives in `lib/uiStyleView.ts` for the same reason `knowledgeQueue.ts` does. A non-owner team member reads the tab and sees the controls disabled (`canEdit: false`). |
| `/p/:projectId/knowledge` | — | **Redirect** to `/p/:projectId/settings?tab=knowledge`, query string preserved so `welcome=1` survives. Kept so older links and bookmarks still land in the one place documents live. |
| `/integrations/jira/link` | `JiraLinkPage.tsx` | **Connect a Jira account** (0043, PR-B). Reached from the Kandryn panel inside Jira — **no navigation entry**, because without a code in hand the page is a dead end. One text field, a Connect button, and an amber warning: "Only enter a code that you generated yourself in the Kandryn panel in Jira. Never enter a code someone sent you." **The page never reads a code from the URL** and never prefills one — a guard test asserts the source contains no `useSearch`, `URLSearchParams`, `location.search`/`hash` or `window.location`, because a prefilled field looks like a convenience in review and silently restores the attack the typed code exists to prevent. Every failure shows **one neutral sentence** ("That code did not work…") whatever the cause, matching the server's uniform contract; only a **409** gets its own words, and they describe the account, never the code. Success reads "Connected. Go back to Jira and choose Check again." Below, the user's connections with **Disconnect**, empty state "No Jira accounts connected.", plus loading and error-with-retry. The state machine and copy live in `lib/jiraLink.ts` so they can be tested; amber for cautions, **never red**. |
| `/p/:projectId/governance` | `GovernancePage.tsx` | Read-only governance-policy summary, linked from the General tab |
| `/runs/:runId` | `run-detail.tsx` | Run workspace — status badge, run info card (trigger, auto-commit, scheduledAt, refinePrompt, error, PR link; the **Context** cell reads the manifest and shows "2 parent items · 1 document · UI style r3"), **polls while in progress**, then the **Activity** timeline (0044, `components/runs/RunTimeline.tsx`) for every run that has started — the same component live and in replay — then suggestion cards (agent, Recommended badge, score, filePath, explanation, code, **Commit**), then the **Change preview** card (PV-1, `components/runs/ChangePreviewCard.tsx`, logic in `lib/changePreview.ts`) for the suggestion the diff viewer is showing — which is why `DiffViewer` gained one optional `onSelect`: the selection is its own state and the card has to sit outside it. Opening the card's interface row shows **`ScreensDetail.tsx`**: the style changes table (swatches only for a strictly parsed colour, contrast as "meets AA"/"below AA", an amber line when a token was replaced by a literal), then the **screen mockup** block, every state of which is decided in `lib/screenMockup.ts`. The drawing is shown **only** by `ScreenFrame.tsx` as `<iframe sandbox="" srcDoc=… referrerPolicy="no-referrer">`, with the head (charset, CSP, one style block of the project's own light tokens) built in `lib/screenFrame.ts`; `components/runs/screenFrame.guard.test.ts` fails the build on `allow-scripts`, `allow-same-origin`, an iframe `src`, an iframe anywhere else, or innerHTML in those components. The mockup is labelled an illustration, never blocks a commit and never affects ranking. **Every drawing is laid out 1024 wide, at the height of the larger of its two `heightPx` hints** (720 with none), and only scaled, so Before and After always wrap the same way. The column shows **one thumbnail** (After by default) scaled to the column, at most **320px** tall with a page-drawn fade when cut, with a Before | After two-button switch above it (hidden when there is no before, which shows the "New in this change" line instead), a "1 of N" pager when there are several screens, and the whole thumbnail is a button named "Open larger". The large view is a dialog **95vw by 90vh** (`LARGE_VIEW_DIALOG_CONTENT`): Switch mode shows one frame at natural size with the same switch and Left/Right arrow flipping; **Side by side** is offered only when the body is at least **1245px** wide (both frames at 0.6 or more), remembered in component state. The frames never scroll (`overflow:hidden` in the head we write); a sandboxed document cannot report its height, so the hint sizes it and a low estimate cuts the bottom off. The Changed outline is widened by the inverse of the scale (`markOutlinePx`), fixed at the frame's first measurement (`settledOutlinePx`) with After not loaded before it, so After's `srcDoc` is written once and never rewritten after load (run 50 showed After blank while Before, never rewritten, drew) and its label sits above the element, absolutely positioned, with 28px reserved at the top of both states. The layout math, the switch, the pager and the mode rule are pure, in `lib/screenFrame.ts` and `lib/screenMockup.ts`. Each screen's state (`screenView` in `lib/screenMockup.ts`, stored `state`, else `isNew`, else the shared rule over the change's file ops, so an older stored drawing renders by the same rule and a stored Before on a created file is ignored): **New screen** is one picture with "Everything shown is added by this change.", no switch, no side by side, no highlights; **Removed** is one picture of the file as it was; **Changed** is Before and After with highlights, except that two identical drawings with no marks show one picture and "No visible difference was drawn for this screen. The change may affect behavior only." Two identical pictures are never shown. The state chip is on the thumbnail and in the large view, and the card's areas line reads "Screen (new)" or "Screens (1 new, 2 changed)" (`screensAreaLabel`). After a commit that re-applied an edit, `refreshPreviewAfterCommit` (best effort, after the commit) recomputes the style changes and marks a ready mockup or table `outdated`, shown as an amber line. A suggestion that did not apply gets an amber line on the card, no style changes and no draw button. Opening the **Business behavior** row shows its file list, then **`BehaviorDetail.tsx`** (states in `lib/behaviorTable.ts`): on request, a table of Scenario / Before / After / Criterion / Basis, rendered as React text (no markup from the reply, so no frame), under the fixed line that the values are Kandryn's reading and nothing has been run. An unknown value reads "Not established" in muted italic with its note, never blank; After is bold, Before regular, so the two differ without colour; concerns sit above the rows in an amber block titled "Worth checking before commit" ("Worth checking" once the run is committed), led by our own count line ("N things to check.", plus one fixed sentence when any is likely), with no per-concern Expected chip; when the table has a likely concern the mockup shows an amber line above its frames saying the drawing shows intent; changed elements in After carry a dashed `Highlight` outline and a "Changed" caption, from the frame head; both "Open larger" dialogs keep their title and close button in view while the body scrolls (`lib/dialogLayout.ts`); "AC n" shows the criterion on focus or hover; under the rows one coverage line reads each criterion as shown, partly shown (every row has an unknown value) or no scenario, amber for the last two and never "met" or "passed"; assumptions and unread files follow; "Open larger" is a Radix dialog with a real table, rows grouped under their criterion's text, "Other behavior" last. Never blocks a commit, never affects ranking, available on a committed run too. Then **TestStage** once succeeded + committed. **On a page at least 1160px wide** (760 left column + 380 + 20 gutter; a 1380px window with the rail and project panel) the Change preview card moves to a sticky right column 380 to 560px wide, starting level with the first thing under the info strip (the agent line or Activity), stuck 16px from the top, scrolling inside itself with its header pinned when taller than the window; the rule and the reading order live in `lib/runPageLayout.ts`. A failed agent gets its own **Failed** tab carrying the server's sentence and action; an unapplied suggestion's tab says **Did not apply**; a sole candidate under 5/10 shows **Only candidate** instead of REC (display only; `lib/runFailures.ts`). The timeline owns its own fetch and polling, so the page passes it a run id and nothing else; all of its logic lives in `lib/runTimeline.ts` because a `.tsx` cannot be tested |
| `/tasks`, `/tasks/new`, `/workspace/:taskId` | redirect | **Legacy** single-task flow, closed in TA-8: each redirects to `/dashboard`, and nothing in the shell links to it. `tasks.tsx`, `new-task.tsx`, `task-detail.tsx` and `WorkspacePage.tsx` are still in the tree, unrouted |
| `/tasks/:id` | `legacy-task.tsx` | Read-only view of one of the caller's own project-less tasks, with an amber notice that the flow is closed |
| `/workspace/:taskId` | `WorkspacePage.tsx` | **Legacy** 3-column workspace (uses `components/workspace/Stepper.tsx`) |
| `/repositories`, `/repositories/:id` | `repositories.tsx`, `repository-detail.tsx` | Repo list + detail with the detected stack panel (`components/dc/StackBadge.tsx`) |
| `/history` | `HistoryPage.tsx` | Past activity |
| `/settings` | `SettingsPage.tsx` | **Two tabs, split by who owns the decision (0046), plus Audit log.** **Workspace** (`?tab=workspace`, team members only): the agent source and the personal-credentials policy (`WorkspaceAgentsSection`), then `TeamTab` with members, invites, roles and the workspace credentials — agents, repository access (GitHub and Azure Repos), trackers, documentation. Readable by every member as status only; **writes are admin-only and enforced on the server**, not by hiding a control. **My account** (`?tab=account`): an identity block (workspace, role), then the person's own credentials, shown only when the workspace policy allows them and replaced by one line when it does not. `?tab=team` and `?tab=personal` still resolve, so old links and bookmarks land where they meant to. A user with no workspace sees My account alone, exactly as before |
| `/help` | `HelpPage.tsx` | **The in-app guide for people who execute runs.** Static content in the bundle: `src/help/content.ts` is the typed section array, `src/help/filter.ts` the pure filter/outline/link logic (a `.tsx` cannot be tested), `HelpPage.tsx` the markup. Outline plus anchor scroll, a client-side filter over titles and step text, and a "Where you are" link per section; the outline collapses to a select below 900px. Reached from the rail's Help icon, a Help link in the TopBar, and one quiet line in the board's empty state. No modal, no auto-open, no stored dismissal. **Any screen change changes the guide too:** `src/help/content.test.ts` fails the build when a label the guide quotes no longer exists in the app (allowlisting only strings that are real on screen but not literals here, each with its reason), and also guards against a model vendor name, an em dash, a duplicate anchor and a link to a route `App.tsx` does not declare. The **Roles and permissions** section (TA-8) is generated from `shared/types/teamRoles.ts`; `services/teamRoles.test.ts` (api-server) checks every row against the capability rules, so a rule change without the page fails the build |
| `/sign-in`, `/sign-up` | Clerk pages (simplified, see §5) | Declared with a `:rest*` sibling each so Clerk's own sub-routes resolve |
| `/reports`, `/reports/:tab` | `ReportsPage.tsx` + `pages/reports/` | **The whole Reports section, undocumented here until 2026-12-02.** `ExecutiveReports.tsx` and `AdminReports.tsx` with their `managerPanels.tsx` / `adminPanels.tsx`, over the ~20 `/api/reports/*` endpoints in §8 |
| `/runs/:runId/report` | `run-report.tsx` | A single run's printable report |
| `/invite` | `AcceptInvitePage.tsx` | Accepts a team invite (`POST /api/invites/accept`) |
| `/setup` | `TeamSetupPage.tsx` | First-run workspace setup (`POST /api/teams/bootstrap`) |
| `/p/:projectId/repositories`, `/p/:projectId/repositories/:id` | same pages as the unscoped pair | Project-scoped repository list and detail |
| `/` | — | Root; resolves to the dashboard |

### Key dialogs/panels
- **RunPanel** (`components/runs/RunPanel.tsx`, Sheet) — refinement textarea, **auto-commit** checkbox (off by default), **Schedule for later** checkbox → `datetime-local` (default +1h, ≤30d), footer **Run now** / **Schedule run**. **Run now navigates immediately** (0044 PR3): the create call answers `202` with the run id, the execute call is fired **without `await`**, and the reader lands on the live timeline instead of watching a spinner in the dialog for the length of the run. Schedule → toast + refresh the board's scheduled badges.
- **NewItemDialog** (`components/workitems/NewItemDialog.tsx`) — type (epic/story/task/bug), parent (epics/stories), title, description, acceptance criteria, **"Also create in Jira/ADO"** toggle.
- **BreakdownDialog** (`components/workitems/BreakdownDialog.tsx`) — calls breakdown on open (loading), shows editable proposal rows (checkbox, type select, title, description, AC bullets), batch **"Also create in PLM"**, creates approved children under the parent.
- **SequenceDialog** (`components/sequence/SequenceDialog.tsx`, 0038) — the run-order gate, on the **Radix dialog** so focus trapping, Esc and aria come from a primitive that already gets them right. Step 1: findings (severity in **words** as well as colour) + "Do this first". Step 2: impact, reason category, free-text reason, acknowledgement checkbox. Warnings use the **amber** token — never red; this is a caution about ordering, not a failure. Closing posts `canceled`, opening a blocker posts `heeded`. The submit rule lives in `lib/overrideReady.ts` (extracted so it can be tested — a `.tsx` cannot be, since the dev-copilot runner strips types but does not compile JSX) with its minimum pinned to the server's by a test.
- **RunOrderView** (`components/board/RunOrderView.tsx`) — open work grouped into waves, cycle group separate. A board view toggle, not the legacy `/tasks` page, because `run-order` is project-scoped. The board's "Waits on PAY-A" chips come from the **same single call**, so there is no request per row.
- **SequenceDecisions / SequencePolicySection** (`components/settings/`) — the Decisions sub-view on the audit tab (detail drawer + CSV export) and the admin-only policy radio on the team tab.
- **TestStage** (`components/tests/TestStage.tsx`) — **Generate tests** → editable test **script** (filePath + code, framework badge, Regenerate, **Commit to PR**) + **test cases** (Given/When/Then checkbox rows, **Push to PLM**; blocked with a note + **Push item to PLM** promote button when the work item isn't PLM-linked). Generated cases + script persist on the committed suggestion (`suggestions.test_cases`/`test_script`, migration `0012`), so the run detail **rehydrates** them on reload; per-case PLM push status (`plmKey`/`plmUrl`, stored on each `test_cases` entry) shows as a **Pushed · KEY** badge across reloads. Regenerate replaces both and clears push status.

### Contexts + client
**Eight contexts, not the three this file used to name.** `ConfigContext` (loads
`/api/config`; `isAzureConnected`/`isJiraConnected`), `RepoContext` and
`RepositoryContext` (**two separate files** — check which one a component takes
before adding a third), `TabsContext` (tabs), `ActiveProjectContext` (the project
the shell is scoped to), `TeamContext` (workspace and role), `RightPanelContext`
(what the right panel shows), `TopBarContext` (per-page TopBar slots). API client = `src/services/api.ts` — `request<T>` + **`ApiError { status, body }`** (now carries the parsed error body), relative URLs, covering repositories/tasks/projects/work-items/runs/tests. Toasts via `hooks/use-toast` (+ `ToastAction`).

---

## 11. UI/UX — the marketing website (`/`, Next.js)

`website/` — Next.js 15 **static export** (`output:'export'` → `out/`, `trailingSlash:true`), app router. Sans-serif design; fonts **Archivo** (display/body) + **JetBrains Mono** (mono). Layout wraps: `SiteHeader`, `CtaBanner`, `SiteFooter`, plus JSON-LD (`organizationLd` + `softwareApplicationLd`). Pages: see the route map in the redesign block below (34 routes); metadata routes `sitemap.ts` / `robots.ts` / `opengraph-image.tsx` (both metadata routes need `export const dynamic = 'force-static'` under static export). Central copy is **final** in `lib/site.ts` (`SITE`, nav, FAQ, steps, benefits, security rows). Contact/Request-Access + Book-a-Walkthrough → `POST /api/contact` → `emailService` (Resend) → `arvind.kandula@venakaninfo.com` + `accounts@venakaninfo.com`. Waitlist → `POST /api/waitlist`. **Marketing copy must avoid fabricated metrics/traction** — product-fact/directional framing only. Build: `cd website && npm install && npm run build`.

**Phased redesign, complete 2026-11-30.** The site was rebuilt in six phases
against a founder brief. What a later session needs to know:

- **Route map.** `/` · `/platform/{business-domain-context,review-governance}` ·
  `/how-it-works` · `/integrations` · `/industries` plus six detail pages under
  `government/health-human-services`, `government/public-safety`, `retail`,
  `banking-financial-services`, `property-casualty-insurance`,
  `health-insurance` · `/use-cases` plus `implement-a-business-rule`,
  `change-an-operational-report`, `update-a-workflow`,
  `review-against-requirements` · `/university` plus
  `choose-your-first-business-change`, `from-context-to-code`,
  `evaluate-a-governed-pilot` · `/resources` plus `quickstart`, `pilot-guide`,
  `changelog` and three guides (`acceptance-criteria`, `scope-a-work-item`,
  `require-the-security-check`) · `/faq` · `/company` · `/contact` · `/trust` ·
  `/privacy` · `/terms`. 34 routes in the sitemap. Check the sitemap against
  the page files, never against itself: three real pages sat outside it for
  weeks because the audit compared it with itself
  (`grep -rln canonical app --include=page.tsx`). Twelve permanent redirects live in
  `website/vercel.json`, because `redirects()` is unsupported under
  `output: 'export'`. `/pilot` and `/pilot-guide` moved; `/resources` keeps its
  `#quickstart` and `#changelog` anchors and links forward.
- **Tokens: `website/app/globals.css` `:root`, and nowhere else.** The palette
  is the wordmark's blue (`#1D4E76` in `public/logos/logo-slate.svg`), with the
  whole ramp generated at that hue. A token named for a hue it no longer holds
  is how a palette starts lying about itself, so the pale layer is
  `--color-wash`, not `--color-mint`. Cautions are amber; **no red anywhere**,
  and status always carries its word as well as its colour.
- **Every number on the site comes from `website/lib/examples/`**, with six
  assertions in `website/scripts/examples.test.ts`. Run them with
  `node --experimental-strip-types scripts/examples.test.ts`. There is no test
  runner in `website/` and adding one for six assertions was not worth a
  dependency. A page must never restate a figure the fixture does not produce.
- **`docs/marketing-claims.md` is the claim ledger**, keyed a to r plus s to z,
  each row verified against code rather than against this file. A row goes in
  **before** copy about that feature is written: rows `y` (how two proposals
  are ranked) and `z` (generated test cases), and the extension to row `l`
  (what fails the security gate and whether it can be waived), were all added
  that way. Row `y`'s weights are deliberately unpublishable, because a prompt
  instruction to a model is not a measurement. Three rows the
  brief itself got wrong, and the wording the ledger forces: the repository
  index refreshes **after a Kandryn commit** and is drained on a five-minute
  dispatcher tick, not "as commits land"; there is **no configuration switch**
  for competing proposals, they simply need a key for each provider; and the
  post-commit review, security scan and runbook are each **started by a
  person**. Rows q, v and w are shipped in code and not live: do not publish.
- **`docs/site-redesign-handoff.md` is the document to read first**: route
  inventory, where the tokens, fixtures, ledger and copy gate live, the final
  verification results, and every open item with its file and line.
  **`docs/site-redesign-progress.md`** is the phase log behind it.
- **`cd website && npm run check:copy`** fails on a model vendor name outside
  `website/scripts/copy-allowlist.json`, on an em-dash regression in
  `lib/site.ts` against a ceiling, and on a list of non-allowlistable
  overclaims. It is **not wired into `build`**. `npm run lint` is `next lint`
  with no ESLint config and drops into an interactive prompt, so it cannot run
  unattended; `npm run build` does the typecheck.
- **Two site-wide strings were repointed at the positioning (2026-12-01).**
  `SITE.tagline`, rendered in the footer brand column of every page, read "An
  AI delivery assistant for teams whose backlog is bigger than their week."
  from before the repositioning; it now reads "Deliver business improvements
  sooner, with the business context behind each change." Its length is
  constrained, not free: below 640px the footer is a two-column grid and the
  brand column is about 150px wide, so the full hero sentence ran to 6 and 7
  lines there. `app/opengraph-image.alt.txt`, the Next file convention behind
  `og:image:alt` and `twitter:image:alt` on the 22 pages that inherit the
  parent `openGraph`, carried the same stale line **and an em dash**; the
  em-dash pass never scanned it because it is a `.txt` and `check:copy`'s
  ceilings cover two `.ts`/`.tsx` files. Write that file with **no trailing
  newline**: Next reads it verbatim, so one puts a literal line break inside
  the `content` attribute of both meta tags.
- **Examples are labelled "Sample"**, the word "fictional" having been removed
  from the site on 2026-12-01 at the owner's instruction. The badge is
  `SampleTag` in `components/marketing/ui.tsx`, and the industry, use-case and
  guide pages open with "No organization, policy, rule or record named here is
  real", which leads with what is not real rather than with a label. No page
  may name a real customer, agency, carrier, retailer, bank or plan. Pricing
  figures appear nowhere.

**Positioning (2026-11-26):** Kandryn helps teams deliver business improvements
**sooner** by identifying, building and maintaining the **business context**
behind software changes. The homepage leads with that outcome and names the
mechanism; it does not lead with "Kandryn writes the code". Both halves have to
stay true, and "sooner" carries **no number anywhere on the site**, because no
measurement exists. Homepage order: hero, how business context speeds up
delivery, the sample change, where it fits, built to be reviewed, start with
one work item. `StagesSection.tsx` is no longer rendered by `app/page.tsx`; the
file is still in the tree.

**The claims example** lives in `website/lib/home.ts` as `HERO_PREVIEW` and is
labelled "Example" on screen. It carries **no company, no document name and no
section number**: it used to cite "section 4.2" and needed the word "fictional"
twice to defuse that citation, and removing the invented specificity was what
let the word go. The six-days-versus-three figures are a worked illustration of
a rule of a kind every claims operation has, not a customer's data. Never add a
real carrier, a real policy, a section number, or anything that reads as
regulatory interpretation; if a citation ever goes back in, a qualifier goes
with it. The one citation that remains, on the `ClaimsExample` panel below the
hero, reads "Claims Operating Guide (sample), section 4.2" and is followed by
"This excerpt is written for this page. It is not a real carrier document.",
which is the sentence doing the work. The interactive
sample below it (`components/home/ProductPreview.tsx` + `components/demo/*`,
data in `lib/site.ts` `DEMO_*`) is still the payments scenario and is
deliberately unchanged, so the hero card and the sample tell two different
stories until that is reworked.

**`/pilot/`** is no longer a page. Phase 5 folded it into `/contact`, and
`website/vercel.json` redirects `/pilot` to `/contact/?intent=pilot`;
`app/pilot/page.tsx` is deleted. The pilot form is `ContactView`, which reads
`?intent=` and shows a two-option intent radio. The intent is **not** the API's
`type`: that is a closed enum (`request-access` | `walkthrough`) on a handler
in `api-server`, so a pilot posts as `walkthrough` with the message's first
line reading "Pilot on one work item." Widening the enum needs an api-server
change and a deploy of the app project.

**Two copy rules, enforced:**
1. **Shipped claims only.** Every user-facing sentence about what Kandryn does must trace to a `SHIPPED` row in **`docs/marketing-claims.md`** — the claim ledger, which carries the evidence, the production caveats and the wording limit for each claim (file types, token budgets, "reference not authority", what the run manifest does and does not record). `PARTIAL` is written exactly as far as it is true; `IN PROGRESS`/`PLANNED` are not published. Add or move a row **before** writing copy about a feature. Its "Known gaps" section lists the claims on the live site that the ledger does not support, and the two FAQs deliberately not written.
2. **Marketing names no model vendor; disclosures still do.** `/trust/`, `/privacy` and `/terms` name Anthropic and OpenAI on purpose — removing a named processor would make those pages misleading. Everywhere else says the role ("the generation agents", "the model key you saved in Settings"). `cd website && npm run check:copy` (`scripts/check-copy.mjs`, read-only, no deps, **not** wired into `build`) fails on a vendor or model name outside **`website/scripts/copy-allowlist.json`**, which lists each kept line with its reason and matches on a line *substring* rather than a line number. It also holds an em-dash **ceiling** for `lib/site.ts` (a count, not a ban: the pre-existing ones stay, a new one fails). Both ceilings are now **0**: `lib/site.ts` and `app/trust/page.tsx` were cleared, so any em dash in either fails.
3. **No overclaims, and these are not allowlistable.** `check:copy` also fails on a claim Kandryn cannot support on any page, disclosure pages included: discovered policy, permanent memory, learning your business or domain, training on customer data, a "domain model", a knowledge base that grows, fine-tuning, and "Kandryn merges/deploys/approves". A disclosure page has no more business saying these than the homepage does.

`npm run lint` is `next lint` with **no ESLint config**, so it drops into an interactive setup prompt and cannot run unattended. `npm run build` does the typecheck.

---

## 11b. Jira app (Forge)

`integrations/jira-forge/` — the Jira Cloud app. A **standalone npm project,
outside the pnpm workspace**, like `website/`: the workspace globs are
`artifacts/*`, `lib/*`, `lib/integrations/*` and `scripts`, so a root-level
`integrations/` is not picked up. **It must stay at the repository root** —
`lib/integrations/*` *is* a glob, so moving it under `lib/` would pull it into
the workspace and break both installs.

**Phase 1 is read-only. A Run button, writes to Jira, a board view and Azure
DevOps are later phases.**

- **Custom UI**, not UI Kit: the docs never confirm UI Kit can call
  `invokeRemote`, and `@forge/bridge` must be bundled, so `build.mjs` (esbuild)
  writes `static/panel/{index.html,index.js,icon.svg}` — one directory, because
  the default CSP requires every script and asset to come from the same
  resource. `static/` is **gitignored**: `forge deploy` uploads what is on disk,
  so a deploy without `npm run build` ships a blank panel.
- `manifest.yml` **now carries `app.id`** —
  `ari:cloud:ecosystem::app/f593edde-9bc1-4f0d-8c98-ab8d85494979`, written by
  `forge register` and committed (`2c22b02`). This file said it "ships without
  `app.id`" until 2026-12-02, which was true before the register ran and is the
  opposite of what is on disk now. **So `forge register` is done**; see §14 for
  what that leaves. **`app.runtime` is required as well**,
  even with no Forge functions: `forge lint` refuses the manifest without it,
  and `nodejs24.x` is the recommended value. The Forge CLI also pins a Node
  **patch** floor (`^24.22.1` at the time of writing), so Node 24.16 is refused
  despite being the right major. Neither surfaces until lint rejects you.
  `permissions.scopes` is **empty** and must stay so.
  Uninstall is the `preUninstall` module (there is no
  `avi:forge:uninstalled:app` event), pointing at
  `/api/ext/jira/v1/lifecycle/uninstalled`.
- The panel reads the issue key from `view.getContext()`, which Atlassian
  documents as **not valid for authorization**. That is safe here only because
  the key is a **lookup term**: the site and the calling user come from the
  signed token, and the server searches only projects the linked user may
  already see. **Never** start sending the site, account or installation from
  the panel.
- Env: `FORGE_APP_ID` (from `forge register`; unset ⇒ every ext route 503),
  `APP_BASE_URL`, `JIRA_EXT_ENABLED`, `ALLOW_FORGE_DEV_ENV`.
- **Runbook: `integrations/jira-forge/README.md`** — register, deploy, install,
  tunnel, private distribution, and the design rules. Commands there need an
  Atlassian login and were never run from the sandbox.

---

## 12. Environment variables

| Variable | Critical | Notes |
|---|---|---|
| `PORT` | ✅ (local) | Local API port; Vercel manages the function |
| `DATABASE_URL` | ✅ | Supabase Postgres |
| `CLERK_SECRET_KEY` / `CLERK_PUBLISHABLE_KEY` / `VITE_CLERK_PUBLISHABLE_KEY` | ✅ | Clerk |
| `CRON_SECRET` | ⚠️ | Bearer for the dispatcher — **scheduled runs need it**; inline runs don't |
| `RESEND_API_KEY` / `WAITLIST_FROM_EMAIL` | ⚠️ | Email; without the key, email is a no-op |
| `APP_BASE_URL` | ❌ | Email link origin (default `https://app.kandryn.com`) |
| `ENABLE_DEMO_AGENTS` | ❌ | `true` adds mock agents (default off) |
| `AEGIS_FORCE_FAIL_PATH` | ❌ | Diagnostic fault-injection (default **unset**). When set, any changed file whose path contains this substring is forced to fail its Aegis scan → lands in `unscannedFiles` → **fail-closed block**. For reproducing the fail-closed gate on a real run; never set in normal prod. |
| `SUPABASE_URL` | ❌ | Supabase project URL for the private project-knowledge bucket (0041) |
| `SUPABASE_SERVICE_ROLE_KEY` | ❌ | Signs knowledge upload URLs — **never logged**. Unset ⇒ the knowledge routes 503 and the page says so |
| `KNOWLEDGE_BUCKET` | ❌ | Private bucket name (default `project-knowledge`) |
| `FORGE_APP_ID` | ❌ | The Forge app id (`ari:cloud:ecosystem::app/<uuid>`) from `forge register`. **Unset ⇒ every `/api/ext/jira` route is 503** — without it the token audience cannot be checked |
| `ALLOW_FORGE_DEV_ENV` | ❌ | `true` accepts DEVELOPMENT/STAGING Forge tokens while `NODE_ENV=production`. Default false — a developer install carries a real signed token |
| `JIRA_EXT_ENABLED` | ❌ | Kill switch for the Jira app. `"false"` ⇒ 503 before any token or database work |
| `RUN_EVENTS_ENABLED` | ❌ | Kill switch for the live run timeline (0044). `"false"` ⇒ `createRunEmitter` hands back the identity emitter and nothing is recorded. Run behaviour is identical either way |
| `GRAPHIFY_SERVICE_URL` | ❌ | Graphify microservice base URL (optional; enables server-side auto-indexing) |
| `GRAPHIFY_SERVICE_SECRET` | ❌ | Shared secret for Graphify microservice auth (`x-service-secret`) |
| `CONFIG_ENCRYPTION_KEY` | ⚠️ | **Was missing from this table entirely.** AES-256-GCM at rest for `integration_configs` (§6). Unset means every stored credential sits in the clear, and nothing warns you |
| `CORS_ALLOWED_ORIGINS` | ❌ | Declared in `lib/env.ts`; also absent from this table before 2026-12-02 |
| `GIT_PROVIDER` / `LOG_LEVEL` | ❌ | Read from `process.env` but **not declared in `lib/env.ts`**, so startup validation does not know about them |
| `SESSION_SECRET` | ❌ | **Declared and unused.** `lib/env.ts` lists it `critical: false` and nothing reads it: there is no `express-session`, no cookie-session and no signed cookie anywhere in the server. The "Session signing" note here implied a mechanism that does not exist |
| `KANDRYN_ANTHROPIC_API_KEY` / `KANDRYN_OPENAI_API_KEY` | ❌ | The platform credentials behind **Use Kandryn Agents** (0045). **Both** must be set or the option is unavailable and the server refuses to save it. Read only by `services/modelKey.ts`; never sent to a browser, never stored, never logged. Deliberately NOT named `ANTHROPIC_API_KEY`/`OPENAI_API_KEY` — see the row below |
| `KANDRYN_AGENTS_DAILY_RUN_CAP` | ❌ | Daily ceiling on Kandryn-funded runs, counted **per workspace** since 0046 (the workspace is what chose to spend Kandryn's money; a per-user cap on a shared decision lets a ten-person team spend ten times a one-person team). Falls back to per-user with no workspace. Unset, `0`, negative or unparseable = **off** (the default). Enforced at run creation in `routes/runs.ts`, beside the pending-run cap |
| `PLATFORM_ALERT_EMAIL` | ❌ | Where the model check (0055) emails a change or a new problem. Unset ⇒ a warning logged once per instance and the alert is logged only. Needs `RESEND_API_KEY` to actually send |
| `MODEL_<PURPOSE>` | ❌ | Operator override of one purpose's model (0055), e.g. `MODEL_RANKING`, `MODEL_AEGIS_ZDR`; purposes are `MODEL_PURPOSES` in `modelIds.ts`. Wins over the settings row and the default. The job keeps maintaining the row underneath, and a model-not-found on an overridden id flags nothing |
| `ANTHROPIC_API_KEY`/`OPENAI_API_KEY` | ❌ | **Read by nothing in this codebase**, but both provider SDKs default `apiKey` from exactly these names, and a JS default parameter fires on `undefined`. Setting either here silently funds any call whose resolved key is absent, with no record of it. Leave them unset. Real per-user values live in `integration_configs` |
| `GITHUB_TOKEN`/`AZURE_REPOS_TOKEN`/`ADO_*`/`JIRA_*` | ❌ | Fallbacks only — real values are **per-user** in `integration_configs` |

---

## 13. Key commands

```bash
pnpm run typecheck            # libs + all artifacts
pnpm run typecheck:libs       # composite libs only (run after editing lib/*)
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/dev-copilot run typecheck
PORT=3000 BASE_PATH=/api node artifacts/api-server/build.mjs               # esbuild bundle (verify API build)
PORT=3000 BASE_PATH=/app pnpm --filter @workspace/dev-copilot run build    # Vite build (needs PORT + BASE_PATH)
pnpm run test                 # every artifact's own test script (node --test), excl. mockup-sandbox
pnpm run db:migrate           # drizzle-kit push (prod additive: apply docs/db/*.sql in Supabase)
cd website && npm run build   # Next.js static export
```

---

## 14. Next-step candidates (known gaps — not yet built)

These are the natural next tasks; none are blocking today:
- **"States to design" (spec §7.3):** token-expired failure → banner linking to Integrations; **"Changed in Jira/ADO" conflict badge** + one-click re-sync; failed-scheduled-run **Re-run** action; richer empty states / "Queue work for tonight".
- **Work-item inline edit UI** — `PATCH /api/work-items/:id` exists (local edit; only `done` propagates to the PLM), but there's no board/detail edit form or drag-between-columns yet.
- **PLM status propagation beyond `done`** (e.g. mark In Progress when a run starts) — deferred; adds write scope.
- **Legacy vs. new flow** — the single-task flow (`/tasks`, `/workspace`, `taskActions.ts`, OpenAPI codegen) coexists with the project/board/runs flow; eventual consolidation.
- **Shell consistency** — this item referred to a `Sidebar.tsx` that **no longer exists** (see §10: the rail is `CommandRail.tsx`). Restated: the rail and TopBar are quiet; `TabBar` and the page headers have not been brought to the same register.
- **Git-provider auth errors surface raw.** A commit against an expired PAT
  renders GitHub's own string — `Bad credentials - https://docs.github.com/rest`
  — in the toast (**`run-detail.tsx:319`**; this file said line 297, which is
  now blank. Same shape in `TestStage.tsx:113` and `WorkspacePage.tsx:207`,
  both still accurate). It names neither the cause nor the remedy, and PATs
  expire by design, so this recurs for every pilot. A 401 from the git provider
  should read "Your GitHub token is invalid or expired — update it in Settings",
  with a link. Confirmed in production once already.
- **`github-sync` can overwrite a working PAT with a dead token.**
  **`routes/config.ts:166-173`** (this file said 105-110; the handler moved to
  line 148). It comments "Verify the token is usable", computes `ghRes.ok` on
  line 170 **only to pick the login name**, then calls `saveConfigs`
  unconditionally on line 171. **Re-confirmed live on 2026-12-02.**
  `useGitHubSync` runs once per browser session after sign-in, so a stale Clerk
  OAuth token can silently replace a PAT the user pasted. Only fires when GitHub
  social login is enabled for that Clerk user, which is why it has not bitten
  yet. Fix: make the save conditional on `ghRes.ok`, and do not downgrade a
  credential that already works.
- **Two Archivo weights are dead payload.** `website/app/layout.tsx:5` (this
  file said line 12) loads
  `['400','500','600','700','800','900']`, but the lighter type scale dropped
  800 and 900 from use — nothing on the site sets either. They still ship as
  `@font-face` rules and downloadable files (three subsets each: latin,
  latin-ext, Vietnamese). Removing the two entries is a real byte win; check
  for stragglers with `grep -rn "fontWeight: [89]00\|font-weight: [89]00"` in
  `website/` first.
- **A scheduled run can be stranded in `queued`, and nothing reaps it.** The dispatcher claims a due row to `queued` and then `await executeRun(id)` in the same invocation; if the function dies in between, the row stays `queued` forever, because the stuck sweep only looks at `running`. Pre-existing — 0044 PR3 added a sweep for stranded **manual** `queued` runs but deliberately left this one alone, because `runs.created_at` is when a scheduled run was *scheduled* (up to 30 days earlier), so the same predicate would reap one claimed a second ago. A fix needs a claim timestamp (a `claimed_at`, or reusing `started_at` set at claim time) rather than a cleverer predicate. **The two HITL resumes are no longer part of it** (RUN SAFETY f, 2026-12-16): dispatcher step 1c fails an approved or edited run still `queued` 10 minutes after the decision (`releaseStrandedDecisions`, timed from `approved_at` or the newest plan revision). A scheduled run claimed and then lost between the claim and `executeRun` is still unreaped.
- **Generation can still outlive the function.** `vercel.json` gives the API `maxDuration: 300`, and a run's whole pipeline executes inline in one request. A plan large enough that two models plus ranking take over five minutes is killed mid-generation, leaving the row `running` until the dispatcher's 20-minute sweep fails it with the same unhelpful timeout text. The fire-and-forget fix above removes the case where that happened in *seconds*; it does not raise the ceiling. A real fix is a resumable run (checkpoint after each agent, resume from the dispatcher) or a queue, which is its own piece of work. Until then the ceiling is a hard limit on plan size, and the symptom to recognise is a timeout on a run whose timeline stops partway through generation.
- **Old runs may carry an invented ranking score.** Until the scoring-fallback PR, a failed ranking call assigned `score = suggestions.length - i` (a lone candidate read 1/10 and was Recommended). New runs store such suggestions unscored (§9, Generation resilience), but rows written before cannot be told apart from real scores and were left as they are.
- **`regenerateFromPlan` reports success when every agent failed.** Unlike `executeRun`, it has no `raw.length === 0` throw, so a regeneration where both agents failed marks the run `succeeded` with zero suggestions (the Failed tabs do show, since failures are now saved on that path).
- **`GeneratingProgress` is largely superseded.** It shows *estimated* progress against the planned file list while a run is in flight; the 0044 Activity timeline shows what actually happened, in the same place. Both now render on an in-progress run. Retiring the estimate is a small, separate change — left alone here because PR3's brief was to add the timeline, not to remove what it makes redundant.
- **Inferred prerequisites were deliberately skipped** (Sequence Guard step 9). Every edge in `work_item_links` came from a tracker or a human; nothing in the dependency graph is a model guess. Building it means a `sequenceInference` team flag, `source='inferred'` links capped at `caution`, and evidence quotes that must actually appear in the item text.
- **Jira backlog rank is not synced**, so the `out_of_rank` finding is Azure-DevOps-only. Jira's rank is a LexoRank string on a per-site custom field, which needs a `/field` discovery request per sync — skipped for the weakest of the eight finding types.
- **`projects.confidence_threshold` default 0.6 is still uncalibrated**, and there is now one real data point against it: run #36 scored **exactly 0.6** and passed the gate (`score < threshold`), then failed on a hallucinated edit anchor. The signal called the plan marginal and was right. `runs.agent_failures` (0039) accumulates similar evidence — `SELECT agent_failures FROM runs WHERE agent_failures IS NOT NULL` says whether a dropped agent is a one-off or a pattern.
- **UI style profile: shipped, deterministic only** (0042). The profile is read by static parsing — postcss for CSS variables, `@babel/parser` for Tailwind and theme configs, a file-marker scan for UI roots — and nothing in the customer's repository is executed, imported or evaluated. A value that is not statically readable becomes a warning, not a guess. PR-B injects it into generation only, after planning, and only when the plan touches interface files. Later, if it earns its way: a model-written conventions summary, Figma token import, and a style-check agent that reviews a diff against the profile.
- **Jira app (Forge): phase 1 backend shipped (0043), panel not yet.** `forgeAuth`, the installation registry, the typed-code linking flow and the read-only issue endpoint are in, with the data-layer checks in `scripts/jiraext-verify/`. The `/integrations/jira/link` page shipped with PR-B and the Forge app with PR-C (`integrations/jira-forge/`, §11b). **What remains is not code, and is now shorter than it was:** `forge register` **has been run** and the resulting `app.id` is committed in `manifest.yml` (see §11b), so what is left is `FORGE_APP_ID` into Vercel, then `npm run build` (the panel's `static/` is gitignored, so a deploy without it ships a blank panel), `forge deploy` and `forge install` on a site. Until that id is set, every ext route answers 503. Nothing in the sandbox could run `forge lint`, `forge deploy` or `forge install` — the CLI needs a login — so the manifest is verified against the current docs and a typecheck, not against a real deploy. Deliberately out of phase 1: a Run button, any write to Jira, board or project pages, Azure DevOps, and a Marketplace listing. Two accepted limits, both recorded above: matching is by Jira **key** (a moved issue breaks until re-sync) and declaring a remote **forfeits "Runs on Atlassian"**. Open question for before any Marketplace step: **Atlassian's personal-data-reporting duties could not be verified** — the official API page 404'd during the investigation and only stale community threads were reachable, which disagree on whether an account id alone is personal data.
- **Domain context at connect (schema and extractor shipped; review and injection are not).** The plumbing shipped first: ancestor context (0040), uploaded reference documents with retrieval (0041), the UI style profile (0042). **PR 2a** added the schema and the review gate as database CHECKs (0052); **PR 2b** added the extractor, which writes `proposed` rules with evidence. What remains: **2c**, the review queue where a workspace admin confirms or rejects, and **2d**, injecting only `confirmed` rules into prompts. Until 2c exists the rows are inert by construction, and documents remain reference material, deliberately not authority.

### Domain context at connect — design notes

Backlogged, and now narrower than it was: most of the plumbing shipped. A run
carries its ancestor chain (0040) and retrieved passages from uploaded
documents (0041); the UI style profile is extracted, stored and injected into
generation (0042). What is left is the part that
needs a review gate — extracted **rules** (plus glossary, entities,
workflows) with evidence, `proposed`/`confirmed` status, and only `confirmed`
rules injected as authoritative.

Why it is still wanted: `stack_profile` is technical, the Graphify graph is
structural, and neither carries domain meaning. Run #32 on the PnC demo is the
evidence — Synthesia's own critique was that the agent "interprets 'policy
existence' validation as checking whether claims are returned rather than
explicitly verifying the policy exists". It had the code and the AC and still
got the domain wrong.

Sources by value: PLM epics/stories/AC first (already synced, already in
business language); then schema/migration/validator files, where invariants
live; then high-degree graph nodes; then README/docs, and optionally
Confluence/Notion — credentials already exist for runbook *push*, so reading
them as a *source* is free. Storage would be `domain_contexts` (scope, status,
revision, model, token cost) + `domain_rules` (statement, **evidence as
file:line or PLM key**, confidence, source, status, superseded).

The risk that drives the design: an extracted rule is an LLM inference. Stored
as fact and injected into every prompt, one wrong rule silently poisons every
later run — worse than no context, because it is confident and invisible. So:
evidence on every rule, a human review gate before first use, only `confirmed`
rules injected. Same move the confidence gate makes by parking a run at
`awaiting_review`, and the same reason 0042 extracts **nothing** with a model.

Two readings of "always verified", both worth building: is the context still
true (rules cite files; a commit touching them marks the rule `needs_review`,
mirroring how the graph goes `stale` and how 0042 marks a profile stale), and
is this task consistent with the context (pre-generation contradiction check;
post-commit diff check — a sibling to Veria and Aegis).

Scope caution: "full context of the app" will not survive a large repository
inside any sane token budget. Thirty rules a human confirmed beat five hundred
the model guessed.

Open questions, unchanged: project- or repository-scoped (leaning
project-scoped meaning with repo-scoped evidence, since repos get re-pointed);
review gate before first use (recommended yes); blocking at project creation
or background with visible status (0042 chose background, and that pattern now
exists to copy); a cost ceiling on the customer's own key; advisory or
enforcing on a confirmed-rule violation; who confirms rules; and which wins
when a work item's AC contradicts a confirmed rule.

- **Known adapter caveats:** Jira create maps `task → Task` (not `Sub-task`) with a best-effort `parent` link; ADO `commitChanges` uses `changeType:"edit"` (new-file adds may fail on Azure Repos — **GitHub is the primary, auto-synced provider**); test-case push requires a PLM-linked work item.

### Marketing site — claim-verification status

Every user-facing claim in `website/lib/site.ts` and `website/lib/home.ts` was
checked against the running product during the homepage rebuild and the
supporting-pages pass. Corrections already applied (do not reintroduce):

- **A run never reads parent work items.** `dbTaskToDevCopilotTask` does not map
  `parentId`, and the prompt receives exactly title, description and acceptance
  criteria. Copy claiming the epic or story above an item is read for intent is
  false; it was on `/how-it-works` and briefly on the homepage.
  **Superseded by 0040 (2026-10-19):** a run now *does* read its ancestor chain
  (see §9, Project context). No website copy was changed — nothing on the site
  currently makes the claim either way, so the pages stay correct. Before any
  copy is written about it, note the shape: the epic and story are supplied as
  background marked untrusted, the acceptance criteria still win on conflict,
  and the chain is capped at three hops and 1800 tokens.
- **Aegis is triggered per run, not automatic**, and its status check blocks a
  merge only once the customer requires it in a GitHub ruleset/branch
  protection rule or an Azure DevOps branch policy. Any sentence asserting that
  every change is scanned, or that High findings cannot reach main, is wrong.
- **Every agent runs on the customer's own model key.** Anthropic for Raptia,
  Synthesia, Veria, Aegis and Narratia; OpenAI for Fovea. Copy saying agent
  infrastructure needs no key from the user is wrong — six of seven paths 424
  without it.
- **Synthesia weights** are correctness 30, coherence 15, conventions 15, AC
  coverage 15, readability 15, minimal diff 10, reported out of 10 — six
  dimensions, not five, and not a 0–100 score.
- **Aegis does not cover all ten OWASP categories.** It scans one file at a
  time with no cross-file or manifest context, so broken access control and
  vulnerable-components are largely out of reach. The `(2021)` label is correct
  and must not be bumped to 2025 without changing the prompt in
  `aegisService.ts` **and** adding a taxonomy-version column — the stored
  category strings would otherwise mean two different things in one chart.

`HERO_STATS` and `STEPS` (and `DemoSection`/`StepsSection`/`PlugInSection`) were
deleted rather than corrected: the homepage rebuild left them with no
consumers.

`/resources` lost a featured guide, twelve resource cards and a monthly
newsletter for the same reason: none of the thirteen pieces of writing
existed. The cards rendered "Read →" as plain text with no link behind them,
each with a specific reading time, and the newsletter promised a monthly email
nobody sends. The page is now the quickstart and the changelog, both real.

Still open:

- **Done (`5916d50`): the three guides were written and the cards are back.**
  `/resources/acceptance-criteria/`, `/resources/scope-a-work-item/` and
  `/resources/require-the-security-check/`, with their spines in
  `website/lib/content/guides.ts` and each card's count read from the array it
  describes. The rule that produced them holds for any fourth: write the guide,
  then add the card. Cards first is exactly how the fabricated version
  happened.
- **Phase 3 design pass** — extending the homepage's one-idea-per-section
  pattern to `/how-it-works`, `/integrations` and `/trust`. Claims on those
  pages are now correct; their layout is not yet rebuilt. `/resources` was
  rebuilt alongside its content cut. (`/security` is **not** one of them: it is
  a `noindex` stub that 308s to `/trust/#boundaries`, not a page.)
- Everything here is **merged to `main`** as of 2026-12-02. The branch
  `claude/repo-setup-6osjsy` and `main` point at the same commit.

---

## 15. Common pitfalls

- **Team access 1 (TA-1, 2026-12-15): the shared read rule.** A project is readable by its creator when it is not shared, and when it is shared (`visibility='team'` AND `team_id` set) by a member of THAT project's workspace, with their `team_members` role. Never from `req.teamId` alone, and a creator who left a shared project's workspace loses it. Pure rule and capabilities in `services/accessCore.ts`, database half in `services/access.ts` (`projectAccess`, `runAccess`, `repositoryAccess`, `workItemAccess`, `readableProjectCondition`). A refusal is **404 with the missing-row text**, never 403 (`GET /runs/:id` and `/events` moved from 403). Reads return `capabilities` built from the write routes' CURRENT checks (writes are unchanged until later TA PRs, so most actions are still the creator's or the run owner's); the app reads them through `lib/capabilities.ts`, where anything missing means not allowed. `routes/routeAccess.ts` classifies every route (public, internal, own, project-read, project-write, admin) and `routeAccess.guard.test.ts` fails the build on an unclassified route or a project read that skips the shared check. Reads that would call a tracker, repository host or model stay creator- or admin-only: the plan file tree, stack detection, Jira fields, both scan estimates. Admin reports also filter to the active workspace's shared projects. Data-layer checks: `scripts/access-verify/access.ts`. Three Drizzle comments (knowledge sources/chunks, `baseline_scans.project_id`, `aegis_overrides.project_id`) claimed an SQL FK that did not exist; TA-2 corrected them.
- **Team access 2 (TA-2, 2026-12-15): schema clean-up, no behaviour change.** `docs/db/0066_workspace_access.sql` (apply by hand; one transaction; safe to run again): the unique key on `tasks (project_id, external_id)`, `runs (project_id, created_at DESC)` and `repositories (project_id)` indexes, `projects_team_visibility_ck` (a shared project must have a workspace), and fourteen named foreign keys, each added NOT VALID then validated. **Decision records are never removed by a delete**: `aegis_overrides` and `sequence_overrides` RESTRICT a workspace delete (like `audit_log`, 0065), and `aegis_overrides.run_id` is now SET NULL and nullable, because until 0066 deleting a project cascaded through runs and deleted every Aegis override on it. Knowledge documents keep their row on a project delete (`project_id` SET NULL, now nullable); UI style, domain rules and review scans cascade. 0066 also re-asserts the 0019/0020 FKs, the `teams.sequence_policy` CHECK and nine indexes a `drizzle-kit push` dropped, and all of them are now declared in Drizzle (with 0061/0062's objects), so push has nothing to drop; `schemaDeclarations.guard.test.ts` fails the build when a name in 0066 is missing from the schema. `projects.team_id` deliberately still has no FK in a push-built database. Drizzle `.desc()` is NULLS LAST and SQL `DESC` is NULLS FIRST: write `.desc().nullsFirst()` or push recreates the index.
- **Team access 3 (TA-3, 2026-12-15): workspace credentials, admin-only settings.** A shared project's outbound work (model, repository, tracker, documentation) spends its OWN workspace's connections and nothing else: never the actor's, the creator's or the actor's active workspace, and no personal override under any policy; an unshared project keeps its creator's. One resolver, `resolveProjectCredential(project, {kind}, actor?)` in `services/projectCredentials.ts` (rules pure in `projectCredentialsCore.ts`); `resolveGitCreds`/`resolveModelKeys` are now reached only through it for the personal scope, and `projectCredentials.guard.test.ts` fails the build on any other read. No connection = refusal in failureCopy words (`workspace_<kind>_missing`, `_admin` variant names where to connect), never a fallback. Settings writes are decided by `services/settingsAccess.ts` (`requireProjectAdmin`/`requireRepositoryAdmin`/`requireWorkspaceAdmin`): the caller's role in the PROJECT's workspace, 404 when unreadable, 403 `admin_only` when readable; a member who created a shared project can no longer change it. Every `admin` route must call one of `ADMIN_CHECK_CALLS` (`adminRoutes.guard.test.ts`). Admins see `GET /teams/:teamId/connections` and can `POST …/connections/:connection/move` their own working connection in (ciphertext copied as stored, never decrypted, refused when the workspace already has one). PR bodies say "Requested by <display name>". Data checks: `scripts/credentials-verify/`.
- **Team access 4 (TA-4, 2026-12-15): work items for members.** On a shared project every member of ITS workspace may sync, create, edit, close, break down and push work items; on an unshared one only its creator. These five routes are the route class `project-work` and must call `requireProjectWork`/`requireWorkItemWork` (`services/projectWork.ts`, rule `worksOnProject` in `accessCore.ts`; `projectWork.guard.test.ts`). Items are read and written BY PROJECT: `tasks.user_id` stays the project creator's id on every row (new rows too), so the run, sequence and context paths that still filter by it keep working, and who acted is in the audit log (`work_item.created`/`updated`, plus the TA-3 entries). A sync's update is conditional on the editable fields still holding what it read, so an edit landing mid-sync is kept and counted `deferred`; a push links only an unlinked item (else 409). Deleting a project item (legacy `DELETE /tasks/:id`) needs a project admin. Runs stay the owner's until TA-5. Data checks: `scripts/workitems-verify/` (a sixteenth suite).
- **Team access 5 (TA-5, 2026-12-15): runs for members.** On a shared project every member of ITS workspace does the delivery work on any run (start, schedule, execute, regenerate, commit, Veria, Aegis and scan again, tests, runbook, previews, remediation, run-order check and impact): route class `project-work`, through `requireRunWork` (`services/projectWork.ts`). The policies are unchanged: second approver (`decidesPlan`; editing a parked plan is a decision too), Aegis override and run-order override still use `canAdminister`, and cancel is the starter or a project admin (`cancelsRun`). `run.userId`/`runByUserId` is the STARTER, so emails and scheduled attribution follow the person who started it. One active (queued or running) run per work item: refused `409 run_active` naming the starter, re-checked under the task row's lock. Concurrent actions hold a row in `run_action_claims` (0067, `services/runClaims.ts`; commit and regenerate exclude each other; stale after 5 min, regenerate 20) and `GET /runs/:id` returns `busy` with display names only, never an email. Approve and reject are conditional on `awaiting_review`. Data checks: `scripts/runs-verify/` (a seventeenth suite; it fakes Clerk, Resend, GitHub and Anthropic through `fetch`, so its routers are imported after the fake is installed).
- **File overlap between runs (2026-12-15): information only, never a gate.** `GET /runs/:id` and each item of `GET /projects/:id/work-items` carry `overlaps`: the other runs on the SAME repository (matched by repository id or the normalised URL, `overlapCore.repoKey`) whose files share at least one path with this run's, compared exactly. A run's files are its current plan's files plus its current suggestions' files, or for a committed run only what it committed. A run takes part while queued or running, parked, finished and uncommitted for up to 7 days (the latest on its item), or committed with a pull request while its item is not done; same-item runs never list each other (they share `task/<id>`). Only runs in projects the viewer may read (TA-1) are named, filtered in the query and again in the pure `findOverlaps`. Display names only, files capped at 10 per run. Pure half `services/overlapCore.ts`, database half `services/overlapService.ts`, wording `lib/runOverlap.ts`, note `components/runs/OverlapNote.tsx` (amber "Worth checking" beside the plan and above the changes; "Shares files" chip on the board). The run page re-reads every 15 s while a note shows. **It cannot see** changes made outside Kandryn, whether a pull request merged (an item marked done is the only signal), or a file an agent touches that the plan did not name until its suggestion exists. No repository host is called to draw it. A manual commit whose edit no longer matches the current file is refused `409 commit_file_changed` with `path` (the patch engine's reason is logged with the run id, never sent) and the page offers **Regenerate** (the current plan resubmitted unchanged); matching is unchanged and nothing is written. Data checks: `scripts/overlap-verify/` (an eighteenth suite).
- **Run safety leftovers (2026-12-16).** **Commit path:** `services/pinnedCommit.ts` (`commitAtHead`) reads the default-branch head once, reads every file AT that commit (`fetchFileWithShaAt`), refuses a create onto a path that now exists (`409 commit_create_exists`), re-reads the head before writing and refuses if it moved (`409 commit_head_moved`), and builds the branch and the commit on that exact sha; both commit paths (manual and auto) use it, so the single-commit and no-partial guarantees are unchanged and matching is unchanged. A file whose edit was re-applied onto newer code has its `suggestion_files` content, diff, line counts and `source_blob_sha` rewritten in the commit's transaction (`recordCommittedContent`; hunks kept), so Veria, Aegis and Narratia read what was committed. **Runs:** a scheduled run due within 15 minutes counts as active on its item (`activeOnItem` in `routes/runs.ts`, `SCHEDULED_ACTIVE_LEAD_MINUTES`). At dispatch, `holdBeforeDispatch` (`services/scheduledDispatch.ts`, pure rule in `scheduledDispatchCore.ts`) holds a due run whose starter no longer works on the project (`held_starter_left`, emails the shared project's workspace admins) or whose item has a run in flight or started this tick (`held_item_busy`, emails the starter), audited `run.held`; it fails closed (back to `scheduled`). Step 1c releases stranded decisions (above). **Roles:** plan decisions, run-order overrides (the check and the role on the record) and the Aegis override read the person's role in the PROJECT's workspace (`projectActor`/`projectActorFor` in `access.ts`), never `req.teamRole`. **Screen:** no red anywhere in the app: `--c-red`, `--c-red-bg`, `--accent-red` and `--color-danger` are gone, `--destructive` holds the amber value, the destructive toast is the default surface with an amber edge, removed diff lines are neutral; `src/lib/noRed.guard.test.ts` fails on a red token, class, keyword or a hex/rgb/HSL value with a red hue. A review, scan or runbook someone else holds shows a still, disabled button under "<name> is doing this now" (`heldButtons.guard.test.ts`). **Errors:** the catch-all handler never sends an error's text: `services/errorResponse.ts` answers `server_error` (5xx) or `request_failed` (4xx) failureCopy plus a 12-hex reference that is also on the log line; an error carrying a known failureCopy code keeps that wording, rebuilt from the table. **Board overlap:** measured at about 43 ms per call on a 300-run project (80 to 115 ms with heavy overlap), every viewer, every 5 s; `boardOverlaps` now reuses one repository's comparison for 10 s (`SNAPSHOT_TTL_MS`, per instance, keyed by normalised URL), computed across every project on the repository and filtered to the viewer's readable projects on every request (2.4 ms reused). The run page's `runOverlaps` is unchanged. Data checks: `scripts/runsafety-verify/` (a nineteenth suite; sequence-verify now sets the membership row's role, because the request's role no longer decides).
- **Run safety leftovers 2 (2026-12-16).** **Decisions start the run:** `/plan/approve` and `/plan/revise` claim the queued run (`startQueuedRun`/`startQueuedRegeneration` in `routes/runs.ts`, the same conditional claim `/execute` uses) and run it inline, so approval needs no follow-up request; the client waits up to 20 s for the answer, then polls (`lib/decisionWait.ts`) and says "Approval sent." when it still has none. Step 1c stays the backstop with its wording unchanged. Chosen over a dispatcher pickup because the cron runs every five minutes (never "about a minute" without changing vercel.json) and a generation inside a tick would compete with scheduled runs for the tick's 300 s. **Board payload:** `boardOverlaps` carries at most `BOARD_OVERLAPS_SHOWN = 5` runs per item (most pressing state first, newest first) and `BOARD_FILES_SHOWN = 5` files each, with `moreOverlaps` and `moreFiles` counted from runs that already passed the readable filter; the run page keeps all of them and 10 files. Measured on 300 items with every item overlapping every other: 47,040,409 bytes before, 793,997 after. **Scan roles:** `loadReviewTarget`/`startReview` and `loadScanTarget`/`startBaselineScan` (so also the connect-time setup) gate on the person's role in the project's workspace (`projectActor`), never the active one. **Timeline:** `commit_create_exists` and `commit_head_moved` are in `RUN_FAILURE_REASONS` with their own words. Still read as "see the run error" on the timeline: a repository Kandryn could not read, a missing workspace connection, no git credential for an auto commit, a provider refusing the auto commit, and any model, provider or database failure that ends the run; the dispatcher's own failures (held, never started, released, timed out, item closed) write no timeline event at all. **Legacy `/tasks/:taskId/commit`** reads the head once and builds the branch and commit on it; it still writes the whole file the browser sends, with no staleness check, and is still reachable from the Tasks tab.
- **Team access 6 (TA-6, 2026-12-16): reports follow the work.** Every report reads BY PROJECT through the TA-1 check, never by the viewer's user id or the active workspace alone. Member reports (`/reports/summary` and the eight delivery panels, and `/stats/*`, classed `project-read`) take `resolveReportScope(req, res, await readableProjectIds(...))` (`services/reportScope.ts`): a chosen project must be readable (else 404), and with none chosen the view is the active workspace's shared projects plus the caller's own unshared ones (`inDefaultReportView`). Admin reports (`executive`, `planning-cost`, `admin/*`) take `resolveAdminScope`: an admin of the active workspace by its `team_members` row, over its SHARED projects only, so an unshared project is in its creator's view and nobody else's; the decision records (`/sequence-overrides`) are filtered the same way. Security-posture override figures go only to a viewer who administers every project in scope (`administersAll`). People are display names only (`services/reportPeople.ts`): audit and decision rows carry `actor`, metadata ids become names and addresses are dropped (`scrubMetadata`), and the person filter takes an opaque `personKey`, never a user id; exports use the same rows. A person's own typed reason is shown as written. Data checks: `scripts/reports-verify/` (a twentieth suite).
- **The access model as it stands (TA-1 to TA-8).** A project is **shared** (`visibility='team'` AND `team_id` set) or **personal** (anything else, whatever `team_id` it carries: `governingTeamId` in `accessCore.ts`). A shared project is read and worked on by every member of THAT project's workspace and administered by its admins, whatever workspace they last joined; a personal project by its creator alone. Anyone else gets **404**, never 403; a member asking for an admin action on something they can read gets 403 `admin_only`. Nobody can create a personal project any more (every create path makes a shared one); an existing one is labelled **Personal** and only its creator, as an admin of the target workspace, can move it in (`POST /projects/:id/move-to-workspace`, `services/projectMove.ts`, refused with `project_move_missing_connection` and the missing kinds until the workspace has a model, tracker and repository connection). Outbound work spends the project's workspace's connections (TA-3). Lists, counts and reports show the **active** workspace's shared projects plus the caller's own personal ones (`activeViewCondition`); the active workspace is the one last chosen in the side-panel switcher (`team_members.selected_at`, then the latest join; `POST /teams/switch`), which carries nothing across. People are named by display name; a user id stays in a payload only as a handle (`userId`/`runByUserId` on a run for the cancel rule, `userId` on a member row and on a work item, never drawn, `lib/noUserIds.guard.test.ts`). The roles are written once in `shared/types/teamRoles.ts`. For gates (plan decisions, Aegis and run-order overrides) a personal project's creator's role is still read from the workspace id the row carries, so a gate is never looser than before; nobody else can reach such a project to be judged by it.
- **Team access 8 (TA-8, 2026-12-16): the finish.** `scripts/matrix-verify/` walks every project-read, project-work, project-write and admin route in `routeAccess.ts` with a member, an admin and an outsider (an admin of another workspace) against real routers, checks that no mounted route is unclassified, and scans every response and export for an address or a user id outside a handle; exceptions are listed in `EXPECTED` with their reason. Project delete marks `projects.deleting_at` first (no run starts or is dispatched while it is set; stale after 15 minutes; cleared on failure). Workspace admin routes answer 404 to someone not in the workspace (`requireWorkspaceAdmin`), and scans 404 to someone who cannot read the repository (`loadReadableTarget`). New uploads are stored under `project/<projectId>/…`, never a person's id. Documents uploaded before that keep their old `<creator id>/<projectId>/…` path, which every reader takes from the row (ta8-verify section j). The board's overlap note names runs from one workspace only (`boardOverlaps`): on a shared project's board, projects shared in that workspace; on a personal project's board, the viewer's active view (active workspace's shared projects plus their own personal ones). The run page's note still uses the plain readable rule. Left-behind documents: `scripts/knowledge-cleanup/orphans.ts` (`--dry-run` first). Data checks: `scripts/ta8-verify/` and `scripts/matrix-verify/` (a twenty-second and twenty-third suite).
- **Team access 7 (TA-7, 2026-12-16): admins manage what belongs to the workspace.** Any admin of a shared project's workspace edits, connects, disconnects, rebuilds, scans and deletes it, whoever created it; members never; another workspace's admin gets 404. **Delete** (`services/projectDelete.ts`) needs the project's name typed (`confirmName`, checked on the server), is refused with a queued or running run, removes each uploaded document file then its record one at a time (a storage failure stops it with the project intact; a retry resumes), deletes the project and its repository connection, keeps every audit row and override, and is audited under the admin. **Members** (`services/memberAdmin.ts`, rule pure in `memberAdminCore.ts`): role change and removal decide from the workspace in the URL, lock its membership rows, and refuse the last admin (`last_admin`; the old owner protection is gone, `teams.owner_user_id` passes to the acting admin). Removal releases open invitations they sent or that are addressed to them, and their stale run claims; a fresh claim is a request of theirs still writing and ends with it. Scheduled-run emails skip a starter who can no longer read the project. The member list returns display names and per-row capabilities; the user id is a handle only, never shown. Data checks: `scripts/admin-verify/` (a twenty-first suite).
- **Foundation fixes 1 (2026-12-15).** An invite is accepted only by a signed-in person whose **verified** email (from Clerk, `services/userEmails.ts`) equals the invited one without regard to case, once (`inviteCore.ts` pure rules, `teamService.acceptInvite` locks and claims). The invite token is a credential: never in a URL we log (lookup is a POST), never in an admin list (copy link is its own audited admin route). Sign-in and sign-up return to `/invite` (`lib/inviteFlow.ts`: never force the dashboard again), and a person with no workspace sees pending invites before `/setup`. A signed-out visitor with an invite link lands on `InviteLandingPage` (no sign-in), which reads `POST /api/invites/preview` (public, mounted before `requireAuth`): the workspace name of an open invite and nothing else, one identical 404 `invite_unavailable` for unknown, used and expired. **The active workspace is the most recently joined** (`getTeamForUser`); there is no switcher. **No `CONFIG_ENCRYPTION_KEY` = no credential is stored** (`CredentialEncryptionUnavailable`, 503 `credentials_unprotected`), and `graphify-service` refuses everything without its secret. `/api/health(z)` are public, status only. `audit_log.team_id` is `ON DELETE RESTRICT` (0065, apply by hand), so a workspace with audit rows cannot be deleted. `check:copy` runs inside every `next build` (`website/next.config.mjs`). 0061/0062 are committed as applied; 0064 is taken by SD-1b.
- **Never `console.log` on the server** — use `req.log` / `logger`.
- **Import from `zod/v4`**, not `zod`. Newer routes use **inline zod**; `lib/api-zod` + `lib/api-client-react` codegen is **legacy** — don't add new endpoints to the OpenAPI spec unless extending the old task flow.
- **Every DB query filters by `userId`** — no global data.
- **PKs are serial integers** — keep new tables/FKs integer-keyed.
- **Additive prod schema change** = update Drizzle schema **and** add an idempotent `docs/db/NNNN_*.sql`, applied in Supabase before deploy.
- **Unique violations** surface via `err.cause.code === '23505'` (Drizzle wraps the pg error) — return 409, never leak raw SQL.
- **Relative `/api` URLs only** — Vercel routes by path; no shared proxy, no Vite proxy.
- **Build needs env** (`PORT`+`BASE_PATH` for Vite) — prefer `typecheck` + the esbuild bundle for quick checks.
- **After editing `lib/*`**, run `pnpm run typecheck:libs` first (stale lib declarations cause false errors).
- **Branch naming is `task/<id>`**; the test-script commit must stack on the branch HEAD (`baseSha`) — never rebase onto the default branch or it wipes the implementation commit.
- **Jira issue search must use `/rest/api/3/search/jql`** (classic `/search` is 410); Jira domains must be normalized to include `https://`.
- **`website/` is outside the pnpm workspace** — build/test with npm inside `website/`; metadata routes need `dynamic='force-static'` under static export.
- **No live external services in the sandbox** — smoke-test real flows on the Vercel deploy.
- **A DB trigger's error reaches you on `err.cause`, not `err`** — the same Drizzle wrapping as `23505`. An assertion matching only `String(err)` reports a **false pass** when an immutability trigger fires; this happened while testing `0038` and was only caught by checking in `psql` directly.
- **Postgres `jsonb` reorders object keys.** A value round-tripped through the database comes back deep-equal but not string-equal, so anything hashed or compared must be canonicalised first (`sequenceRecordHash.canonicalJson`) — hashing the stored form would never match hashing what was written.
- **`drizzle-kit push` creates tables but not triggers** (see §6). It also does not fail or warn, so the gap is invisible.
- **`drizzle-kit push` DROPS an index it cannot see in the Drizzle schema.** A partial unique index or a GIN index written only in a `docs/db/*.sql` migration is deleted by the next `db:migrate`, silently — 0041's `knowledge_sources_hash_uq` and `knowledge_chunks_tsv_idx` were both proposed for deletion until they were declared in the schema (`uniqueIndex().where(sql…)` and `index().using("gin", t.tsv)`). A stored generated column survives if declared via `customType`. Verify any new index by running push against a throwaway database and reading the statement list — push prints what it is about to drop.
- **Data-layer checks live in `artifacts/api-server/scripts/`**, not `pnpm test` — **fifteen suites**, not just `sequence-verify` (see §9 for the list). Since FF1, agentkey-verify and sequence-verify need a throwaway `CONFIG_ENCRYPTION_KEY`, and invite-verify needs it UNSET (three of its checks are about a deployment with no key). sequence-verify deletes its own audit rows before its workspaces (`fixtures.ts`), because 0065 refuses the reverse. They need `DATABASE_URL` and they truncate the tables they use. Its README has the throwaway-Postgres recipe; `artifacts/api-server/tsconfig.json` includes `scripts` so they are typechecked.
- **Knowledge upload "The related resource does not exist" means the bucket is wrong.** Supabase Storage answers `POST /object/upload/sign/<bucket>/<path>` with a 404 worded that way when the bucket is not in the project `SUPABASE_URL` points at — check the bucket name against `KNOWLEDGE_BUCKET` (default `project-knowledge`) and that both belong to the same Supabase project. The route now returns `503 STORAGE_BUCKET_MISSING` naming the bucket instead of relaying that string.
- **Never execute, import, `require` or `eval` anything from a customer repository.** The UI style extractor (0042) reads Tailwind and theme configs with `@babel/parser` and CSS with postcss, statically. Running a config would run the customer's code inside the API function; a value that is not statically readable is recorded as a warning and skipped.
- **`stack_profile.frontend` is not a framework detector.** It is `has("angular.json") ? "angular" : has("vue.config") ? "vue" : has("package.json") ? "react" : "none"`, so every repository with a `package.json` reports `react`, and Next/Svelte/Solid/Razor have no value at all. Do not use it to decide whether a feature applies — scan for file markers (what `uiStyle/components.ts` does).
- **`/api/ext/*` is NOT behind `requireAuth`.** The Jira panel's routes are mounted with the public routes, before it, because their caller is Atlassian holding a Forge token. `forgeAuth` is their only gate, and anything added under `/api/ext` inherits that — never assume `req.userId` there; the Kandryn user comes from `linkedUser(...)` or there is none.
- **Two resolvers, and nothing else reads a credential.** `resolveModelKey`/`resolveModelKeys` (`services/modelKey.ts`) and `resolveGitCreds` (`services/gitToken.ts`). Both take only the **owner's user id** and derive the workspace themselves: thirty-five call sites each passing a team id is thirty-five chances to pass the ACTOR's workspace instead, and the two differ exactly when it matters. Resolution order, identical in shape for both: a **personal override** when the workspace allows it and the person has credentials, then the **workspace** (for agents: its `kandryn` or its own keys), then nothing and a refusal before any model or git call. Note `getConfig(userId, key, teamId)` resolves team-FIRST and is therefore **not** reusable here: a personal credential is an override the workspace permits, not a fallback the workspace shadows.
- **Every model credential goes through `resolveModelKey`/`resolveModelKeys` (`services/modelKey.ts`).** Nothing else may read `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`: with "Use Kandryn Agents" there are two possible answers, and one straggler bills the wrong party silently. `services/modelKey.guard.test.ts` fails the build on a direct read, on a platform-key read outside the resolver, and on a `new Anthropic(...)`/`new OpenAI(...)` with no `apiKey` argument — because **both SDKs default `apiKey` from `process.env.ANTHROPIC_API_KEY`/`OPENAI_API_KEY`**, so an omitted or `undefined` key is not an error, it is a silent charge to whatever is in the environment. Four files are allowlisted with reasons, `routes/config.ts` among them: Test connection must test the key the user typed, never the platform's.
- **An exported refusal message with no callers is not a safeguard.** `noGitCredsMessage` shipped with 0046 and was called by nothing, so every git write built an UNAUTHENTICATED client and let the provider answer. GitHub returns 404 for a repository an anonymous caller cannot see, so run #42 showed a customer "Not Found" and a documentation link about git refs for a problem entirely about credentials. The giveaway in the log is **`x-ratelimit-limit: 60`**, GitHub's anonymous ceiling (authenticated is 5,000): that number alone proves no token was sent. `gitWriteRefusal` (pure, in `services/gitCredsCore.ts`) is now called before every write and `gitWrite.guard.test.ts` fails the build when a new write site does not. Only WRITES refuse: a read of a public repository genuinely works with no token and `verifyGithubUrl` relies on it.
- **A run that cannot read its repository now FAILS.** It used to catch the git-context error, log "proceeding without it" and generate anyway, so run #42 produced confident suggestions against a repository it had never seen and reported success, with one amber timeline event as the only trace. The distinction it rests on: `fetchFileContextWithGraph` RETURNS an empty string when nothing matched the keywords, and only THROWS when the provider refused, so reaching that catch means unreadable, not uninteresting. Same call 0039 made about a run whose every agent failed.
- **`teams.allow_personal_credentials` defaulted to `false` and silently broke every new workspace** (0046, fixed in 0053). The 0046 backfill set `true` for workspaces that already existed, and `ensureUserHasTeam` never set the column, so every workspace created after that deploy ignored the PAT its own users pasted: `resolveGitCreds` skips a personal token when the flag is false, and a new workspace owns none. The flag exists so an admin can RESTRICT a workspace to credentials it owns, which is a decision to take once there is something to restrict to; starting restricted while owning nothing is a broken default, not a safe one. 0053's backfill is narrow on purpose, repairing only workspaces that forbid personal credentials AND own no git token, because the column cannot distinguish "never chose" from a deliberate lockdown.
- **The source is resolved from the run's OWNER, not the actor.** A team admin approving someone else's parked plan must not move the cost onto their own preference. The same tenancy trap 0040 and 0042 both hit.
- **Two interfaces of one name MERGE in TypeScript, they do not clash.** `services/api.ts` already had a `ReviewFinding` (Veria's per-run review) when 0051 added one for the code review; the compiler reported "All declarations of 'severity' must have identical modifiers", not a duplicate name. The second was renamed `CodeReviewFinding`. A confusing error about a field you did not touch is the signal.
- **A guard whose column is written fire-and-forget is not a guard.** 0047's duplicate-index refusal reads `graph_started_at`, and that write used to be `void db.update(...)`: on `@vercel/node` it can be dropped when the response is sent, so the next caller sees an unclaimed row. `indexClaim.guard.test.ts` holds the invariant, because an un-awaited promise is not a type error.
- **A concurrency test that cannot fail proves nothing.** The first duplicate-claim check raced two `dispatchQueuedIndexes()` calls in a `Promise.all` and passed with the `WHERE graph_status = 'queued'` condition deleted: the two ticks serialize on the connection pool, so the second read happens after the first write and the condition is never reached. `claimQueuedIndex` is exported so the claim can be raced directly, where removing the condition turns `[true,false]` into `[true,true]`. Plant the regression before trusting the test.
- **A call site never names a model: it calls `getModel(purpose)` (`services/modelSettings.ts`, 0055).** Order: `MODEL_<PURPOSE>` env, then the `model_settings` row, then `MODEL_DEFAULTS` in `modelIds.ts`; cached 60 s per instance; never throws (a database error gives the defaults, logged once). `@workspace/db` is imported lazily inside it so db-free services stay importable without a DATABASE_URL. A pin goes through `resolvePinnedModel` (retired → replacement; not in the provider's last list → the purpose's current model, logged; pin never rewritten). Read the id ONCE per unit of work (a run's pair, a plan, a scan) so every call in it agrees.
- **Only `services/modelUpdate.ts` writes `model_settings.model_id`**; `modelSettings.guard.test.ts` fails the build otherwise. A model is never switched inside a request: a provider call's `.catch(onModelError(model))` only FLAGS every purpose on that model (`status='failing'`, `last_checked_at=NULL`, once a minute per instance) and rethrows unchanged; the next dispatcher tick checks it. The job (step 10) claims per provider with one conditional UPDATE (due = a purpose never checked, flagged, or checked >24 h ago; claim stale after 4 min), lists the platform key's models, fails over to the first listed fallback that passes its smoke test, else (when `auto_update` and not `aegis` or `aegis_zdr`, both in `NEVER_AUTO_UPDATE` since SEC-1) moves to the newest same-family candidate that passes (`modelUpdateCore.updateCandidates`: same Claude line, undated, strictly newer by version; OpenAI never has one). One change per purpose per check, row + change-log row in one transaction conditional on the old id, one alert email per check. An empty or unreadable list changes nothing. No platform key ⇒ that provider is skipped.
- **Smoke tests (`modelSmoke.ts`) echo a tiny fixture through each purpose's real request shape and real parser**; `modelSmoke.test.ts` proves every fixture passes its own parser, so the bar is the parser. A schema whose fields all default (the Aegis scan) must also check an echoed value, or any JSON passes.
- **A model the customer's OWN key cannot use is `model_no_access`**, not `model_unavailable`: `forKeySource(code, source)` maps it for `personal`/`workspace` keys (in `publicRun` from `runs.agent_key_source`, and in the five post-commit/work-item routes from `agentKey.source`), so the reader is sent to a workspace admin, not to Kandryn support. Kandryn-funded and pre-0045 runs keep `model_unavailable`.
- **Model IDs live in `services/modelIds.ts` and nowhere else in the server** (`MODEL_DEFAULTS`, one per purpose in `MODEL_PURPOSES`: generation, openai_generation, ranking, planning, review, runbook, tests, breakdown, domain_extraction, sequence_impact, screen_mockup, behavior_table, aegis, aegis_zdr; plus the named constants they are built from). They are DEFAULTS now: what a call uses is `getModel`. The guard exempts `modelUpdateCore.test.ts` too, because the family rule is about the shape of real ids. `modelIds.guard.test.ts` fails the build on an id string anywhere else in `src/` or `scripts/`, comments and tests included. Why: `claude-sonnet-4-5` was written out in a dozen files when it retired on 2026-11-30, and run 48 lost generation, ranking and Veria to it at once. Current values: Claude `claude-sonnet-5-5`, OpenAI `gpt-4o`, Aegis `claude-fable-5` (ZDR fallback `claude-opus-5`). Ids appear in code and logs only; `GET /api/healthz` logs them, it never returns them.
- **The current Sonnet THINKS when `thinking` is omitted**, which puts a thinking block first in `content` and spends `max_tokens` on it; `{type:"disabled"}` is a 400 on it. Every call site sends `...thinkingOffFor(model)` (`{type:"between_tools"}`, sent for the Sonnet line from 5.5 on and nothing else, because every other current model rejects it; for a newer Sonnet that is a prediction the smoke test checks before any switch) and reads the reply with `content.find(b => b.type === "text")`, never `content[0]`. Sampling parameters (`temperature` etc.) at non-default values are a 400; none are sent.
- **A stored pin can name a retired id.** `projects.pinned_claude_model` is free text; `replaceRetiredModel` maps a retired id to its replacement at read time, in `resolvePinnedModel` (called once per `AIOrchestrator`), and logs it. The row is never rewritten. `SELECT count(*) FROM projects WHERE pinned_claude_model IN ('claude-sonnet-4-5','claude-sonnet-4-5-20250929');` counts them.
- **A model the provider does not know is `model_unavailable`** in `failureCopy` (any 404 from a model call, or `not_found_error`/`model_not_found` in stored text), not `provider_error`: re-running cannot fix it. The Veria, remediation-draft, runbook, test-generation and breakdown routes send `{ error: sentence, failure }` for a provider error and log the raw text with the run or item id; the client shows the sentence and action beside Retry (`failureFromBody` in `lib/runFailures.ts`).

---

## Commit attribution

Every git commit message ends with these two lines:

```
Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_013odDkWjBWJLoyQHgmm7Vqp
```

Every pull request description ends with:

```
🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_013odDkWjBWJLoyQHgmm7Vqp
```

The session URL above is the one that set this convention; replace it if a
later session supersedes it. Attribution belongs in commit messages and PR
descriptions only — never in code comments, migrations, or anything else the
repository ships.

---

## Developer behaviour guidelines (Karpathy principles)

These rules govern how Claude Code should behave when working on
Kandryn. They apply to every task regardless of size.
Derived from Andrej Karpathy's observations on LLM coding pitfalls.

---

### 1. Think before coding

Before writing any code, state:
- What you understand the task to be
- Any assumptions you are making
- Any ambiguity you have found

If the request could be interpreted in more than one way, present
the interpretations and ask which one to proceed with.
Do not silently pick one and run with it.

If a simpler approach exists than what was asked for, say so before
implementing the asked-for approach.

Stop and ask rather than guess. A wrong assumption discovered after
300 lines of code costs far more than a one-line clarification question.

Specific to Kandryn:
- If a prompt says "update the runs table", state which columns you
  plan to add/change and wait for confirmation before writing SQL
- If a prompt references a component that has two possible locations
  (e.g. run-detail.tsx vs RunDetail.tsx), name both and ask
- If a DB migration might destroy data, say so explicitly before
  writing the migration

---

### 2. Simplicity first

Write the minimum code that solves the stated problem. Nothing else.

- No abstractions for code that is only used once
- No configurability that was not requested
- No error handling for scenarios not mentioned in the task
- No "while I'm here" refactors
- No helper utilities that the task does not require
- If 50 lines solves it, do not write 200

The test: would a senior engineer reading this PR say "why is
all this extra code here"? If yes, remove it.

Specific to Kandryn:
- Do not add Zod schemas for endpoints that do not validate input today
  unless the task says to add validation
- Do not extract a shared utility function unless it is called in
  3+ places
- Do not add loading/error/empty states to a component unless the
  task explicitly covers UI states
- never add console.log — use req.log on the server

---

### 3. Surgical changes

Touch only what the task requires. Leave everything else exactly
as it is.

When editing existing code:
- Do not rename variables or functions that are not part of the task
- Do not reformat or re-indent adjacent code
- Do not change comments you were not asked to change
- Do not fix other bugs you notice — mention them in your report,
  do not fix them silently
- Match the existing code style even if you would do it differently

When your changes create orphans:
- Remove imports YOUR changes made unused
- Remove variables YOUR changes made unused
- Do not remove pre-existing dead code unless the task says to

Every changed line must trace directly to the task. If you cannot
explain why a line changed, revert it.

Specific to Kandryn:
- Never touch integration_configs, waitlist, or auth middleware
  unless the task explicitly covers those
- Never change vercel.json
- Never change pnpm-workspace.yaml
- If a task says "update the board page", do not touch the
  dashboard, runs list, or settings page as a side effect
- Schema changes must match: Drizzle schema file + SQL migration file.
  Never update one without the other.

---

### 4. Goal-driven execution

Before starting a multi-step task, write a brief plan:

  1. [What you will do] → verify: [how you will check it worked]
  2. [What you will do] → verify: [how you will check it worked]
  3. [What you will do] → verify: [how you will check it worked]

Then execute step by step, verifying each step before proceeding.

For every task that touches the API server, the final verify step
must include:
  pnpm --filter @workspace/api-server run typecheck

For every task that touches the frontend, the final verify step
must include:
  pnpm --filter @workspace/dev-copilot run typecheck

For tasks that touch both:
  pnpm run typecheck

Do not report "done" until typecheck passes. A task is not complete
if it breaks the type system.

For every DB change:
  Verify that both the Drizzle schema and the SQL migration file
  have been updated. Verify that the SQL is idempotent
  (uses IF NOT EXISTS / ON CONFLICT DO NOTHING).

Specific to Kandryn success criteria that must always be met:
- Unique constraint violations: err.cause.code === '23505' → 409
  (never leak raw SQL error messages to the client)
- Every new DB query must filter by userId
  (no query returns data across users)
- Credentials (integration_configs) are never logged
  (not in req.log, not in error messages, not in responses)
- Import from 'zod/v4' not 'zod'
- All new PKs are serial integers, never uuid

---

### How to know it is working

These guidelines are working if you see:
- Clarifying questions before implementation, not after mistakes
- Diffs that contain only what the task required
- Typecheck passing on the first attempt more often
- No surprise refactors or renames in PRs
- Plan listed before execution on multi-step tasks

---

## END OF KARPATHY GUIDELINES SECTION
