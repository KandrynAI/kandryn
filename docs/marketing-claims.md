# Marketing claim ledger

The source of truth for what `website/` is allowed to say. Every user-facing
sentence about what Kandryn does must trace to a `SHIPPED` row here. Keep it
current: when a feature lands, add or move its row **before** any copy is
written about it.

Two rules govern the public site.

1. **Shipped claims only.** `PARTIAL` is written exactly as far as it is true.
   `IN PROGRESS` and `PLANNED` are not published at all. No "coming soon", no
   roadmap section.
2. **Disclosures stay accurate.** Marketing copy names no AI vendor or model.
   The privacy policy, terms and the Trust page still name them, deliberately,
   because removing a named processor from those pages would make them
   misleading. Those lines are listed in
   `website/scripts/copy-allowlist.json` with the reason each one is kept, and
   `npm run check:copy` (in `website/`) fails on a vendor or model name
   anywhere else.

Last reconciled: 2026-11-26, against `main` through migration `0053`.

**The site's position, as of the 2026-11-26 repositioning:** Kandryn helps teams
deliver business improvements sooner by identifying, building and maintaining
the business context behind software changes. Both halves have to stay true.
"Sooner" is never quantified anywhere on the site, because no measurement
exists. "Maintains" is carried by rows b and p below and by nothing else, so
read them before writing the word again.

---

## Ledger

Re-keyed on 2026-11-27 to the rows a to r named in the phased redesign brief.
Rows s onward are claims the brief does not enumerate but the site may touch.
Status is one of SHIPPED, PARTIAL, IN PROGRESS, PLANNED. "Proving file" is the
code that was read, not a doc that describes it.

