# PR0: marketing claims versus shipped product

Read-only investigation. No code, config, migration or copy was changed.
Commit `9a1690c`, December 3, 2026. Verdicts use the definitions in the brief.

---

## A. Summary

### Counts by verdict

| Verdict | Count | Claim IDs |
|---|---|---|
| SHIPPED | 19 | C01, C03, C04, C05, C06, C07, C10, C16, C17, C18, C20, C21, C23, C24, C25, C27, C29, C31, C33, C34, C38 (21 with the two copy-rule rows) |
| PARTIAL | 10 | C02, C08, C09, C15, C19, C22, C28, C30, C32, C39 |
| NOT BUILT | 5 | C11, C12, C13, C14, C26 |
| COPY ONLY | 3 | C35, C36, C37 |
| NOT MET (factual, not a product claim) | 1 | C40 |
| UNCLEAR | 0 | none; every claim resolved to one of the above |

Typecheck passes. 615 of 615 tests pass. Nothing in the repository is broken.
The gaps are claims, not defects, with three exceptions noted below.

### The five gaps that most affect what you are telling prospects right now

**1. The business rule story (C11 to C14) is not built, and your own website
says so.** There is no built-in domain knowledge, no rule proposed before code,
no Apply or Override step, no tracker write-back of an override, and no
citation of a confirmed rule in generated code. The extractor that would feed
it writes `proposed` rows and nothing reads them. This matters more than a
normal gap because `website/lib/site.ts:324` states the opposite position
deliberately: "Kandryn ships no library of industry rules, does not infer a rule
nobody wrote down, and reads nothing outside the project you connected." A
prospect who watches the video and then reads the FAQ is told two different
things about the central claim. One of the two has to move.

**2. Ticket text is not treated as untrusted on any model call (C30).** Parent
items and uploaded document passages are wrapped in `<untrusted>` tags with the
delimiter neutralized. The work item's own title, description and acceptance
criteria are inserted raw into all seven prompts: both generation prompts, the
planner, Veria, Aegis, Narratia and test generation. Anyone who can write a
ticket in the connected tracker can write prompt instructions that reach the
agents. The claim as written says "on EVERY model call that includes them," and
the mechanism to fix it already exists and is one function away.

**3. The test framework picker shown in the videos does not exist (C26).** The
framework is whatever the stack detector guessed: `routes/tests.ts:141` passes
`stack?.testFramework ?? ""`. There is no request field and no UI control. The
videos also name TestNG and Playwright, which the detector cannot produce at
all. This is the most concrete thing a prospect can ask to see and not be shown.

**4. Terms and Privacy name the wrong entity for the claim (C40).** Both pages
name **Venakan Info Solutions LLC**, seven times across
`website/app/terms/page.tsx` and `website/app/privacy/page.tsx`. The claim
asserts they name Kandryn, Inc. Whichever is correct, the deck and the legal
pages currently disagree about who the counterparty is.

**5. A change that adds a file cannot reach Azure Repos (C02).**
`gitService.ts:415` sends `changeType: "edit"` for create and edit alike. The
Azure DevOps Push API needs `"add"` for a new path, so any proposal containing a
`create` op fails on Azure Repos. GitHub is unaffected. The claim "opens pull
requests in GitHub and Azure Repos" is true only for changes that touch existing
files.

---

## B. Claim matrix

Paths are relative to the repository root. "Tests" means a test that pins the
behavior the claim depends on, not merely that the file is exercised somewhere.

### Integrations and setup

| ID | Claim (short) | Verdict | Evidence | What is missing | Tests | Effort | Recommendation |
|---|---|---|---|---|---|---|---|
| C01 | Starts from Jira and ADO work items | SHIPPED | UI `src/pages/project-board.tsx:150` Sync, `:323` Run · route `routes/projects.ts:556` `POST /projects/:id/sync`, `:370` PLM project list · service `services/syncService.ts:335` Jira branch, `:358` provider switch | nothing | N | — | Keep |
| C02 | Opens PRs in GitHub and Azure Repos | PARTIAL | UI `src/pages/run-detail.tsx:298` `onCommit` · route `routes/runs.ts:808` · service `services/gitService.ts:264` GitHub PR, `:437` Azure PR, `:480` provider switch | `services/gitService.ts:415` sends `changeType: "edit"` for every non-delete op. Azure DevOps needs `"add"` for a new path, so a proposal with a `create` op fails on Azure Repos | N | S | Build |
| C03 | Reads parent epic and parent items every run | SHIPPED | UI `src/pages/run-detail.tsx:521` Context cell · route `routes/runs.ts:506` `/runs/:id/execute` · service `services/contextService.ts:22` `loadAncestors` (3 hops, filtered on user_id and project_id), called at `services/runService.ts:518`; rendered `services/contextPack.ts:132` | nothing. Note the chain is capped at 3 hops and 1800 tokens, and the most distant ancestor is dropped first | Y `services/contextPack.test.ts` | — | Keep |
| C04 | Admin connects tools once; Workspace and My account tabs; members read, admins change | SHIPPED | UI `src/pages/SettingsPage.tsx:428` tab keys, `src/components/settings/TeamTab.tsx:366` `canEdit={isAdmin}`, `:155` inputs disabled · route `routes/teams.ts:99`, `:370`, `:441` all behind `requireAdmin` · service `services/workspaceSettings.ts`, `middlewares/team.ts` | nothing. `?tab=team` and `?tab=personal` still resolve, so old links work | Y `src/lib/agentSource.test.ts`, `services/resourceAdmin.guard.test.ts` | — | Keep |
| C05 | Use Kandryn Agents, or use our own credentials | SHIPPED | UI `src/components/settings/WorkspaceAgentsSection.tsx:100` radio, `src/lib/agentSource.ts:47` refusal copy · route `routes/config.ts:36` GET, `:53` PUT `/config/agents` · service `services/modelKey.ts:78` `platformAvailable`, `:111` `chooseSource` | nothing in code. The Kandryn option is only offered when both `KANDRYN_ANTHROPIC_API_KEY` and `KANDRYN_OPENAI_API_KEY` are set on the deployment, and the server refuses to save it otherwise | Y `services/modelKey.test.ts`, `services/modelKey.guard.test.ts`, `src/lib/agentSource.test.ts` | — | Keep |
| C06 | Wizard binds one tracker project to one repository | SHIPPED | UI `src/pages/new-project.tsx:32` three steps, `:109` stepper labels · route `routes/projects.ts` POST, validates both bindings live and returns 409 on a duplicate PLM binding · service `services/plmProjects.ts`, `services/repoResolver.ts` | nothing | N | — | Keep |
| C07 | Stack detected when the repository connects, with chips | SHIPPED | UI `src/pages/repositories.tsx:133-136` four `StackBadge` chips · route `routes/repositories.ts:319` "Stack detected on connect" · service `services/gitService.ts:499` `connect()` passing a content reader | nothing functional. The exact marketed copy "Repository connected! Detected stack:" lives in `src/components/layout.tsx:355`, which **nothing imports** and is dead code; the live toast at `src/pages/repositories.tsx:221` says "Repository connected" with indexing text and no chips | N | S (copy or revive) | Keep, align copy |
| C08 | Supported stacks as marketed | PARTIAL | service `stack/detector.ts:86` test frameworks, `:107` frontend, `:115` backend, `:127` language, `:139` package manager, `:60` database | Languages, frameworks, databases and build tools all match, including `java-spring` from `pom.xml` or `build.gradle`. **TestNG, Playwright and Cypress do not exist anywhere in the detector**, so the two the videos name cannot be produced. Separately, `routes/repositories.ts:167` re-detects with `detectStack(filePaths)` and **no content reader**, so a re-detect downgrades database and test framework to path-only guesses and can overwrite a good profile with `unknown` and `none` | **N — there is no test for `detector.ts` at all** | S | Soften copy (drop TestNG and Playwright), build the re-detect fix |
| C09 | Generation quality holds across those stacks | PARTIAL | service `services/stackPromptBuilder.ts:68` frontend, `:83` backend, `:103` database, `:120` tests, `:139` package manager, `:179` no-new-stack guardrail; injected at `stack/prompts.ts:89` and `:118` | Three detected values produce **no instruction block**: `nunit` and `mstest` are absent from `testInstructions` (`stackPromptBuilder.ts:120-137`), and `sqlite` and `unknown` are absent from `dbInstructions` (`:103-118`). Coherence covers `.cs`, `.ts/.tsx`, `.py`, `.java` only (`services/coherence/index.ts:25`), so a `.js` or `.jsx` change gets a neutral 100 on a 15% dimension although JavaScript is a marketed language | N for the builder; Y for coherence (`coherence/*.test.ts`) | S | Build (five map entries), then Keep |