| | Claim | Status | Proving file | Wording limit |
|---|---|---|---|---|
| a | Parent story and epic read per run | **SHIPPED** | `services/contextService.ts` (`loadAncestors`, `maxDepth = 3`), `services/contextPack.ts`, injected once at `taskSection()` in `stack/prompts.ts` plus `buildPlannerPrompt`; `docs/db/0040_context_manifest.sql` | Three hops, so epic and story. The 1800-token pack is **shared with document passages**; each field is clipped at 700 chars and the most distant ancestor is dropped first. An item with no parents gets exactly the prompt it got before. Resolved through the **project owner**, not the actor. Parents are background, not authority |
| b | Repository file selection per run | **SHIPPED** | `services/planningService.ts` `CANDIDATE_CAP = 25`, `rankCandidatePaths`, `buildCandidatesFromGraph`, `FILE_CAP`, `TREE_CAP`; `gitService.fetchFileContext` / `fetchFileContextWithGraph` | A **capped set** the change planner selects as relevant, never the whole repository. The planner additionally sees the directory listing, **file names only and capped**. A large file body is truncated with a visible marker. Do not state an exact file count on the site; say "a small set the planner selects" |
| c | Project document upload and retrieval | **SHIPPED**, env-gated | `docs/db/0041_project_knowledge.sql`; `routes/knowledge.ts`; `services/documentParser.ts`, `knowledgeStorage.ts`, `knowledgeRetrieval.ts` | Types: exactly `.md .txt .csv .pdf .docx`, confirmed by **magic bytes on the server**, not the extension. Limits: 15 MB per file, 25 documents per project, 400 chunks per document, at most 6 passages per run, 1000 of the pack's 1800 tokens with the parent chain claiming its share first. Roles: read is owner or a team member of a team-visible project, **write is admin**. Retrieval is **Postgres full-text** (`websearch_to_tsquery`, OR-joined, `ts_rank_cd`, rank floor 0.25), not embeddings and not training; below the floor a run carries **no passages at all**. No-op unless `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are set |
| d | Acceptance criteria override background documents | **SHIPPED as prompt instruction** | Literal text in `services/contextPack.ts`: "the acceptance criteria win" (parents) and "the work item's acceptance criteria govern" (references) | It is an instruction in the prompt, **not an enforced check**. "Govern" and "take precedence" are fair. "Guaranteed", "enforced" and "cannot" are not |
| e | Run records context references as identifiers and counts | **SHIPPED** | `PersistedContextManifest` in `lib/db/src/schema/runs.ts`; written in `services/runService.ts`; rendered as the run-detail Context cell; manifest version 2 adds `uiStyle` | `refs` are **identifiers only**: a tracker key or `#id`, and `<sourceId>:<chunkId>` for a passage. Never titles, headings or text. A reviewer can see **what** informed a change, not read it. Wherever a marketing illustration shows a policy excerpt, say that the product records the reference, not the excerpt |
| f | Repository index refresh: trigger and frequency | **PARTIAL** | `services/graphifyService.ts` (`triggerRepoIndex`, `queueRepoIndex`, `isGraphServable`, `INDEX_CLAIM_STALE_MINUTES`); call sites in `routes/repositories.ts`, `routes/projects.ts`, `services/runService.ts:824,1105`; dispatcher step 7 in `routes/internal.ts` | Triggers are: repository connect, repository URL change, **after a Kandryn commit**, and the Rebuild button. The post-commit refresh is **queued**, and drained by a cron dispatcher on a **five-minute tick**. A run uses the index only when its status is `succeeded` **and** it is fresher than 24 hours; otherwise retrieval falls back to keyword selection. The whole feature is a **no-op unless `GRAPHIFY_SERVICE_URL` and `GRAPHIFY_SERVICE_SECRET` are set**. So A4's candidate sentence must be narrowed: write "the repository index is refreshed after a Kandryn commit and picked up within about five minutes", never "instantly", "continuously" or "as you commit". Kandryn does not detect a change pushed by someone else |
| g | Stack detection and supported stacks | **PARTIAL** | `stack/detector.ts`, `services/stackPromptBuilder.ts`, `repositories.stack_profile`; `runs.stack_desc` (`0013`) | Detects language, test framework, package manager and database from path and content markers, and prepends a conventions block to both generation prompts. **`stack_profile.frontend` is not a framework detector**: it reports `react` for any repository with a `package.json`. Never publish a list of supported frameworks from it. Safe wording: "writes in the language, test framework and package manager already in your repository". Everything degrades to a no-op when the profile is null |
| h | UI style profile | **SHIPPED** | `docs/db/0042_ui_style_profiles.sql`; `services/uiStyle/*`; decided after planning in `runService.resolveStyleGuide`; project settings UI style tab | **Static parsing only. No model, and nothing from the repository is executed, imported, required or evaluated.** No file contents are stored, only validated values with evidence. Injected into **generation only**, and only when the plan touches a UI file under the detected root. Used-by counts read "not measured" without a servable index. Never "learns your design system" |
| i | Run order checks and recorded overrides | **SHIPPED** | `docs/db/0038_sequence_guard.sql`; `services/sequenceService.ts` (deterministic, model-free), `sequenceGate.ts`, `sequenceImpactService.ts`; `sequence_checks`, `sequence_overrides`, `work_item_links` | Say "recorded with a reason and the person who made it". **Do not say "cannot be altered"**: immutability comes from a DB trigger and `drizzle-kit push` does not create triggers, so it must be confirmed applied. "Done" is read from the tracker, not the pull request. Jira has no backlog rank, so the out-of-rank finding is **Azure Boards only**. No edge in the dependency graph is a model guess |
| j | Competing proposals, and the single-proposal fallback | **SHIPPED, but not as the brief words it** | `services/aiService.ts` `generateSuggestions` (both jobs pushed unconditionally, `Promise.allSettled`, `failures` returned); `services/modelKey.ts` `resolveModelKeys`; `runs.agent_failures` (`0039`) | **There is no configuration switch.** Both generation agents run on every run. If a key for one provider is missing, that agent's call fails, the failure is recorded on the run and shown as an amber note, and the run completes with **one** proposal. If every agent fails, the run fails rather than reporting success with nothing. Correct wording: "two proposals require a key for each of the two providers; with one key a run still completes, with one proposal instead of two". Do not write "configurable", "optional second agent" or "enable competing proposals" |
| k | Post-commit review, security scan and runbook | **SHIPPED, all three manual** | `routes/runs.ts:914` (`/review`), `:1094` (`/security`), `:1358` (`/runbook`), `:1558` (`/security/remediate`); each guarded on `committedSuggestionId` | All three are **user-triggered on a committed run**. None runs automatically, and a run nobody follows up on has had none of them. Never write "every change is reviewed" or "every change is scanned" |
| l | Status check, and when it blocks | **SHIPPED** | `services/securityStatus.ts` `postSecurityStatus`; `SECURITY_CHECK_CONTEXT === "kandryn/security"` (pinned by `services/branding.guard.test.ts:52`) | A commit status on GitHub, a pull request status on Azure Repos. It **blocks a merge only once the customer requires that check** in a GitHub ruleset or branch protection rule, or an Azure DevOps branch policy. Until then it reports and blocks nothing. On Azure Repos it attaches to the pull request, so a run with no pull request has nothing to post to. Posting is non-fatal: a failure to post does not fail the run. **What fails it** (`services/aegisService.ts:420-437`): any critical or high finding, or a file the scan could not read, which blocks **fail-closed**. Medium, low and informational findings report and do not block. **Whether it can be waived** (`services/aegisOverrideService.ts:130-170`, `docs/db/0034_aegis_override.sql`): a blocked gate can be cleared, a **reason is mandatory** and the findings are frozen into the record. Where a project requires a second approver (`0032`), the person who triggered the run **cannot** clear it, and a run predating trigger attribution cannot be cleared at all. Say "recorded with a reason and the person who made it"; as with row i, **do not say "cannot be altered"**, because immutability comes from a trigger that `drizzle-kit push` does not create. The scan reads **one file at a time with no cross-file context**, so classes of issue that need several files or a dependency manifest are largely out of its reach, and the OWASP label is **2021** and must not be bumped without changing the prompt. Since SD-2 a finding may also show the rule id it fell under (`CORE-01`) and the matching **2025** category; that is a second label derived from the 2021 one, not a new taxonomy for the scan, and the stored 2021 category and the gate are unchanged (row ac) |
| m | Manual change selection, and optional auto-commit | **SHIPPED** | `runs.auto_commit` is `boolean NOT NULL DEFAULT false` (`lib/db/src/schema/runs.ts:152`, `docs/db/0001_projects_runs_hierarchy.sql:68`); the RunPanel checkbox is unchecked by default | A person presses Commit. Auto-commit is a **per-run setting, off unless someone turns it on**, and it commits the top-ranked proposal to the run's own branch. It does not merge and it does not change who approves |
| n | Kandryn never merges | **SHIPPED** | No merge call exists: `grep` for `merge`, `mergePullRequest`, `merge_method` across `services/gitService.ts`, `services/securityStatus.ts` and `adapters/` returns nothing. Writes are confined to the branch `task/<id>` | Safe to state plainly and often. The one thing Kandryn overwrites is its own branch: re-committing a work item moves `task/<id>` to the new commit |
| o | Team workspaces, roles and audit log | **SHIPPED** | `docs/db/0017_multitenancy.sql`, `0018_audit_log.sql`, `0031`, `0033`; `teams`, `team_members`, `team_invites`; `TeamRole = "admin" \| "member"`; `teams.audit_retention_days` | Two roles only, admin and member (what each may do: row aa). The workspace's audit entries are for its admins; a member sees only entries about their own personal projects (TA-8). Exportable as CSV, following the same rule as the screen, retained 30 to 365 days with a per-team override. The tamper-evident hash chain is a **DB trigger**, so the same caveat as row i applies: confirm it is applied before claiming it. Retention is currently described on the site in terms of plan names, which conflicts with the commercial model (A9 item 6) |
| p | Workspace-owned credentials | **SHIPPED** | `docs/db/0046_workspace_settings.sql`, `0053`; `TEAM_CONFIG_KEYS` in `routes/teams.ts`; `services/modelKey.ts` `resolveModelKeys`, `services/gitToken.ts` `resolveGitCreds` | An admin can hold tracker, repository and model credentials for the workspace; a personal credential is an **override the workspace permits**, not a fallback. So "your own keys" stays true and **"never ours" does not**. Required wording: "the keys you or your workspace admin saved". `0053` repaired a default that left new workspaces ignoring personal tokens |
| q | Kandryn-supplied model access | **SHIPPED IN CODE, NOT LIVE. Do not publish** | `docs/db/0045_agent_key_source.sql`; `services/modelKey.ts` `platformAvailable()` requires **both** `KANDRYN_ANTHROPIC_API_KEY` and `KANDRYN_OPENAI_API_KEY` | Production has neither set, and the product answers "not available in this environment". A3 forbids advertising it. Keep every page on "the keys you or your workspace admin saved" |
| r | Supported trackers, repositories, documentation tools | **SHIPPED** | `services/plmProjects.ts`, `syncService.ts`, `plmWrite.ts`; `services/gitService.ts`; `narratiaPushService.ts`; `CONFIG_KEYS` in `services/configService.ts` | Trackers: **Jira** and **Azure Boards** (the work-tracking half of Azure DevOps). Repositories: **GitHub** and **Azure Repos**. Documentation, optional: **Confluence** and **Notion**; Markdown to the pull request branch needs no extra credential. Limitations to keep: on Azure Repos a commit edits existing files and **adding a brand-new file can fail**, and the security status needs a pull request to attach to; Jira has no backlog rank, so the out-of-rank finding is Azure Boards only; Jira search uses the enhanced JQL endpoint. **Azure Boards and Azure Repos are two connections with two credentials** and must never share one label |

### Rows the brief does not enumerate

| | Claim | Status | Proving file | Wording limit |
|---|---|---|---|---|
| s | Confidence gate on a weak plan | **SHIPPED, publish the gate and not the number** | `docs/db/0029_confidence_gate.sql`; `services/confidenceScore.ts`; `projects.confidence_threshold` default 0.6 | The weights and the 0.6 default are **uncalibrated placeholders**. Describe the behaviour: a plan that scores as weak parks the run for a person to approve, edit or reject before anything is generated. No score, no threshold, no percentage. A run with no ready plan is not gated |
| t | Live run timeline | **SHIPPED** | `docs/db/0044_run_events.sql`; `services/runEventCore.ts`, `runEvents.ts`; `GET /runs/:id/events` | Carries names, paths, counts, categories, statuses and durations, and **never** the text of a work item, document, prompt, diff or model reply. Polled, not streamed |
| u | Whole-repository security scan and code review | **SHIPPED** | `0035` to `0037`, `0049` to `0051`; `services/baselineScanService.ts`, `reviewScanService.ts` | Both are priced before they start and record actual spend. Code review has eight categories and three severities with **no critical**; security findings are deliberately out of its scope. A file whose reply will not parse is marked **unreviewed, not clean** |
| v | Domain or functional model extraction with human review | **PLANNED. Do not publish** | `docs/db/0052_domain_rules.sql` creates `domain_extractions`, `domain_rules`, `domain_rule_evidence`; the extractor writes `proposed` rows and **nothing reads them**. There is no review queue and no injection into any prompt | A schema is not a feature. The site describes hierarchy and documents as **background**, never as a model, a rule library or discovered policy |
| w | Jira panel inside Jira, read-only | **SHIPPED IN CODE, NOT LIVE. Do not publish** | `middlewares/forgeAuth.ts`, `services/jiraExt/*`, `integrations/jira-forge/` | Every `/api/ext/*` route is **503 until `FORGE_APP_ID` is set**. The install is still outstanding |
| x | Drift detection between code and documents | **NOT SHIPPED. Do not publish** | A repository URL change marks the index `stale`; a Kandryn commit touching a styling file marks the UI style profile `stale`. Neither compares code to documents, and `knowledge_sources` has no staleness concept | What the customer keeps current is the customer's: nothing re-checks an uploaded document against the code, and the tracker hierarchy is only as current as the last sync |
| y | How two proposals are ranked | **SHIPPED, publish the dimensions and not the arithmetic** | `services/aiService.ts`: `ScoreBreakdownSchema` (lines 629-637), `weightedScore10` (658-666), the dimension prompt at 843-849; `docs/db/0008_score_breakdown.sql` | Six dimensions, each scored 0-100 and reported as one integer **0 to 10**: correctness, coherence, conventions, acceptance-criteria coverage, readability, minimal diff. Naming the dimensions is fair, and naming acceptance-criteria coverage as one of them is the point of the guide. **Do not publish the weights, the 0-100 sub-scores or the arithmetic**: they are a prompt instruction to a model, not a measurement, and a published weight reads as a specification. Coherence is **mechanical, not model-scored**, and defaults to neutral on a change it cannot evaluate, so do not describe it as a sixth opinion. A coherence failure excludes a proposal from winning |
| z | Generated test cases and a test script | **SHIPPED, user-triggered, requires a committed change** | `routes/tests.ts:99` (`/tests/generate`), `:181` (`/tests/commit-script`), `:270` (`/tests/push`); `TestCaseSchema` / `TestScriptSchema` / `TestGenSchema` in `services/aiService.ts:978-996`; `docs/db/0007_test_cases.sql`, `0012_test_script.sql` | A person asks for them, on a work item whose change is **already committed**: without one the route answers 422, and without a model key 424. Generation receives the work item's **title and acceptance criteria, split on newlines**, plus the committed change set and the detected test framework. It does **not** receive the description, which is why one criterion per line matters. Output is 1 to 30 Given/When/Then cases, each with a type (happy path, edge case, failure) and a priority, plus **one** runnable script. Nothing is committed or pushed by generating: committing the script and pushing cases to the tracker are two further things a person does. Never write that tests are generated automatically, or that they run |
| aa | Team roles: what a member and an admin may do | **SHIPPED for shared projects (team access series TA-1 to TA-8)** | `shared/types/teamRoles.ts` (`ROLE_RULES`, `NOBODY_RULES`), checked against the code by `services/teamRoles.test.ts` and rendered on the in-app Roles page; `services/accessCore.ts`; `routes/routeAccess.ts`; `scripts/matrix-verify/matrix.ts` walks every route with a member, an admin and an outsider | Two roles, admin and member, decided per **shared** project from the project's own workspace. A member reads, syncs, creates and edits work items, starts and works on runs, and decides a plan unless the project requires a second approver; cancels only runs they started. An admin also changes project and repository settings, members and invitations, workspace connections, scans, overrides and deletes. **Nobody** reads another workspace's projects, nor another person's personal project. Fair: "members do the delivery work, admins manage the workspace", "a project is visible to its workspace and no one else". Not fair: custom roles, per-project roles, "fine-grained permissions", SSO or SCIM, guest access, or any claim about personal projects being shareable (a personal project is its creator's alone until its creator, as an admin, moves it into the workspace). A person in two workspaces sees one at a time and switches; nothing carries across. Wording about the audit log follows row o |
| ab | Dependency vulnerability matching | **SHIPPED for npm, NuGet, Maven, PyPI and Go only (SD-1c)** | `docs/db/0069_dependency_findings.sql`; `services/dependencies/ecosystems.ts` (the one ecosystem list), `services/dependencies/matchCore.ts`, `services/dependencies/versions/*`; `services/dependencyMatchService.ts`; dispatcher step 12; `components/repository/DependenciesPanel.tsx` | Kandryn reads the package manifests and lock files on a repository's default branch (with no model) and compares each package and version with a **local copy of public vulnerability data** it refreshes daily. Nothing from the repository leaves Kandryn and no model is called. States are **affected** (an exact version inside an affected range), **possibly affected** (only a range is declared and part of it is affected) and **could not compare** (a version or range that could not be parsed, never read as safe). Other ecosystems are listed as **not checked**. Runtimes and frameworks are compared with end-of-life data where Kandryn knows the product; Java runtimes are not compared. The result is **information only**: it does not feed the security status check, the scan's counts, overrides or commits (a guard test holds this). An empty result reads "No known vulnerabilities in N packages". **Never write "secure", "vulnerability-free", "scans every dependency" or "all ecosystems"**, and do not claim alerts, dismissal or run-page findings: none is built. Coverage is only as complete as the public data and the files Kandryn could read; a partly read repository says so |
| ac | Security rules: one set, read by the generators and the scanner | **SHIPPED (SD-2), ten core rules, no language-specific rules yet** | `services/rulePacks/packs/core.json` (version `2026.12.1`), `services/rulePacks/rulePack.ts`; `stack/prompts.ts` (`securitySection`); `services/aegisService.ts` (scanner checklist, `parseFileScan`); `services/rulePacks/rulePack.guard.test.ts` | Ten rules, each written once and given to both generation agents as instructions and to the security scan as its checklist. Each rule has an id, CWE ids and an OWASP **2021** and **2025** category. Say "the same rules guide generation and the scan". Do **not** say the rules guarantee secure code, that the generators follow them, or that the scan covers the OWASP Top 10: rule 10 is a catch-all and A10:2025 (mishandling exceptional conditions) has no rule. The pack format can hold language-specific rules, but **none ship**; do not say any language has its own rules. A finding's rule id is the scanner's citation and may be missing |
| ad | Possible secrets in a change's added lines | **SHIPPED (SD-2), on the run page only** | `services/secretsCheck.ts` (patterns, placeholders, `.env` skip), `services/secretsCheckService.ts`, `GET /runs/:id/secrets` (`routes/runSecrets.ts`); `components/runs/SecretsCheck.tsx` | A pattern check, **no model**, on the lines a **committed** change added, never whole files, never `.env*` files. Well-known formats only: private key blocks, cloud provider access keys, source host tokens, payment and messaging provider keys, and connection strings with an inline password. Obvious placeholders and environment lookups are skipped. It **reports and blocks nothing**: it does not affect the security gate, the finding counts or the status check, and the value is never stored, logged or shown. Say "flags possible secrets in the lines a change adds". Do **not** say it finds all secrets, scans the repository, scans before commit, or prevents a secret from reaching the branch: by the time it runs, the commit holds it |
| ae | VistA edition, M language support | **NOT SHIPPED. Do not publish** | `shared/types/edition.ts` (the editions and what each turns on), `services/edition.ts` (`isFeatureOnForProject`), `docs/db/0070_workspace_edition.sql`, `scripts/set-edition/setEdition.ts` (ED-1) | ED-1 adds only the **setting**: a workspace is Standard or VistA, set by Kandryn's operator, and a VistA workspace shows a "VistA edition" label beside its name. The one feature a VistA workspace turns on, the M language pack, is a **name that nothing reads**. Kandryn does not read, generate, scan or review M (MUMPS) code, and nothing about VistA is supported. Do not write that Kandryn supports M, MUMPS or VistA, that a VistA edition exists for customers, or any "coming soon" |
| af | Files Kandryn never reads (database exports, database files, health message dumps, environment files) | **SHIPPED** (M-0; publish only after deploy and the checks in the PR) | `shared/types/neverRead.ts` (the one list), `services/gitService.ts` (`NeverReadFilteredClient`), `shared/types/neverReadLists.ts` (`readableGraph`), `services/aiService.ts` (`resolveFileOps` refusal), `routes/knowledge.ts` + `services/documentParser.ts` (upload refusal), `graphify-service/never_read.py`, `services/neverRead.guard.test.ts`, `scripts/neverread-verify/` | True as far as: files matching the listed kinds (M global exports `.zwr .gsa .gbl .glo` and anything in a `Packages/*/Globals` folder, KIDS `.kid`, `.dat .gld .mjl` and the IRIS/Caché/mumps database files, `.sqlite .sqlite3 .db .mdb .accdb .bak .dump`, `.hl7`, `.env` and `.env.*` except the five committed templates `.env.example`, `.env.sample`, `.env.template`, `.env.dist`, `.env.defaults`, which are read and changed like any file) and files whose first lines are an HL7 header or a global export header are never read, sent to a model, stored or logged by Kandryn, never changed by a generated change, refused as uploads, and removed by the indexing service before extraction. A content-caught file is still LISTED by name until it is read, and its name can appear in a path list. Rows stored before M-0 are not cleaned (see the PR). Do not write "Kandryn never sees patient data", "HIPAA", "PHI-safe", "de-identifies" or "redacts": content inside readable files is not redacted, and data in any other file kind is read as before. Do not claim VistA support (row ae) |