### Business context and rules

| ID | Claim (short) | Verdict | Evidence | What is missing | Tests | Effort | Recommendation |
|---|---|---|---|---|---|---|---|
| C10 | Documents optional: five types, 15 MB, 25 per project, Ready only | SHIPPED | UI `src/components/knowledge/KnowledgePanel.tsx`, logic `src/lib/knowledgeQueue.ts` · route `routes/knowledge.ts:49` 15 MB, `:50` 25 per project, `:209` and `:387` size refusals, `:245` count refusal · service `services/documentParser.ts:27` the five kinds, `:60` magic-byte sniff; `services/knowledgeRetrieval.ts:112` `s.status = 'ready'` | nothing. Everything is a no-op unless `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are set, and the page says so | Y `services/documentParser.test.ts`, `services/knowledgeStorage.test.ts`, `src/lib/knowledgeQueue.test.ts` | — | Keep |
| C11 | Kandryn already knows the domain and proposes the rule from built-in knowledge, with a rule ID and source | **NOT BUILT** | Looked in: `services/domainExtractCore.ts`, `services/domainExtractService.ts`, `services/contextPack.ts`, `services/contextService.ts`, `stack/prompts.ts`, `services/planningService.ts`, `lib/db/src/schema/domainRules.ts`, and all of `src/` | There is no rule library and no built-in domain knowledge of any kind. Every rule reaching a prompt comes from a document the customer uploaded or from the tracker. The extractor produces `proposed` rows only, enforced by the service and by a DB CHECK, and **nothing reads `domain_rules`**: the only non-test readers are the extractor's own dedupe at `services/domainExtractService.ts:377` and its insert at `:399` | N/A | L | **Remove claim.** `website/lib/site.ts:324` already states the opposite as a deliberate position |
| C12 | The rule is shown before code is written; Apply or Override | **NOT BUILT** | Looked in: `src/components/plan/PlanPanel.tsx`, `src/components/runs/RunPanel.tsx`, `src/pages/run-detail.tsx`, `routes/runs.ts`, `services/runService.ts` | No per-run rule step exists. `grep -ri "business.rule\|domainRule\|domain/extract"` over all of `artifacts/dev-copilot/src` returns **nothing**. The confidence gate (C17) is the only pre-generation human step and it reviews the file plan, not a rule | N/A | M, after C15 | Build, or remove claim |
| C13 | An override is written back to the work item and to the audit log | **NOT BUILT** | Looked in: `adapters/jiraAdapter.ts`, `adapters/azureDevOpsAdapter.ts`, `services/plmWrite.ts`, `services/plmService.ts`, all `audit.log` call sites | The only tracker comment write in the codebase is inside `closeTask`: `adapters/jiraAdapter.ts:256` posts "Closed via Kandryn. Commit: …" and `adapters/azureDevOpsAdapter.ts:183` patches `System.History`. Both fire only when an item is marked done (`routes/workItems.ts:78`). **Azure DevOps checked as asked: same picture.** No audit action for a rule override exists; the 59 actions in use are listed in C32 | N/A | S to M | Build, or remove claim |
| C14 | Generated code cites the confirmed business rule | **NOT BUILT** | `stack/prompts.ts:79` `taskSection` is the single injection point and carries only `contextPack`, `styleGuide`, title, description and acceptance criteria | No rule reaches a prompt, so nothing can cite one. The nearest shipped behavior is Karpathy Rule 4 (`services/stackPromptBuilder.ts:39`), which maps code to **acceptance criteria**, not to a rule | N/A | M, after C12 | Build, or remove claim |
| C15 | Domain extraction across a project, in a knowledge view | PARTIAL | route `routes/domain.ts:53` `POST /projects/:id/domain/extract`, 202 · service `services/domainExtractService.ts`, `services/domainExtractCore.ts` · dispatcher step 9 `routes/internal.ts:10` | **No UI and no read endpoint.** `routes/domain.ts:9-21` records the decision: there is deliberately no listing, because handing out `proposed` statements before anything can confirm them invites a caller to treat them as settled. So the feature cannot be seen, let alone demonstrated | Y `services/domainExtract.test.ts`, `services/domainRule.test.ts`, `scripts/domain-verify/extract.ts` | M | Build (this is the 2c review queue) |

### Run pipeline

| ID | Claim (short) | Verdict | Evidence | What is missing | Tests | Effort | Recommendation |
|---|---|---|---|---|---|---|---|
| C16 | One-click run from a card; Schedule; auto-commit off by default | SHIPPED | UI `src/pages/project-board.tsx:323` `onRun`, `:324` `onSchedule`; `src/components/runs/RunPanel.tsx:73` `useState(false)` for auto-commit, `:254` "Schedule for later", `:290` "Run now" · route `routes/runs.ts:105` answers 202, client fires `:506` `/execute` without awaiting · service `services/runService.ts` | nothing | Y `src/lib/runTimeline.test.ts` covers the timeline side; `services/backgroundWork.guard.test.ts` pins the handoff | — | Keep |
| C17 | Plan review gate below a threshold; Approve, Edit, Reject | SHIPPED | UI `src/pages/run-detail.tsx:486` gate detection, `:504` "Approve & generate", `:507` "Edit plan", `:509` "Reject" · route `routes/runs.ts:689` approve, `:728` reject, `:602` revise, `:636` regenerate · service `services/confidenceScore.ts`, `services/confidence.ts`, `services/runService.ts` | nothing. The 0.6 default threshold and the four signal weights are uncalibrated placeholders, which is a tuning question and not a claim gap | Y `services/confidenceScore.test.ts`, `services/backgroundWork.guard.test.ts` | — | Keep |
| C18 | Raptia and Fovea generate two proposals in parallel | SHIPPED | UI `src/lib/agents.ts:5` the display names · route `routes/runs.ts:506` · service `services/aiService.ts:403` both jobs pushed, `:430` `Promise.allSettled` | nothing, with one precondition worth stating in copy: both jobs always launch, so **a workspace holding only one provider key gets one proposal** plus an amber failure note (`services/runService.ts` reads `runs.agent_failures`). A run where every agent fails now throws rather than reporting success | Y `services/aiServiceRepair.test.ts` | — | Keep |
| C19 | Synthesia ranks with a confidence verdict and six scores including surgical precision | PARTIAL | UI `src/pages/run-detail.tsx:1796` prints the weights verbatim · service `services/aiService.ts:658` `weightedScore10` | The six weighted dimensions are correctness 30, coherence 15, conventions 15, AC coverage 15, readability 15 and **minimal diff 10** (`services/aiService.ts:660-665`). A dimension named `surgicalPrecision` exists but carries **weight 0** (`services/aiService.ts:853`) and the UI shows it under "Behaviour signals" with a reason and no score (`run-detail.tsx:1775-1782`). So "six scores including surgical precision" names the wrong sixth | Y `services/coherenceScoring.test.ts` pins the coherence dimension | S | Soften copy. `website/lib/site.ts:58` already words this correctly; reuse that wording |
| C20 | Commit opens a branch and a PR; Kandryn never merges | SHIPPED | UI `src/pages/run-detail.tsx:298` · route `routes/runs.ts:808` · service `services/runService.ts:797` and `:1079` branch `task/<id>` | nothing. Verified by exhaustion: `grep -rn "pulls/.*merge\|\.merge(\|mergePullRequest\|auto_merge"` over `artifacts/api-server/src` returns **no match**. There is no code path that merges | N | — | Keep |
| C21 | Veria checks the committed change against every acceptance criterion | SHIPPED | UI `src/pages/run-detail.tsx:372` guard and trigger · route `routes/runs.ts:914` · service `services/veriaService.ts:72` prompt, criteria enumerated at `:75` | nothing. Requires a committed suggestion and is started by a person | Y `services/veriaService.test.ts` | — | Keep |
| C22 | Aegis scans OWASP Top 10, posts `kandryn/security`, High or Critical blocks, Remediate Now fixes in the same session | PARTIAL | UI `src/pages/run-detail.tsx:391` `onAegis`, `:781` `AegisSection` · route `routes/runs.ts:1094` scan, `:1558` remediate, `:1781` override · service `services/aegisService.ts:150` prompt and `:179` severities, `services/securityStatus.ts:72` the check context, `shared/types/branding.ts:20` `kandryn/security` | The gate and the check are exactly as claimed, fail-closed on an unscanned file. Two wording problems. (a) **"Remediate Now fixes in the same session" overstates it:** `routes/runs.ts:1696-1712` inserts a `scheduled` run for the cron dispatcher and the app's own response says "it starts automatically within a few minutes" (`:1753`). (b) OWASP coverage is **per file with no cross-file or manifest context** (`aegisService.ts:150` "THIS FILE ONLY"), so broken access control and vulnerable components are largely out of reach — already recorded in `CLAUDE.md` | Y `services/aegisService.test.ts`, `services/securityStatus.test.ts` | S | Soften copy on both points, keep the rest |
| C23 | Narratia writes a runbook to Markdown in the PR, Confluence or Notion | SHIPPED | UI `src/pages/run-detail.tsx:787` `NarratiaSection`, `:148` target state · route `routes/runs.ts:1358` · service `services/narratiaService.ts`, `services/narratiaPushService.ts:38` markdown, `:60` Confluence, `:125` Notion | nothing. The eight sections the site names match `services/runEventCore.ts:223-233`. Confluence and Notion each return `null` when unconfigured, so the runbook still saves | N | — | Keep |
| C24 | Test cases from the acceptance criteria, Given/When/Then, happy path, edges, failures | SHIPPED | UI `src/components/tests/TestStage.tsx` · route `routes/tests.ts:99` · service `services/aiService.ts:1026` prompt; "at minimum one happy-path case and one edge/failure case" per criterion at `:1043` | nothing. Requires a committed change | N | — | Keep |
| C25 | Cases pushed to the tracker; script committed to the same PR | SHIPPED | UI `src/components/tests/TestStage.tsx:216` "Commit to PR", `:247` "Push selected to PLM", `:272` "Push item to PLM" when unlinked · route `routes/tests.ts:181` commit-script, `:270` push · service `services/plmWrite.ts`, `services/gitService.ts` `branchHeadSha` so the script stacks on the open PR | nothing | N | — | Keep |
| C26 | Test automation script in the customer's preferred technology, user chooses | **NOT BUILT** | route `routes/tests.ts:141` `framework: stack?.testFramework ?? ""` · service `services/aiService.ts:1027` `input.framework \|\| stack?.testFramework \|\| "the project's test framework"` | There is **no user choice anywhere**: `POST /work-items/:id/tests/generate` parses only the id and has no body schema, and `TestStage.tsx` has no framework control — it displays the framework at `:208` as a read-only badge. The marketed list also includes TestNG and Playwright, which the detector cannot produce (C08) | N | S | Build. A framework field on the request plus a select, validated against a named list, is small |
| C27 | Run order checks across dependent work items | SHIPPED | UI `src/components/sequence/SequenceDialog.tsx` reached from `src/components/runs/RunPanel.tsx:298`; `src/components/board/RunOrderView.tsx` reached from `src/pages/project-board.tsx:191` · route `routes/sequence.ts:28` check, `:37` impact, `:100` run-order, `:119` policy, `:174` admin reads · service `services/sequenceService.ts`, `services/sequenceGate.ts` | nothing claimed is missing. Two known limits: `out_of_rank` is Azure DevOps only because Jira has no synced backlog rank, and `inferred_prerequisite` is never produced, so every edge came from a tracker or a human | Y `services/sequenceGraph.test.ts`, `sequenceImpact.test.ts`, `sequenceRecordHash.test.ts`, `src/lib/overrideReady.test.ts`, `scripts/sequence-verify/` | — | Keep |
| C28 | Activity feed shows each step live | PARTIAL | UI `src/components/runs/RunTimeline.tsx`, logic `src/lib/runTimeline.ts` · route `routes/runs.ts:419` `/runs/:id/events` · service `services/runEvents.ts`, `services/runEventCore.ts:118` the type and field allowlist | Four of the five marketed steps exist as stages: context (work item, parent item, document passage, repository graph, stack profile, UI style profile), planning, generation, ranking, plus coherence, commit, review, security and runbook (`runEventCore.ts:191-210`). **"Matching rule" does not exist** and cannot, because no rule step exists (C12) | Y `services/runEventCore.test.ts`, `runEvents.test.ts`, `runEventsInstrumentation.test.ts`, `src/lib/runTimeline.test.ts`, `scripts/runevents-verify/` | S | Soften copy: drop the rule step |

### Governance and security

| ID | Claim (short) | Verdict | Evidence | What is missing | Tests | Effort | Recommendation |
|---|---|---|---|---|---|---|---|
| C29 | Context recorded by reference, not copied | SHIPPED | UI `src/pages/run-detail.tsx:521` Context cell · route `routes/runs.ts:506` writes it · service `services/contextPack.ts:64` the manifest shape, `:71` identifiers only; `services/runService.ts:524` persists to `runs.context_manifest` | nothing. The manifest carries counts, tracker keys, paths and token costs, never pack text. `run_events` follows the same rule with a per-type allowlist | Y `services/contextPack.test.ts`, `services/runEventCore.test.ts` | — | Keep |
| C30 | Ticket and document text are untrusted and cannot instruct the agents, on every model call | PARTIAL | service `services/contextPack.ts:123` delimiter neutralizing, `:132-137` ancestors wrapped, `:158` passages wrapped, `:143` and `:152` the framing sentences; `services/sequenceImpactService.ts:259`; `services/domainExtractCore.ts:100-116` | **The work item's own text is raw on every call.** `stack/prompts.ts:79-86` `taskSection` interpolates title, description and acceptance criteria with no wrapper, and it feeds both `buildPrompt` (`:89`) and `buildPlanPrompt` (`:118`). The same is true of `services/planningService.ts:401-404`, `services/veriaService.ts:84-86`, `services/aegisService.ts:155`, `services/narratiaService.ts:61`, `services/aiService.ts:922` (breakdown) and `:1030` (test generation). So three of nine model call sites delimit, six do not, and the one that matters most — the field a tracker user types into — is in the undelimited group | Y for what exists (`contextPack.test.ts` has a delimiter-escape case) | S | **Build.** This is the highest value per hour in the report |
| C31 | Documents scoped to their own project's runs | SHIPPED | route `routes/knowledge.ts` · service `services/knowledgeRetrieval.ts:110-112` filters `c.user_id`, `c.project_id` **and** `s.status = 'ready'`; `services/contextService.ts:100` resolves the project **owner's** id so a team member's run still retrieves the owner's documents | nothing | Y `services/knowledgeStorage.test.ts`, `scripts/knowledge-verify/` | — | Keep |
| C32 | Audit log records every action with who and when, including rule overrides, hash-chained | PARTIAL | UI `src/components/settings/AuditTab.tsx:197` verify call, `:305-312` the result copy · route `routes/audit.ts:19` list, `:56` CSV, `:76` actions, `:82` verify (admin only) · service `services/auditService.ts:127` `verifyChain` calling `audit_log_verify`; 59 distinct actions in use, including `run.triggered`, `run.scheduled`, `run.committed`, `credential.set`, `member.role_changed`, `sequence.override_confirmed`, `aegis.gate_overridden` | Two things. (a) **"including business rule overrides" is vacuous** — no such action exists, because no override exists (C13). (b) The hash chain and the verifier are a trigger and two functions in `docs/db/0033_audit_hash_chain.sql:46,69,78`, and **`drizzle-kit push` does not create triggers**. On a database where 0033 was not applied by hand, the rows are silently mutable and `/audit/verify` would fail on a missing function. Not verifiable from here; see G | Y `services/auditImmutability.test.ts` (DB-level) | S | Soften copy (drop the rule clause), confirm 0033 is applied in production |
| C33 | Role-based access in workspaces | SHIPPED | UI `src/components/settings/TeamTab.tsx:366`, `src/pages/ProjectSettingsPage.tsx` hides General for non-owners · route `middlewares/team.ts` `requireAdmin` on every team write · service `services/resourceAdmin.ts:35` `canAdminister`, roles at `lib/db/src/schema/teams.ts:4` | nothing, provided the copy does not imply more than two roles. There are exactly two: `admin` and `member`. There is no viewer or read-only role | Y `services/resourceAdmin.guard.test.ts` | — | Keep |
| C34 | Leadership reporting: delivery rate, agent win rate, security posture, time to PR | SHIPPED | UI `src/pages/reports/ExecutiveReports.tsx:56` delivery rate, `src/pages/reports/managerPanels.tsx:291` agent win, `:422` time to PR, `:469` security posture · route `routes/reports.ts:1024` executive, `:655` agent-win, `:751` throughput, `:787` time-to-pr, `:903` security-posture, plus 8 admin reads · service queries inline in the route | nothing. All four named metrics have a route and a panel | N | — | Keep |

### Copy-only and commercial

| ID | Claim (short) | Verdict | Finding | Recommendation |
|---|---|---|---|---|
| C35 | "The first AI Software Delivery Engine" / "first of its kind" | COPY ONLY | Not verifiable in code, and **not present on the website**: a case-insensitive grep for "first of its kind", "first AI", "the first software", "only platform" and "industry first" over `website/lib` and `website/app` returns nothing. The claim lives only in the decks | Flag for legal and copy review. Do not add it to the site |
| C36 | Modeled value figures (4 to 12% hours, 5 to 16% cost, 2x to 6x return) labeled modeled | COPY ONLY | **Confirmed absent from the website.** Greps for the ranges, "modeled", "modelled", "ROI" and "return on" find nothing, and a sweep for any percentage or multiplier in site copy finds only the Synthesia weights (`website/lib/site.ts:60`) and the 99.9% uptime target in Terms (`website/app/terms/page.tsx:153`). No page presents them as measured, because no page presents them | Keep off the site. Keep the "modeled" label in the decks |
| C37 | Industry statistics (Faros AI, Veracode) carry sources | COPY ONLY | **Confirmed absent from the website**: no match for "faros" or "veracode" anywhere in `website/`. Deck-only | Verify sourcing in the deck. Keep off the site, or add with the citation |
| C38 | No model or vendor names in marketing copy; vendors only in disclosures | SHIPPED (enforced) | `cd website && npm run check:copy` → **clean, 93 files scanned, 18 disclosure lines allowlisted**. The gate is `website/scripts/check-copy.mjs` with `website/scripts/copy-allowlist.json`. Anthropic and OpenAI appear only on `/trust`, `/privacy` and `/terms`, deliberately. Note the gate is **not wired into `build`** | Keep. Consider wiring `check:copy` into `build` |
| C39 | Website pages claiming anything rated PARTIAL or NOT BUILT | PARTIAL | Six findings, in section D | See D |
| C40 | Terms and Privacy name Kandryn, Inc.; Trust makes no unbackable certification or date claims | **NOT MET on the entity; PARTIAL on the dates** | Terms and Privacy name **Venakan Info Solutions LLC**, not Kandryn, Inc., in seven places: `website/app/terms/page.tsx:40,170,178,211` and `website/app/privacy/page.tsx:33,40,234`. On certifications the Trust page is honest and says so explicitly at `:709` ("We do not claim certifications we do not have"), labeling SOC 2 Type II "In progress", ISO 27001 "Planned", pen test "Scheduled". The **dates** are the exposure: five rows promise Q4 2026, which ends in four weeks (`:92,93,94,96`), EU residency is promised for 2027 (`:594`), and the page says "Last reviewed: September 2026" (`:256`) with a sub-processor table last updated August 2026 | Fix the entity or the deck, whichever is wrong. Re-date the Trust page before January |

---

## C. First-pass findings, confirmed or corrected

**F1. Business rule confirm and override flow is NOT BUILT as claimed. — CONFIRMED,
and it is slightly worse than stated.**
`services/domainExtractCore.ts`, `services/domainExtractService.ts` and
`POST /projects/:id/domain/extract` (`routes/domain.ts:53`) all exist, plus
dispatcher step 9. Nothing in `artifacts/dev-copilot/src` references any of it:
`grep -ri "domain/extract\|domainRule\|domain_rules\|domainExtract\|business.rule"`
over the whole app returns **zero matches**. Beyond what the hypothesis said,
there is also **no read endpoint at all**, by design and with the reason recorded
at `routes/domain.ts:9-21`, and **nothing reads `domain_rules`** anywhere: the
only non-test readers are the extractor's own dedupe (`domainExtractService.ts:377`)
and its insert (`:399`). No per-run rule step, no Apply or Override control, no
tracker write-back, no audit action. The prompt path confirms it from the other
end: `services/contextPack.ts` compiles ancestors and document references only,
and `stack/prompts.ts:79` `taskSection` is the single injection point.

**F2. Tracker comment write-back: no caller for rule overrides. — CONFIRMED,
Azure DevOps included.**
`adapters/jiraAdapter.ts:256` posts a comment, and it is reached only from
`closeTask`, after the Done transition, with the fixed body "Closed via Kandryn.
Commit: …". Azure DevOps is the same shape: `adapters/azureDevOpsAdapter.ts:174`
`closeTask` patches `/fields/System.History`. Both are reachable only from
`routes/workItems.ts:78` (a `done` status change) and the legacy
`routes/taskActions.ts:319`. There is no other comment write in the codebase and
no override path to call one.

**F3. The test script framework is the detected stack's framework; no user
choice. — CONFIRMED.**
`routes/tests.ts:141` passes `framework: stack?.testFramework ?? ""` into
`generateTests`, which falls back again at `services/aiService.ts:1027`. The
route has no body schema for `generate` — it parses only the id — and
`TestStage.tsx:208` renders the framework as a read-only badge beside the script.
The videos' picker does not exist, and TestNG and Playwright are not values the
detector can emit.

**F4. Stack detector frameworks and test frameworks. — PARTLY CORRECTED. The
hypothesis is wrong about Spring Boot.**
The detector's actual values (`stack/detector.ts`):

- `backend`: `dotnet`, `java-spring`, `python`, `nodejs` (`:115-123`). **`java-spring` is
  produced from `pom.xml` or `build.gradle`**, so "Java Spring Boot" is a real
  detected value, and `stackPromptBuilder.ts:92` carries a Spring Boot 3
  instruction block for it. The hypothesis said there is no Spring Boot; there is.
- `frontend`: `angular`, `vue`, `react`, `none` (`:107-113`).
- `language`: `csharp`, `java`, `python`, `typescript`, `javascript` (`:127-135`) —
  exactly the five marketed.
- `database`: `postgresql`, `sqlserver`, `mysql`, `sqlite`, `oracle`, `unknown`
  (`:60-84`) — all five marketed.
- `packageManager`: `nuget`, `maven`, `gradle`, `pip`, `yarn`, `npm` (`:139-149`) —
  all six marketed.
- `testFramework`: `jasmine`, `jest`, `xunit`, `nunit`, `mstest`, `junit`,
  `pytest`, `none` (`:86-104`) — all seven marketed.

So **TestNG, Playwright and Cypress are the only genuinely absent items**, and
Express, Django and Flask are not separate values (Express falls under `nodejs`,
Django and Flask under `python`, each with a prompt block that names both
FastAPI and Django at `stackPromptBuilder.ts:97`). Two real defects found while
checking: `nunit` and `mstest` have no entry in `testInstructions`, and `sqlite`
and `unknown` have none in `dbInstructions`, so those detected values produce no
guidance.

**F5. The "likely shipped" list. — CONFIRMED, with four corrections.**
All thirteen are reachable in the UI, with evidence in section B. The
corrections:

1. **Synthesia's six dimensions do not include surgical precision as a scored
   one.** The sixth weighted dimension is minimal diff at 10%
   (`aiService.ts:665`); `surgicalPrecision` carries weight 0 (`:853`) and renders
   as a behaviour signal with no score (`run-detail.tsx:1775`).
2. **Remediate Now is not same-session.** It queues a `scheduled` run for the
   five-minute dispatcher (`routes/runs.ts:1696`), and the app says "within a few
   minutes" (`:1753`).
3. **Untrusted-input delimiting in `contextPack` is real but narrow.** It covers
   ancestors and document passages, not the work item's own text, and not the six
   other prompts. See C30.
4. **The hash-chained audit log depends on a hand-applied migration.** The
   trigger and the `audit_log_verify` function live only in
   `docs/db/0033_audit_hash_chain.sql`, which `drizzle-kit push` does not create.

Everything else held: the plan review gate, two parallel proposals, Veria, Aegis
with a commit status on GitHub and a pull request status on Azure Repos,
Remediate, Narratia to all three targets, test cases with both push paths,
scheduled runs, sequence checks, the audit verifier in the UI, the Kandryn
Agents workspace setting, and the executive reports.

**F6. Coherence has csharp, java, python and typescript. — CONFIRMED, all four
wired.**
`services/coherence/index.ts:25-30` registers four modules: `.cs`, `.ts` and
`.tsx`, `.py`, `.java`. All four are dispatched through `extractorFor` (`:33`) and
reach runs through `services/runService.ts:18` and `:133`. Each has its own test
file. **Not covered: `.js` and `.jsx`, `.vue`, `.razor`**, so a JavaScript-only
change scores a neutral 100 on a 15% dimension even though JavaScript is a
marketed language. This also makes `website/lib/site.ts:60` stale in the
product's favour: it still says coherence "runs on multi-file C# changes today
and scores neutral everywhere else."

---

## D. Website copy that overstates the product (C39)

The website is the most accurate of your materials and in two places it is more
conservative than the product. Six items, in priority order.

**D1. Two use-case pages promise an artifact the product does not produce.**
`website/lib/content/useCases.tsx:120` and `:264`, rendered under the heading
"What comes back" (`website/app/use-cases/[slug]/page.tsx:95`).

> "A decision table the rule owner can read without opening an editor."
> "The transition table, which outlives the change and is the thing the next person reads."

A run returns suggestions, a diff, a plan, test cases and a runbook. It produces
no decision table and no transition table. Both tables exist as illustrations on
the page, not as outputs. Under "What comes back" a reader will take them as
deliverables.

Suggested replacements:

> "Acceptance examples for the qualifying case and the non-qualifying case, which you can review as a table before anyone reads code."

> "Transition tests covering the return and the resubmission, so the exit condition is written down with the entry condition."

**D2. `SECURITY_PRINCIPLES` says "only" and it is no longer true.**
`website/lib/site.ts:305`. Already item 1 in the ledger's known gaps, backlogged
because it is a security claim. Restating it here because it is a security claim
that a prospect's security reviewer will test.

> "Only the files the change planner selects as relevant to the work item, plus the detected stack profile, are passed to the agent pipeline."

Since 0040, 0041 and 0042 the pack also carries the parent chain, retrieved
document passages and the UI style guide.

Suggested replacement:

> "The agent pipeline receives the files the change planner selects as relevant to the work item, the detected stack profile, the parent story and epic above the item, passages retrieved from documents you uploaded to that project, and the project styling when a change touches the interface. The planner additionally sees the directory listing, file names only, capped, so it can target paths that exist."

**D3. The FAQ says nothing outside the repository is read.**
`website/lib/site.ts:313`, ledger item 2.

> "No other file contents leave the repository, and nothing outside the repository you bound to the project is read at all."

Uploaded documents are outside the repository and are read on every run that
matches them.

Suggested replacement:

> "No other file contents leave the repository. The only material read from outside it is what your team put there on purpose: the work item and its parents from your tracker, and passages from documents you uploaded to the project."

**D4. The changelog claims Go support, and claims the agents detect the stack.**
`website/lib/site.ts:293`, ledger item 6.

> "Raptia and Fovea now detect your stack, React, Node, .NET, Java Spring Boot, Python, Go, and write idiomatic code for each without being told."

Go is not a value the detector can produce (`stack/detector.ts:127-135`), and
detection happens once at repository connect, not inside the agents.

Suggested replacement:

> "Stack-aware generation. When a repository connects, Kandryn reads its files for the language, framework, database, test framework and package manager already in use, and gives those conventions to both generation agents."

**D5. The coherence line understates the product.**
`website/lib/site.ts:60`.

> "Coherence (15%) - a mechanical cross-file check. It runs on multi-file C# changes today and scores neutral everywhere else, so on other stacks the weight neither helps nor penalises a suggestion."

It now runs on C#, TypeScript, Python and Java.

Suggested replacement:

> "Coherence (15%) - a mechanical cross-file check. It runs on multi-file changes in C#, TypeScript, Python and Java, and scores neutral on other languages, so there the weight neither helps nor penalizes a suggestion."

**D6. The Trust page dates are about to expire.**
`website/app/trust/page.tsx:92,93,94,96` all promise Q4 2026, which ends in four
weeks; `:594` promises EU residency in 2027; `:256` says "Last reviewed:
September 2026" while 0040 through 0053 shipped after that. Ledger item 5 covers
the review date. No wording change is suggested, because the right fix is a
decision about the dates, not a sentence.

Two things the website does **not** claim, worth knowing before anyone edits it:
it makes no built-in-rule claim anywhere and explicitly disclaims one at
`website/lib/site.ts:324`, and it describes the Synthesia dimensions correctly at
`:58`, behaviour signals and all. If the decks and the site have to converge,
the site is the better starting text.

---

## E. Build plan for the gaps worth building

Grouped into seven PRs. Nothing has been started. The order matters only where
noted.

### PR-A — Delimit the work item's own text on every model call (C30)

**Why first.** It is the smallest change with the largest claim recovered, it
touches no schema and no UI, and the mechanism already exists and is tested.

**Scope.** Wrap title, description and acceptance criteria in `<untrusted>` with
`escapeUntrusted` applied, at every site that interpolates them, and add the
framing sentence the context pack already uses. Export the escape helper from
`services/contextPack.ts` rather than copying it.

**Files.** `services/contextPack.ts` (export the helper),
`stack/prompts.ts:79-86`, `services/planningService.ts:401-404`,
`services/veriaService.ts:84-86`, `services/aegisService.ts:155`,
`services/narratiaService.ts:61`, `services/aiService.ts:922` and `:1030`. New
test beside `contextPack.test.ts`, plus a source-level guard in the style of
`modelKey.guard.test.ts` so a new prompt cannot interpolate a ticket field raw.

**Risks.** Prompt changes move model output. Every one of these prompts is
zod-validated with one retry, so a format regression surfaces as a 422 rather
than silently, but the Aegis and Veria prompts are the ones to watch: both ask
for severity judgements and extra framing can shift the distribution. Re-run one
real run per prompt on the deploy before calling it done. The delimiter must be
neutralized in the ticket text or the claim is theatre.

**UI states.** None.

### PR-B — Azure Repos add-file fix (C02)

**Scope.** Choose `changeType` per op: `"add"` for `create`, `"edit"` for an
existing path, `"delete"` unchanged. The suggestion files already carry `op`
(`suggestion_files.op`), so nothing needs to be inferred.

**Files.** `services/gitService.ts:415`. A unit test on the request body shape;
the existing suites have no Azure fixture, so this is a new one.

**Risks.** Azure rejects `"add"` on a path that already exists, so an `edit` op
whose file was deleted upstream now fails differently. Verify against a real
Azure Repos repository; nothing in the sandbox can reach one. GitHub is untouched.

**UI states.** The existing commit-failure toast carries the provider message.
Worth checking it reads sensibly for the new Azure error.

### PR-C — Stack coverage gaps (C08, C09)

**Scope.** Three independent fixes: add `nunit` and `mstest` to
`testInstructions` and `sqlite` to `dbInstructions`; pass a content reader at the
re-detect route so a re-detect does not downgrade the profile; add the first unit
test for `detectStack`.

**Files.** `services/stackPromptBuilder.ts:103-137`,
`routes/repositories.ts:167`, new `stack/detector.test.ts`.

**Risks.** The re-detect change makes that route fetch file contents, so it gets
slower and burns API calls against the git provider; it is capped at 25 signal
files and 20,000 characters each, which is the same budget `connect()` already
pays. The detector test will pin current behavior including the `react`-for-any-
`package.json` quirk; write it to document that, not to bless it.

**UI states.** None.

### PR-D — Choose the test framework (C26)

**Scope.** An optional `framework` on the generate request, validated against a
named list; a select in `TestStage` defaulting to the detected value and labeled
as detected; the chosen value persisted with the script so a reload shows what
was used.

**Files.** `routes/tests.ts:99-141` (add a body schema), `services/aiService.ts`
`TestGenInput`, `src/components/tests/TestStage.tsx`,
`src/services/api.ts`, and `suggestions.test_script` already carries `framework`
so no migration is needed. Decide whether TestNG, Playwright and Cypress go on
the list: the generator can be told any framework name, so offering them is a
prompt change, not a detector change, but the marketing should then say "choose"
and not "detected".

**Risks.** A framework the repository does not have produces a script that does
not run. Say so in the control's help text rather than filtering the list.

**UI states.** Default to detected; detected is `none` (show the list with
nothing preselected and require a choice); a chosen framework that disagrees
with the detected one (show both, do not warn); regenerate after a change
replaces the script and clears push status, which the existing code already does.

### PR-E — Domain rule review queue (C15, and the prerequisite for C12 and C14)

**Scope.** This is the planned 2c. A read endpoint for `proposed` rules with
their evidence, a confirm and a reject with a mandatory reason, and a queue in
project settings beside Knowledge and UI style. The DB CHECKs from 0052 already
require a reviewer on `confirmed` and a reason on `rejected`, so the server only
has to supply them.

**Files.** `routes/domain.ts` (new reads and two writes), a new
`services/domainReviewService.ts` or an extension of
`services/domainExtractService.ts`, `lib/db/src/schema/domainRules.ts` (no shape
change expected), new `src/components/domain/DomainRulesPanel.tsx`, a tab in
`src/pages/ProjectSettingsPage.tsx`, display logic in a new `src/lib/domainView.ts`
so it can be tested, and two audit actions. Access should copy the UI style rule:
read on the list predicate, write on `canAdminister`, 403 when visible but not
yours.

**Risks.** The reason `routes/domain.ts:9-21` gives for having no read endpoint
is that `proposed` statements handed out before anything can confirm them get
treated as settled. The queue has to make status unmissable in the UI, not a
badge in a corner. The extraction is one model call over one bundle, so a large
project yields a long queue in one go; decide the paging and the per-extraction
cap before building the panel.

**UI states.** Empty (never extracted); queued; extracting; failed with the
reason on the row; proposed rules with evidence links; confirmed; rejected with
the reason; superseded; a non-admin viewing read-only; extraction already running
(409); no model key (424).

### PR-F — Per-run rule apply and override (C12, C13, C14). Depends on PR-E

**Scope.** Resolve the confirmed rules bearing on a work item before generation;
show them with their evidence; let a person apply or override with a recorded
reason; inject only applied rules into the generation prompts; write the override
to the tracker as a comment and to the audit log; cite the applied rule in the
explanation.

**Files.** `services/runService.ts` (a resolve step beside `resolveStyleGuide`,
after planning for the same reason), `services/contextPack.ts` or a new
`services/ruleGuide.ts` for the prompt block, `stack/prompts.ts` `taskSection`,
`routes/runs.ts` (a decision endpoint, written in one transaction like the
sequence override), a new `rule_decisions` table with a 0054 migration and an
idempotent `docs/db/0054_*.sql`, `adapters/jiraAdapter.ts` and
`adapters/azureDevOpsAdapter.ts` (a comment method that is not `closeTask`),
`services/plmWrite.ts`, new audit actions, `src/components/runs/RunPanel.tsx` or
a new dialog, `src/pages/run-detail.tsx`, and `services/runEventCore.ts` for the
rule step on the timeline that C28 currently cannot show.

**Risks.** This is the one that needs the most care, for the reason already
written down in `CLAUDE.md`: an extracted rule is a model inference, and stored
as fact and injected into every prompt, one wrong rule poisons every later run
confidently and invisibly. Hence evidence on every rule, a human gate before
first use, and only confirmed rules injected. Second risk: a tracker comment is
an outward-facing write to the customer's system, so it needs the same
"only when you ask" posture the rest of the product has, and the site says so in
three places. Third: whether an applied rule or the acceptance criteria win is an
open question in `CLAUDE.md` and should be decided before, not during.

**UI states.** No rules for this item (run exactly as today); rules found and
applied; applied with a rule the person then overrode; override without a reason
(blocked); a rule whose evidence file has since changed; tracker comment failed
but the run proceeded; a non-admin who may read the rules but not decide; the
decision recorded while the run is already past the gate (refuse).

### PR-G — Copy corrections (C19, C22, C28, D1 to D5, C32, C40)

**Scope.** The six website edits in section D, plus the three deck and video
corrections: the sixth Synthesia dimension, "Remediate Now" immediacy, and the
"matching rule" timeline step. Add a ledger row before each edit, per the rule in
`CLAUDE.md`. The entity question (C40) and the Trust page dates (D6) are
decisions for you and counsel, not edits I would make.

**Files.** `website/lib/site.ts`, `website/lib/content/useCases.tsx`,
`docs/marketing-claims.md`, and the deck sources outside this repository.

**Risks.** `check:copy` has em-dash ceilings of 0 for `website/lib/site.ts` and
`website/app/trust/page.tsx`, so any replacement text must avoid them. It is not
wired into `build`, so run it explicitly.

---

## F. Typecheck and test results

Run on `9a1690c` with no changes in the working tree.

| Command | Result |
|---|---|
| `pnpm run typecheck` | **pass**, exit 0. Four projects: `artifacts/api-server`, `artifacts/dev-copilot`, `artifacts/blue-mantis`, `scripts` |
| `pnpm run test` | **pass**, exit 0. `artifacts/api-server` 490 tests, 490 pass, 0 fail, 0 skipped. `artifacts/dev-copilot` 125 tests, 125 pass, 0 fail, 0 skipped. **615 total, 0 failures** |
| `cd website && npm run check:copy` | **clean**, 93 files scanned, 18 disclosure lines allowlisted |
| `cd website && node --experimental-strip-types scripts/examples.test.ts` | **pass**, 6 of 6 |

Nothing was fixed, and nothing needed fixing.

**Claims with no test pinning them.** C01, C02, C06, C07, C08, C09, C19 (partly),
C23, C24, C25, C29 (partly), C34. The one worth naming on its own is **C08: there
is no test for `stack/detector.ts`**, the file the entire supported-stacks claim
rests on. PR-C adds one.

---

## G. What I could not verify, and what would settle it

1. **Whether the audit hash chain is live in production (C32).** The trigger and
   `audit_log_verify` exist only in `docs/db/0033_audit_hash_chain.sql`, and
   `drizzle-kit push` does not create triggers, silently. A database brought up
   by push alone has the table and the columns but no chain, and every other
   check still passes. **Settles it:** in the Supabase SQL editor,
   `SELECT tgname FROM pg_trigger WHERE tgname = 'audit_log_chain_trg';` and
   `SELECT proname FROM pg_proc WHERE proname = 'audit_log_verify';` — both must
   return a row. The same applies to 0038's override-immutability trigger.
2. **Whether "Use Kandryn Agents" is available on the production deployment
   (C05).** The code is complete and refuses the mode when the platform keys are
   absent. Whether `KANDRYN_ANTHROPIC_API_KEY` and `KANDRYN_OPENAI_API_KEY` are
   set in Vercel decides whether a prospect sees the option at all. **Settles
   it:** the Vercel environment variable list for `kandryn-ai-app`, or
   `GET /api/config/agents` on a signed-in session, where `platformAvailable`
   answers directly.
3. **Whether the Azure Repos add-file defect is really a failure in practice
   (C02).** I read the request body and the Azure DevOps Push API contract, but
   nothing in the sandbox can reach a real Azure Repos repository. **Settles
   it:** one run on an Azure-backed project whose plan contains a `create` op.
4. **Whether any deck or video claim differs from what the brief summarized.**
   The decks, one-pager, playbook and seven videos are not in this repository, so
   every verdict on C11, C12, C13, C14, C19, C22, C26, C35, C36 and C37 is
   against the brief's wording, not against the materials. **Settles it:** the
   deck and video sources, or a transcript.
5. **Whether the dead `src/components/layout.tsx` should be revived or deleted
   (C07).** It contains the exact marketed "Repository connected! Detected
   stack:" chips and nothing imports it. Which way to go is a product decision.
6. **Whether Go was ever supported (D4).** The changelog entry dated 2026-08-01
   names it; no version of `stack/detector.ts` in the current tree produces it. I
   did not search the git history. **Settles it:**
   `git log -p --all -- artifacts/api-server/src/stack/detector.ts | grep -i go`.
7. **Runtime behaviour generally.** Everything in this report is static reading
   plus the local test suites, as instructed. No external service was called and
   no credential was used. Claims that depend on a live model, a live tracker or
   a live git provider are verified as far as the code path and no further.