## Banned wording, whatever the ledger shows

"domain model", "functional model", "learns your business", "understands your
domain", "knowledge base that grows over time", "trained on your documents",
"fine-tuned", "proprietary", "model independent". Also: no claim that Kandryn
has its own models, that data never leaves anywhere, or any certification,
audit or compliance status.

---

## Repositioning notes, 2026-11-26

The homepage leads with the outcome and names business context as the
mechanism. Three things constrain how far that can be taken:

- **"Sooner" carries no number anywhere.** No measurement exists. `/pilot/`
  lists three things a customer can measure during a pilot and promises no
  figure for any of them.
- **The hero's "maintains" rests on rows b, s and u.** What is true: the
  repository map is refreshed after commits land (queued, swept on a
  five-minute tick, and a no-op unless the index service is configured), and
  context is selected fresh per run. What is not: that documents or the
  tracker hierarchy keep themselves current. The homepage says both.
- **The claims example** lives in `website/lib/home.ts` (`HERO_PREVIEW`),
  labelled "Example" on screen, and names no company, no document and no
  section. It originally cited "section 4.2" and carried the word "fictional"
  twice to defuse it; the citation went, so the word was not needed. That word
  is gone from the whole site as of 2026-12-01; examples are labelled
  "Sample". The
  six-days-versus-three figures are a worked illustration, not measured data
  and not a customer's. Do not add a carrier name, a policy title, a section
  number, or anything that reads as regulatory interpretation. If a citation
  goes back in, the disclaimer goes back with it.

## Known gaps on the site, left for a decision

1. **`website/lib/site.ts`, `SECURITY_PRINCIPLES` "Agents see a case file, not
   a repository":** says "**only** the files the change planner selects… plus
   the detected stack profile". Since `0040`/`0041`/`0042` the pack also carries
   the parent chain, retrieved document passages and the UI style guide. The
   word "only" is stale. Backlogged by decision, not fixed, because it is a
   security claim.
2. **`website/lib/site.ts`, FAQ "How much of my repository do the agents see?":**
   ends "nothing outside the repository you bound to the project is read at
   all". Uploaded documents are outside the repository and are read.
   Backlogged with item 1.
3. **Trust page data inventory has no uploaded-documents row.** Document text
   lives in `knowledge_chunks` in Supabase and the files in a private Supabase
   bucket, and neither `INFRA_ROWS` nor `SUBPROC_ROWS` records it. A disclosure
   gap created by `0041`. **For counsel.**
4. **Trust page `MODEL_ROWS` lists five agents; the site says six.** Narratia is
   missing from the table. Disclosure page, left alone.
5. **Trust page says "Last reviewed: September 2026"** and the sub-processor
   table "Last updated: August 2026", while `0040`–`0043` shipped in October.
6. **Changelog entry `2026-08-01`** says "Raptia and Fovea now detect your
   stack — React, Node, .NET, Java Spring Boot, Python, Go". Detection happens
   at repository connect, not inside the agents, and it is a file-marker guess
   rather than framework detection of that breadth.
7. **"Does Kandryn train on our code or documents?"** is deliberately **not** an
   FAQ. It depends on third-party terms. **For counsel.** Note that
   `app/privacy/page.tsx` and the Trust page already carry no-training
   statements that predate this ledger.
8. **`app/trust/page.tsx:386` and `:390` are inaccurate as of `0045`/`0046`.**
   They say "every call uses the keys you saved" and "Kandryn does not proxy or
   aggregate model costs". Row p makes the first conditional on workspace
   policy, and row q means a Kandryn-funded mode exists in the product even
   though this deployment cannot serve it. **For the owner.** Not edited, per
   the disclosure rule.
9. **The entity on `/terms/` and `/privacy/` is Venakan Info Solutions LLC,
   Ohio**, at `terms:40`, `:180`, `:213` and `privacy:33`, `:42`, `:236`, plus
   `website/package.json:5`. **For counsel.**
10. **`app/trust/page.tsx:464` says two co-founders hold database access.**
   **For the owner.**
11. **Plan names Free, Pro, Max and Enterprise** appear at `trust:553-554`,
   `privacy:162` and `terms:148`, and `terms:147` points at pricing on
   kandryn.com, where no pricing page exists. **For the owner.**
12. **`/trust/` has no incident response section.** **For counsel.**
13. **"What happens to the documents we upload?"** is deliberately **not** an FAQ
   either: answering where they are stored cannot be done from existing site
   copy without adding a new storage disclosure, and gap 3 above has to be
   settled first.
