File and line references are as of commit fa74d61 (Dec 14, 2026); find things by name.

# Kandryn: MUMPS and VistA support, PR0 investigation

Read-only investigation, 2026-12-14. Nothing in the Kandryn repository was changed: no file, no branch and no migration. The working tree was verified clean at `fa74d61` before and after.

Public sources were cloned into a scratch folder outside the repository:
- WorldVistA/VistA-M: shallow, blob-less and sparse. Six packages were checked out for routines, plus `Packages/VA FileMan/Globals/DD.zwr`.
- WorldVistA/VistA: blob-less. Individual files were read with `git show`.
- The tool repositories listed under Q17: shallow clones.

No data global was opened. Q8 describes how data dictionary content was told apart from data.

---

## Answer

**Is this worth building, and how big is it?**

Yes, as a staged effort. It should not be treated as "add a language".

Today Kandryn cannot do useful work on a VistA repository:
- The stack detector calls it a JavaScript/npm project.
- The no-plan retrieval path never selects a `.m` file.
- Keyword ranking on paths cannot find routines whose names are four-letter namespace abbreviations.
- The preview, baseline scan and security scan treat `.m` as Objective-C.

Nothing in the edit pipeline corrupts a routine, though. Matching is exact and never trims. Line endings are preserved. A routine averages about 1.1k tokens, so a ten-file change fits the existing 48,000-character plan budget. The SAC is specific enough to turn most of its rules into pure text checks that mirror XINDEX message numbers.

A usable first release is roughly five to seven PRs, each about the size of SD-1b's parts:
1. detection and a VistA routine index (names, labels, call graph, package prefixes);
2. M-aware retrieval;
3. prompts carrying the SAC rule list;
4. a pure SAC/XINDEX-style text checker;
5. M-Unit test generation;
6. the M security rule set;
7. a KIDS-aware runbook.

Write the measurement set before claiming anything. The customer's own pipeline, running XINDEX and M-Unit on YottaDB, is where the real verdict comes from. Kandryn should not try to run M itself.

**The five findings that most change the plan**

1. **The brief's map of the sources is wrong in two places.** VistA-M does not contain CPRS or the RPC Broker Delphi source. Those are in WorldVistA/VistA (758 `.pas`, 416 `.dfm`, 39 `.dproj`). VistA-M's master branch was last updated on 2019-11-26, so the M sources Kandryn would learn from are seven years old. Customer repositories will be newer, and any rule we derive from VistA-M must be checked against the 2023 SAC, not against the code.
2. **Retrieval is the real gap, not generation.**
   - Routine names (`ORWDXA`, `SDAMA301`) never contain the words in a work item.
   - The no-plan context path filters by a JavaScript/Python extension list and returns nothing.
   - The planner sees the first 600 of 36,879 paths, in alphabetical order.

   M has a regular call syntax (`TAG^ROUTINE`, `$$TAG^ROUTINE`). Over the sampled packages, 106,889 routine calls and 36,609 labels extract with plain regular expressions, and indirection affects about 2.3% of lines. A static routine index is therefore cheap and gives retrieval what keywords cannot. It is the PR that makes everything after it worth doing.
3. **Code lives in globals as well as routines.** Option and protocol entry and exit actions, cross-references, input transforms and RPC definitions are M code stored in FileMan files (data dictionary fields of type K; file 8994 for RPCs). They ship in KIDS builds, not as `.m` files. The first release should change routines only. It should refuse a work item that needs a global-resident change, and record that change in the runbook as a KIDS step for a person to do. Kandryn should not write KIDS builds in the first release.
4. **The SAC makes editing a legacy routine expensive.**
   - It requires a routine released in a patch to be compliant as a whole, untouched lines included.
   - The second line carries a patch list that must be updated by hand.
   - The `Build n` piece must never be hand-edited.
   - 108 of 3,321 sampled routines already fail the first-line rule. 18 OR routines carry a "should not be modified" notice. 272 OR routines are compiled order-check output (`OCXOZ*`) that must never be edited.

   Generation needs these rules in the prompt, and a deterministic checker has to flag them. They also need per-customer input (patch number, namespace, version) that Kandryn does not collect today.
5. **Patient data is a design input, not an afterthought.**
   - `.zwr` global exports in a repository can hold patient-like records.
   - The public FOIA branch has a sibling branch of synthetic patients.
   - Kandryn's file discovery would read and send `.zwr` content as ordinary text.

   A hard exclusion of `.zwr`/`.gsa`/`.go` global exports (and `.KID` data sections) from every reader is needed before any M customer connects a repository. It must cover context, planner, baseline scan, code review, dependency read and the preview. The only exception is a named, opt-in data dictionary reader that keeps only `^DD` lines.

---

## A. Wiring

### Q1. Where a stack or language is named, and what adding M requires

**Answer.** The repository mentions MUMPS, M, FileMan, KIDS, `.zwr` and `.kid` nowhere. `.m` appears in exactly two places, both in a C/Objective-C extension group (`baselineScanCore.ts:50`, `preview/classifyRules.ts:576`).

A VistA-shaped repository today is detected as `frontend none, backend nodejs, database unknown, language javascript, testFramework none, packageManager npm`. Most "wrong" rows below follow from that one fact.

Sizes:
- **S** is under about 50 lines.
- **M** is a module with tests.
- **L** is a new subsystem.

Effect codes:
- **E** means excluded or ignored.
- **W** means wrong (misclassified, or told the wrong thing).
- **G** means handled generically, fine as is.
- **N/A** means not applicable to M.

| # | Area | File:lines | What it names or branches on | Effect on `.m` today | What adding M requires | Size |
|---|---|---|---|---|---|---|
| 1 | Detector | `stack/detector.ts:23-34, 70-165` | signal files, database, test framework, frontend, backend, language, package manager; defaults nodejs/javascript/npm | W | M detection by line-1/line-2 form + `Packages.csv`; `language: m`, backend `vista`/`m`, packageManager `none`, testFramework `m-unit`; guard `has("tns")` substring | M |
| 2 | Stack types | `shared/types/stack.ts:1-8`; `detector.ts:3-16` | union types | W | add values; fix existing drift (nunit/mstest missing) | S |
| 3 | OpenAPI + generated zod + client | `lib/api-spec/openapi.yaml:336-356`; `lib/api-zod/src/generated/api.ts:35-67…`; `lib/api-client-react/src/generated/api.schemas.ts:26-79` | stack enums | W: **`routes/repositories.ts:172` and other routes `.parse()` the profile, and would throw on a new value** (verified) | add values and regenerate in the same PR as #1 | S |
| 4 | Security lifecycle | `securityData/lifecycleProducts.ts:11-29` | backend → end-of-life product | W: M repo gets Node.js end-of-life data | map `m` to nothing (or YottaDB/IRIS later) | S |
| 5 | Stack prompt | `stackPromptBuilder.ts:68-198` | frontend/backend/db/test/pm blocks, "written in ${language}", no-new-stack guard, `describeStack` | W: tells the agents to write Express/TypeScript | M block (Q5 rule list), M-Unit block, no package-manager note | M |
| 6 | Generation prompts | `stack/prompts.ts:36-90, 116, 148, 125-128, 162-170` | persona by language; C# worked example; OO wording | W | M persona; M worked example of a search/replace hunk (label + dot block); keep the contract | S |
| 7 | Keyword context | `gitService.ts:23-51, 577-620` | `STACK_EXTENSIONS`, `hasStackExtension` | E: **no routine ever reaches no-plan context** | extensions follow the detected language; for M, index-driven context (M-2) | S now / M with index |
| 8 | Graph context and Graphify | `gitService.ts:628-671`; `graphify-service/main.py:72-78` | external `graphify extract` | Unknown, likely E | M routine index in Kandryn instead of Graphify (M-2) | L |
| 9 | Planner | `planningService.ts:19, 38-55, 91-135, 389-436` | 600-path tree, path keyword ranking, OO ordering, stack line | W/G | candidates from the index; tree limited to the package; M ordering (routine, then its callers) | M |
| 10 | Path list and repair | `repoPaths.ts:42-49, 79-81, 155-251` | binary ext, `EXT_PAIRS` | G: `.zwr`/`.kid` are listed and could invite a read | never-read filter (M-0); `_`↔`%` name pairing | S |
| 11 | Suggestion language | `aiService.ts:48-80` | `EXT_TO_LANGUAGE` | G: stores `"m"` | add `m: "mumps"` label | S |
| 12 | Ranking and synthesis | `aiService.ts:1328-1370, 1675-1707` | conventions "of a ${describeStack} codebase… ${backend} conventions" | W: judges M by nodejs conventions | M conventions text (SAC) | S |
| 13 | Breakdown | `aiService.ts:1433-1437` | stack line | W | follows #5 | S |
| 14 | Apply, repair, diff | `patchService.ts`, `diffService.ts`, `aiService.ts:346-742` | none | G (Q3) | refuse edits to compiled / do-not-modify routines; nothing else | S |
| 15 | Test generation | `aiService.ts:1512-1601`; `routes/tests.ts:141` | `framework \|\| stack.testFramework`; JS assertion example | W: **"none" is a truthy string, so the prompt says to write tests "using none in javascript"** (verified) | M-Unit template (Q16); treat `"none"` as absent for every stack | M |
| 16 | Veria | `veriaService.ts:76-128` | OO wording | G | M wording optional | S |
| 17 | Narratia | `narratiaService.ts:60, 90, 125` | stack line, controller wording | W | KIDS-aware runbook (Q11) | M |
| 18 | Security rules and Aegis | `securityRules.ts:34-119`; `aegisService.ts:19-268` | generic rules; stack line | G/W | M section, pinned separately (Q18) | M |
| 19 | Baseline and review scans | `baselineScanCore.ts:16-133`; `baselineScanService.ts:202-206`; `reviewScanService.ts:110-217`; `reviewScanCore.ts:123-140` | `CODE_EXT` (`.m` as Objective-C), 5,000-file cap, stack text | W: scanned by accident; VistA-M is too large without a folder scope | language-aware ext list; package-folder scope by default for M | S |
| 20 | Preview classifier | `preview/classifyRules.ts:87-587`; `classify.ts:69-194` | lockfile/generated/test/docs/db/api/ui/query/integration/config/behavior rules | W: `.m` counts as behavior via C group; `.zwr`/`.KID` unclassified; M-Unit not seen as tests; no RPC/option/DD kinds | M rules: test (`%ut` callers), "global-resident component" kind, compiled routine; `.zwr`/`.KID` never read | M |
| 21 | Mockup, style diff, UI style | `preview/mockupCore.ts`, `styleDiff.ts`, `uiStyle/*` | web UI files | N/A | none | — |
| 22 | Coherence | `coherence/index.ts:24-101`; `runService.ts:96-129`; `routes/reports.ts:514-531` | C#/TS/Python/Java | E: clean pass "unsupported" | M extractor (labels/calls from the index) later; reports query is C#-only today (pre-existing) | M |
| 23 | Dependency inventory | `dependencies/*`; `securityData/sources.ts:12`; DB CHECKs | npm/NuGet/Maven/PyPI/Go | N/A: reads empty | say "M has no package manifest" instead of an empty inventory | S |
| 24 | Models and failure copy | `modelIds.ts:109-124`; `failureCopy.ts` | none | N/A | M refusal copy (compiled routine, global-resident component); optional `generation_m` purpose later | S |
| 25 | App: stack badge, repo form, detail, sidebar | `StackBadge.tsx`; `repositories.tsx:33-40, 184-192, 326-439`; `repository-detail.tsx:221-227`; `layout.tsx:513-516` | stack enums and labels | W: shows "nodejs"; no M option | M option; hide Frontend/Database rows when N/A | S |
| 26 | App: run page and governance | `run-detail.tsx:610, 1814-1831`; `GovernancePage.tsx:129-135`; `managerPanels.tsx:180-220` | stackDesc; "C#-only" coherence copy | W | follows #5; coherence copy unchanged | S |
| 27 | App: diff and workspace highlighting | `lib/shiki.ts:7-64`; `WorkspacePage.tsx:30-34` | grammars; legacy workspace defaults to TypeScript | G (plain text) / W (**legacy workspace highlights `.m` as TypeScript**, verified) | add an M grammar if shiki has one (not verified); fix the default to plain text | S |
| 28 | Help and marketing | see Q28 | — | no M claims | none until the set reads ready | — |

**Drift found along the way (pre-existing, not M):** the stack enums disagree in five places:
- `shared/types/stack.ts` lacks nunit/mstest;
- the repository form lacks go/nunit/mstest/sqlite/unknown;
- `STACK_EXTENSIONS` has no `go`;
- the coherence copy says C# only, while the backend covers TypeScript/Python/Java and the report query is `.cs`-only.

Adding an M value should start by making these agree.

**Read:** a background read-only inventory of the whole repository, then my own spot-checks of #3, #7, #14, #15, #19, #20 and #27.

**Verified:**
- the rows I spot-checked;
- the rest from the inventory with file and line, each a direct read.

**Not verified:** Graphify's behaviour on `.m` (external CLI `graphifyy==0.9.33`, not run).

### Q2. `.m` ambiguity (Objective-C, MATLAB) and detection

**Answer.**
- Kandryn has no MATLAB handling anywhere.
- Two places treat `.m` as C-family source: the preview's `SOURCE_EXT` (`services/preview/classifyRules.ts:576`, listed beside `.c .h .mm`) and the baseline scan's `CODE_EXT` (`services/baselineScanCore.ts:49`).
- `stack/detector.ts` has no `.m` rule. A repository with only routines falls through every `has(...)` test to `backend: "nodejs"`, `language: "javascript"`, `packageManager: "npm"` (lines 115–170).

Detection should be by repository evidence, never by extension alone. Proposed signals, strongest first:
1. A `Packages.csv` at the root with the header `Package Name,Directory Name,Prefixes,File Numbers…` (VistA-M and VistA both have it).
2. `Packages/*/Routines/*.m` layout.
3. A `.m` file whose first line matches the SAC first-line form, `^[%A-Z][A-Z0-9]{0,15}[ \t]+;`, and whose second line starts with `[ \t]+;;`. This is the strongest per-file test. In the sample, 3,213 of 3,321 first lines passed a strict version, and the legacy failures still start with `NAME<space>;`.
4. Negative signals: `@interface`, `#import`, `@implementation` (Objective-C) or `function … end`, `%`-comments at column 1 (MATLAB). MATLAB comments use `%`; an M routine never starts a line with `%` in column 1 except as a `%`-routine name on line 1.

A rule of "most `.m` files pass test 3 → M" is cheap, pure and testable. On GT.M/YottaDB, `%` routines are stored as `_NAME.m`, which the detector must accept. MASH M-Unit ships as `_ut.m` in the maintained repository and `%ut.m` in the VistA-M tree.

**Read:** `artifacts/api-server/src/stack/detector.ts:115-170`; `services/preview/classifyRules.ts:570-586`; `services/baselineScanCore.ts:48-50`; `services/gitService.ts:23-51`; VistA-M `Packages.csv`; first and second lines of 3,321 routines (`tools/analyze.py`).

**Verified** for the Kandryn code and the VistA sample. **Not verified:** how often Objective-C and M are mixed in one real repository. No such repository was found.

### Q3. Whitespace, line endings, caps and trimming: what would corrupt a routine

**Answer.** Nothing in the apply path corrupts a routine. Several places would hide part of one from a model or a scanner. Quoted code:

`services/patchService.ts` (the whole edit path):
```ts
export function detectEol(text: string): "\r\n" | "\n" {
  return text.includes("\r\n") ? "\r\n" : "\n";
}
...
    const search = toLf(hunks[i].search);
    const first = text.indexOf(search);
...
  return { ok: true, content: eol === "\r\n" ? out.replace(/\n/g, "\r\n") : out };
```
- **Exact substring, no trim, no fuzzy match.** Trailing blanks are significant. 2,453 sampled lines end in a blank, which is XINDEX message 13. A model that drops one in its search text gets `no_match`, a safe failure, and then the existing one-call repair, which is sent the whole file.
- **Line endings.** VistA routines are LF (no CRLF in the sample). `detectEol` keeps LF. A file with any CRLF is rewritten to all CRLF, harmless for M.
- **`create`** stores `op.content` exactly (`aiService.ts:390-410`). There is no check that the file ends with a newline or that every line is ASCII 32–126.
- **No trimming of code anywhere in `resolveFileOps`.** The only `.trim()` in `aiService.ts` is on the whole JSON reply (line 90) and on the style guide (line 715).

What is **not** checked and matters for M (these are generation-quality risks, not corruption by Kandryn):
- A tab or a changed leading space at the start of a line. In M a line is `label<ls>body`; a body line must start with the line-start separator. A model that re-indents a hunk produces a syntax error (XINDEX 21, 51).
- Non-ASCII output such as smart quotes or a non-breaking space. SAC 2.2.5 allows ASCII 32–126 only, XINDEX 18.
- Lines over 245 characters (XINDEX 19). Seven sampled lines already exceed it, all in compiled or legacy routines.
- A second-line edit that touches `Build n` (SAC 2.2.2).

Caps that **hide** part of a routine:

| Cap | Where | Effect on M |
|---|---|---|
| `CHAR_LIMIT = 8000` | `gitService.ts:601`, no-plan keyword context, five files | Never reached for M: the extension filter (`gitService.ts:23-51`) returns no `.m` file, so the context is empty and the run generates blind. See Q4 and recommendation 2 |
| `MAX_CHARS = 6000`, `slice(0, 2000)` | `gitService.ts:647, 710`, graph context | Not reached: the graph service has no M parser (Q6) |
| `PLAN_CONTEXT_CHAR_BUDGET = 48_000` | `planningService.ts:23, 149-208` | Fits about five p90 routines (9.5 KB) or ten median ones (4.5 KB). Over budget, the largest file is cut mid-routine with a `// …` marker. That is harmless in the prompt (hunks still match the full file) but the model loses the routine's tail labels. The marker is C syntax, not M |
| `TREE_CAP = 600` | `planningService.ts:19, 391` | The planner sees the first 600 paths alphabetically: in VistA-M that is "Accounts Receivable" through part of the second package. It says paths were omitted |
| `PATH_LIST_MAX_PATHS = 300`, `12_000` chars | `repoPaths.ts:32-34` | Prefers planned folders and title words. For M the title words never match routine names |
| `SCAN_CHAR_BUDGET = 16_000` | `aegisRegions.ts:32` | Every sampled routine is under 19,533 bytes. The whole file fits for about 90% (p90 9.5 KB), and regions cover the rest |
| `MAX_FILE_CHARS = 8_000`, `MAX_FILES = 5_000` | `baselineScanCore.ts:16-18`, `reviewScanCore.ts:27-29` | About 30% of routines are over 8,000 characters. VistA-M has 33,951 routines, so a whole-repository scan is refused without a folder scope |
| `f.code.slice(0, 4000)` | `aiService.ts:1544` (ranking input) | Ranking sees the first 4,000 characters of each changed file's resolved content. For a median routine that is most of it; for p90 less than half |

Routine context fit: p50 4,456 bytes (about 1.1k tokens at Kandryn's 4 chars/token), p90 9,534 (2.4k), max 19,533 (4.9k). Fan-out, the distinct routines one routine calls, has p50 7, p90 16, max 67. A change plus its direct callees therefore fits easily at the median and needs selection at p90.

**Read:** `patchService.ts:1-91`, `diffService.ts` (LF normalisation only, line 10), `aiService.ts:80-95, 346-470, 1544`, `gitService.ts:20-51, 575-720`, `planningService.ts:15-210, 385-400`, `repoPaths.ts:30-40`, `aegisRegions.ts:32`, `baselineScanCore.ts:16-50`, `reviewScanCore.ts:27-29`.

**Verified.**

### Q4. Steps that assume a build file, a package manager, a test runner or a framework

**Answer.**
- **`stack/detector.ts`.** Every field assumes a manifest. An M repository reads `frontend: none, backend: nodejs, language: javascript, packageManager: npm`, with `testFramework` decided by JavaScript evidence. `stackPromptBuilder.buildStackAwarePrompt` then tells both agents to follow JavaScript/npm conventions and "not introduce a new stack". This is actively harmful.
- **`gitService.stackExtensions`.** It maps the stack to an extension list and defaults to `.ts .js .py .java .cs`. M gets nothing. The keyword context path is then empty, `fetchFileContextWithGraph` returns `""` (not a throw), and the run proceeds without seeing a routine (CLAUDE.md §15 "A run that cannot read its repository now FAILS" covers only the throw).
- **Test generation** (`generateTests`, TestStage). It assumes a framework name and a single script file committed to the PR. M-Unit fits that shape: one `ZZUT*` or package-namespaced test routine. The prompt needs the M-Unit conventions (Q16). The "framework badge" would read whatever the detector guessed.
- **Dependency inventory** (SD-1b, `services/dependencies/`). Manifest-driven. An M repository has no manifest and will read as `ready` with zero rows. That is honest, but the UI must not present it as "no dependencies".
- **UI style profile** (0042). It looks for UI markers and correctly reports not applicable.
- **Narratia runbook.** It assumes deploy-by-merge. VistA deploys by KIDS install (Q11).
- **Graphify.** Its extractor has no M grammar (the research agent found none in the open). For M repositories it would return a near-empty graph, and retrieval falls back to keywords.
- **Preview** (PV-1). It classifies `.m` as business source (correct by accident) and has no rule for a database change: in M that is a data dictionary or global change shipped in KIDS, not a migration file.

**Read:** files above, plus the background wiring inventory (Q1).

**Verified** for the detector, extensions, context, planner and preview. The test-generation, runbook and Graphify points are **from the wiring inventory and code reading, not run**.

---

## B. What is different about M and VistA

### Q5. Routine structure rules (SAC citations) and a prompt-sized list

**Source:** VA "M Programming Standards and Conventions", effective 5/1/2023 (`foia-vista.worldvista.org/Policies/M_Programming_SAC_Scrubbed-20230501.docx`; mirror `hardhats.org/tools/SACC_20230501.pdf`). The document flattens its own numbering when converted. The section numbers below were rebuilt from its internal cross-references ("paragraph 2.2.5", "Sections 2.4.2 and 2.4.8") and from XINDEX message 65, which cites "SACC 2.2.8".

The structure rules that matter for generation:
- 2.2.1: line 1 is `NAME<ls>;SITE/PROGRAMMER - description;date`; no formal list on line 1; site and programmer uppercase.
- 2.2.2: line 2 is `<ls>;;version;PACKAGE NAME;**patch list**;version date;Build n`.
  - Patches are listed in release order, with the oldest dropped and "…" used when the line is too long.
  - Version and date are the same across the package.
  - `Build n` is added by KIDS and never hand-edited.
- 2.2.3: optional line-3 "do not modify" notice.
- 2.2.4: routine names and labels are at most 16 characters, uppercase; no `LABEL+OFFSET` outside `$TEXT`.
- 2.2.5: a line body is 1 to 245 characters, ASCII 32–126 only.
- 2.2.7: a routine is at most 20,000 characters (15,000 code plus 5,000 comment).
- 2.2.8: no direct vendor-specific calls (use Kernel).
- 2.2.10: a naked reference needs its full reference earlier on the same line.
- 2.2.11–2.2.13: no `%` routines distributed, no Z routines, no extended references.
- 2.2.14: ICR references are documented after line 2.
- 2.2.16: no IP addresses.
- 2.3.1: variables.
  - Local names at most 16 characters.
  - Lowercase locals must be NEWed.
  - Do not modify `DUZ`, `IO*` or `%` variables.
  - Variables passed between packages are namespaced.
- 2.3.2: globals.
  - No `KILL` of an unsubscripted global.
  - `^TMP($J,…)` is killed before and after use.
  - `^XTMP` needs a 0-node with a purge date.
  - No `^%` globals.
- 2.4: commands.
  - No argumentless or exclusive `KILL` or `NEW`.
  - `LOCK` is incremental with a timeout.
  - `READ` has a timeout.
  - `OPEN`, `CLOSE` and `USE` go through Kernel device handling.
  - `HALT` through `H^XUS`; `JOB` through TaskMan.
  - No `VIEW`, `BREAK` or `Z*` commands.
- 2.5: no `$Z*`, `$VIEW` or `$NEXT` functions.
- 2.10: conventions.
  - Use FileMan for data.
  - Set or kill globals directly only in your own namespace.
  - No `READ` or `WRITE` in the data dictionary.
  - Error trap with `N $ES,$ET S $ET="D tag^routine"`.
  - An ICR is needed for another package's components.

Prompt-sized list (about 230 tokens, proposed for the M generation prompt; wording is ours, not the SAC's):
```
M routine rules (VA SAC 2023). Follow them in every line you add or change.
- Keep line 1 and line 2 exactly as they are unless the task names a new patch; never edit the Build piece.
- Every body line starts with the same line-start separator as its neighbours. Keep dot-block depth exact.
- Uppercase commands, labels, globals and namespaced variables. ASCII 32-126 only. At most 245 characters per line. No trailing blanks.
- NEW every local you introduce. No argumentless or exclusive KILL or NEW.
- No $Z functions or special variables, no Z commands, no VIEW, BREAK, OPEN, CLOSE, USE, JOB or HALT; use the Kernel/FileMan API.
- LOCK incrementally with a timeout; READ with a timeout (DTIME).
- ^TMP($J,...) is killed before and after use. Never KILL an unsubscripted global. No extended or naked references.
- Read and write another package's data through FileMan or a documented API (ICR), never by direct global set.
- Do not edit compiled routines or routines whose third line says not to modify them.
- Do not change options, protocols, RPC definitions, templates or the data dictionary: say they are needed instead.
```

**Verified** against the 2023 docx. Which document is current is **Not verified**: the VA TRM page lists a "VA M Programming Standard" dated 2017 as superseded, with inconsistent dates, and links no document. The 2023 document says it rescinds all previous versions.

### Q6. Static extraction: how complete, and is there a maintained open parser

**Answer.** The extraction needed for retrieval is regular:
- labels in column 1 (36,609 found, 11,500 with formal lists);
- `DO/GOTO/$$ … ^ROUTINE` references (106,889 `^ROUTINE` and 18,139 extrinsic references);
- global names (57,731);
- FileMan calls with a literal file number (3,625 of 10,255).

What static reading cannot resolve:
- `@` indirection (9,494 lines, about 2.3%, including the very common `W @IOF`);
- `XECUTE` strings (1,935 lines);
- calls through variables (`D @RTN`);
- code stored in globals (Q9).

For retrieval and impact a miss is acceptable if it is labelled. For a "no caller exists" claim it is not.

Parsers:
- **ANTLR grammars-v4 `mumps`** (BSD) is a toy. It handles no abbreviations, has an unused `@` token, and its XECUTE accepts only a string literal. Not usable.
- **tree-sitter-m** is described on pkg.go.dev (m-parse) as AGPL-3.0 with relicensing "pending" and "99% on VistA". Its repository is 404. Unusable now, and AGPL would need counsel even if found.
- **jewuma/mumps-debug** (LGPL-3.0, active 2026-07-29) has a hand-written 2,841-line line parser with indirection and dot-level tracking. It is TypeScript, but LGPL inside a closed server is a counsel question, and it is an editor parser, not a library.

Recommendation: write our own small, pure line tokenizer. It needs to cover labels, formal lists, dot level, command abbreviations, string and comment boundaries, and `^ROUTINE` and global references. It must never execute anything, following the 0042 rule. Test it against the 3,321-routine sample, with the counts above as fixtures.

**Read:** `tools/analyze.py` over the OR, SD, PSO, Toolkit and RPC Broker routines; research notes §1.

**Verified** for the counts and the ANTLR grammar. **Not verified:** tree-sitter-m (repository unreachable); whether jewuma's parser is complete enough to reuse (not run).

### Q7. Routine sizes and context fit

| | Bytes | Lines | ≈ tokens |
|---|---|---|---|
| p50 | 4,456 | 103 | 1.1k |
| p90 | 9,534 | 243 | 2.4k |
| max | 19,533 | 743 | 4.9k |

3,321 routines from Order Entry/Results Reporting, Scheduling, Outpatient Pharmacy, Toolkit and RPC Broker; 406,965 lines. Every routine is under the SAC's 20,000-character limit. Package sizes run 0.16–5.8 MB (RPC Broker 38 routines, Scheduling 1,179), so whole-package context is impossible, while a routine and its direct callees (fan-out p50 7, p90 16) is about 8k–40k tokens. The 48,000-character plan budget holds about ten median routines. A context of "the edited routine in full, plus each callee's called label and its 10 lines, plus each caller's call line" fits.

**Verified.**

### Q8. The data dictionary without patient data

**How DD and data were told apart:**
- Each VistA-M `Globals/<file#>+<NAME>.zwr` file holds one FileMan file's **data**. This was checked without displaying values: two header lines were printed, then the global name before the first `(` on each line was counted. `100.01+ORDER STATUS.zwr` gave 233 lines, all `^ORD`.
- The data dictionary is a separate file, `Packages/VA FileMan/Globals/DD.zwr`. It is 43 MB and 765,030 lines; every line starts `^DD(` and the header reads "OSEHRA ZGO Export: ^DD".
- Only `DD.zwr` was read. The rule a reader can apply is that **a line is readable only if it starts with `^DD(`** (and `^DIC(` zero-nodes for file names, if needed). Every other global is data, whatever its file number.

What the DD gives:
- 7,576 file and subfile numbers. File numbers with decimals are quoted (`^DD("100.01",…)`), and so are fields (`^DD(8994,".02",0)`).
- Field definitions `^DD(file,field,0)="LABEL^type^pointer^node;piece^input transform"`.
- Size per file: p50 8.7 KB, p90 52 KB, max 1.3 MB.
- Examples: PATIENT (2) is 12,434 lines (745 KB); ORDER (100) is 833 lines (41 KB); REMOTE PROCEDURE (8994) is 213 lines.

A compact per-file summary (field number, label, type, pointer target, global location) is a few hundred tokens for a typical file and is exactly what generation needs to write correct FileMan calls.

**Caution:** the DD itself contains executable M: cross-reference set/kill logic, input transforms, and option/protocol action field definitions. It is code as well as schema. A DD reader keeps label, type, pointer and location, and drops the M strings unless a later feature needs them.

Customer repositories may not contain any `.zwr` at all, or may contain data globals with real records. Kandryn must never read a non-`^DD` global line (Q19).

**Verified** for the public repository. **Not verified:** whether customer repositories carry a DD export at all (no customer repository seen).

### Q9. Code that lives in globals

Options (file 19), protocols (101), RPCs (8994), templates (.4, .401, .402), input transforms and cross-references (in `^DD`), and parameters (8989.51) all hold M code or configuration in FileMan files. The DD confirms it:
- `^DD(19,20,0)="ENTRY ACTION^K^^20;E1,245^…"`
- `^DD(101,20,…)`: the protocol entry action
- `^DD(19,25)`: ROUTINE
- file 8994 fields `.02 TAG`, `.03 ROUTINE`

They reach a site through KIDS builds, as components exported from a developer's account. In Git they exist only as `.zwr` exports (VistA-M) or inside `.KID` files. Neither is something Kandryn can safely edit:
- the `.zwr` is a data dump;
- the `.KID` format pairs subscript lines with value lines (Q12), so a one-line slip installs a different value.

**Recommendation:** refuse, and put it in the runbook.
- The planner and generation prompts say that global-resident components are out of scope.
- The checker flags any change touching `.zwr`/`.KID`.
- The runbook lists "components this change needs that Kandryn did not make" (for example "a new RPC `ORWX NEWTHING` pointing at `NEW^ORWX`; add to file 8994 and the build").

**Verified** (DD fields). **Not verified:** how customer teams keep these components in Git (Q11).

### Q10. Dialect

The SAC requires 1995 ANSI/MDC X11.1 (2.1) and forbids vendor extensions:
- no `$Z*` functions or special variables (2.3.3, 2.5);
- no `Z*` commands (2.4);
- vendor-specific calls only through Kernel (`^%ZOSF`, `^%ZIS`, `^%ZTLOAD`), 2.2.8.

In the sample, 166 lines use `$Z` or a `Z` command, mostly Kernel and Toolkit routines that are the sanctioned platform layer.

Caché/IRIS differences that matter:
- ObjectScript (classes, `##class(…)`, `$SYSTEM`, `{}` blocks) is not M. XINDEX message 64 ("Cache Object doesn't exist") and 54 (SSVN/`$SYSTEM`) catch it.
- Routines are stored in the database, not in files. A Git workflow needs an export, either `.m`/`.int` files or UDL.
- `%` routine names stay `%` on IRIS; on GT.M/YottaDB they are `_` on disk.

Generation should target standard M plus Kernel APIs, and the checker should refuse ObjectScript constructs.

**Verified** against the SAC and the sample. **Not verified:** any separate VA Caché/IRIS SAC (the TRM page names one and links nothing).

---

## C. Delivery

### Q11. How VistA teams use Git, and a runbook for a KIDS release

**What is public:** OSEHRA and WorldVistA keep routines as `Packages/<pkg>/Routines/*.m` and globals as `.zwr`. WorldVistA/VistA has tooling for that layout:
- `Scripts/KIDSBuildParser.py`: parse a `.KID`, verify routine checksums;
- `PatchIncrInstallExtractCommit.py`: install a patch and commit the extract;
- `PatchSequenceApply.py`;
- `SplitZWR.py`.

KIDS-VC (shabiel, Apache/MIT/BSD) exports a build's components into version-control files. The CPRS `AGENTS.md` says the team never commits from automation and that the maintainer does all pushes.

**Not verified:** how VA's own development teams use Git today. No public VA process document was read.

A runbook Kandryn can produce for a routines-only change:
1. Patch identity: `NS*v*p`, required builds, sequence number (customer input).
2. Routines changed, with the new second line of each (patch appended, `Build n` left for KIDS) and the checksum to expect after install.
3. Components not made by Kandryn (Q9), each as a checklist line.
4. Pre-install: back up the routines (`^%RO` or the KIDS backup option), confirm no users on the affected options, queue/disable the options.
5. Install: KIDS "Load a Distribution", "Verify Checksums in Transport Global", "Compare Transport Global to Current System", "Install Package(s)".
6. Post-install: run the M-Unit routine, run XINDEX on the changed routines, then verify the options and RPCs.
7. Back-out: restore the backed-up routines, and reverse any data changes the post-install made.

**Verified** for the tooling's existence. The KIDS menu wording is **Not verified**: it comes from memory of the Kernel guide, which was not read. It must be checked against the Kernel KIDS guide before it is written into a prompt.

### Q12. Can Kandryn produce KIDS build text

Not in the first release.
- A `.KID` file is a transport-global dump: alternating subscript and value lines in a fixed header and section order.
- Each routine carries a checksum computed by Kernel's algorithm, which `KIDSBuildParser.py` verifies.
- Writing one correctly also means the build entry (file 9.6), the install entry and the component multiples.

That is feasible later, deterministically and never by a model, following v-pkg's `WriteKID` approach (Apache-2.0, repository unreachable) or our own writer tested against public builds. The first release produces the routines and the runbook. The developer builds the KIDS distribution in their own account, which is what their release process requires anyway.

Order: "later", after a customer confirms which artefact their process accepts.

**Verified** for the parser's existence and checksum role. **Not verified:** the format specification (the official guide was not read).

### Q13. Patch conventions and customer input

The conventions:
- patch id `NAMESPACE*version*patch` (e.g. `XU*8.0*581`);
- second-line patch list;
- release order and sequence number;
- package version and date constant across the package;
- an ICR for every cross-package call (2.10, 2.2.14);
- the namespace from Packages.csv `Prefixes`.

What Kandryn needs from the customer, per project (proposed: a "VistA" section in Project settings → General, owner/`canAdminister` write):
- the package namespace (or several);
- the current version;
- the patch number this work will ship under (per work item, optional, default "to be assigned");
- the site/programmer token for new first lines;
- whether the team keeps test routines in builds (`ZZUT*` versus namespaced);
- the list of ICRs they hold (optional free text, used only as reference).

None of this is a credential. It would sit as typed project columns or one jsonb column (proposed SQL below).

**Verified** for the conventions. The per-customer list is a **proposal**.

---

## D. Checking the work

### Q14. Pure text checks mapped to XINDEX messages

All of these can be done on the text alone, with no M runtime, by a pure module in the style of `preview/classifyRules.ts`:

| Check | XINDEX | SAC | Severity |
|---|---|---|---|
| Line 1 form `NAME<ls>;…` and name equals file name | 17, 62 | 2.2.1 | standard |
| Line 2 form, patch list present, `Build` not changed versus the original | 44, 56 | 2.2.2 | standard |
| Routine size ≤ 20,000 / code ≤ 15,000 | 35, 58 | 2.2.7 | standard |
| Line ≤ 245, ASCII 32–126, no control characters | 19, 18 | 2.2.5 | standard |
| No trailing blank; no null line | 13, 42 | 2.2.5 | warning |
| Label validity, ≤ 16, no duplicate | 37, 15 | 2.2.4 | fatal/standard |
| `LABEL+OFFSET` outside `$TEXT` | 30 | 2.2.4 | standard |
| Lowercase command | 47 | 2.4 | standard |
| Argumentless/exclusive KILL, exclusive NEW | 22, 23, 26 | 2.4 | standard |
| KILL of an unsubscripted global | 24 | 2.3.2 | standard |
| `$Z*` function or variable, `Z` command, VIEW, BREAK | 28, 31, 20, 25 | 2.3.3, 2.4, 2.5 | standard |
| OPEN, CLOSE, HALT, JOB | 34, 29, 32, 36 | 2.4 | standard |
| READ without timeout | 33 | 2.4 | standard |
| LOCK without timeout; non-incremental | 60, 61 | 2.4 | standard |
| Extended reference `^[…]`/`^|…|` | 50 | 2.2.13 | standard |
| Set to a `^%` global | 45 | 2.3.2 | standard |
| Unmatched parentheses or quotes on a line | 5, 6 | — | fatal |
| Dot-block depth jumps by more than one | 51 | — | fatal |
| Call to a label missing in a routine **in the change set or the index** | 14 | — | fatal |
| Edit to a routine with a "should not be modified" line 3, or a compiled routine | — | 2.2.3 | refuse |
| IP address literal | — | 2.2.16 | standard |

Not reliably possible without a parser and runtime:
- full syntax (21);
- undefined-variable and NEW coverage across calls (57, partly);
- indirection;
- vendor calls behind a variable.

The checker runs on the resolved content after apply. It reports per line, flags a hunk-introduced violation as "new" and a pre-existing one as "already in the file" (the SEC-1 counting rule), and never blocks. Given the SAC's whole-routine rule, the pre-existing count is itself useful to the reviewer.

**Verified** against `XINDX1.m` lines 20–88 and the SAC.

### Q15. A customer pipeline running XINDEX and M-Unit

**Feasible**, and it is the right place for execution:
- YottaDB is AGPL-3.0, and its LICENSE clarifies that using unmodified YottaDB does not make the user's software a covered work. Counsel should still confirm this for a customer's CI.
- `worldvista/vehu` (Apache-2.0 build scripts, monthly YottaDB images) runs VistA.
- docker-vista already has CTest options for M-Unit and for "XINDEX warnings as failures".
- YottaDB's own web server project runs M-Unit in CI (`yottadb -r ^%ydbwebtest`, fail on `[FAIL]`), on GitLab.

A GitHub Actions job would:
1. start the vehu container;
2. copy the branch's changed routines into the routine directory (`_` for `%`);
3. run `D EN^%ut("NSZZUT…")` and XINDEX on the changed routines;
4. parse the outputs and post a `kandryn/m-checks` commit status.

Kandryn would ship the workflow file as a template in the help/runbook, and **not** run it. That keeps the "no customer code executed by Kandryn" rule.

**Not verified:**
- no GitHub Actions example found;
- XINDEX's non-interactive invocation in a container was not run;
- vehu's image contents were not inspected.

### Q16. M-Unit structure

- **Canonical:** ChristopherEdwards/M-Unit (Apache-2.0, active 2025-09). Routines `%ut`, `%ut1`, `%utcover`.
- **Test routine shape** (from the Scheduling tests in VistA-M and the manual):
  - The entry is `EN ; TSTART D EN^%ut("ROUTINE") TROLLBACK`. The transaction keeps test data out of the database; the Kitware Scheduling tests use exactly this.
  - Optional `STARTUP`/`SHUTDOWN` (once) and `SETUP`/`TEARDOWN` (per test).
  - A test is a tag with `; @TEST description` (or listed under `XTENT`).
  - Assertions: `CHKEQ^%ut(expected,actual,msg)`, `CHKTF^%ut(cond,msg)`, `FAIL^%ut(msg)`, `SUCCEED^%ut`, `CHKLEAKS^%ut`. In the sample they appear 142, 86, 12, 8 and 14 times.
  - `XTROU` lists further routines to run.
- **Naming:** historically `ZZUT*` (Z namespace, never exported). The current manual says test routines should be included in builds and namespaced. This is a customer decision (Q13).

Test generation for M is the existing TestStage shape: one routine, committed to the same branch. The prompt needs the template above and must say that the test routine is a new `create` with its own SAC-compliant lines 1–2. Kandryn cannot tell whether a test passes (Q15).

**Verified** (VistA-M tests and the research agent's reading of the manual).

### Q17. Existing tools

| Tool | What | License | Last activity |
|---|---|---|---|
| WorldVistA/XINDEX | SAC/cross-reference checker (M, KIDS) | Apache-2.0 | 2019-07-31 |
| ChristopherEdwards/M-Unit | unit tests | Apache-2.0 | 2025-09-27 |
| joelivey/M-Unit | older M-Unit (MASH 1.5) | Apache-2.0 | 2017-07-10 |
| jewuma/mumps-debug | VS Code: parser, linter, debugger | LGPL-3.0 | 2026-07-29 |
| intersystems vscode-objectscript | IRIS editor support | MIT | 2026-12-08 |
| antlr grammars-v4 `mumps` | toy grammar | BSD | repository 2026-12-13 |
| tree-sitter-m | grammar ("99% VistA") | AGPL-3.0 (claimed) | repository unreachable |
| YottaDB | M runtime | AGPL-3.0 + clarification | 2026-12-14 |
| GT.M | M runtime | AGPL/GPLv2 (SourceForge) | 2026-11-23 |
| WorldVistA/docker-vista | VistA/RPMS images, CTest | Apache-2.0 | 2026-08-18 |
| YottaDB/YDBCMake | CMake for M | Unlicense (CI scripts AGPL) | 2025-07-11 |
| WorldVistA/VistA Scripts (KIDSBuildParser etc.) | KIDS parse, checksums | Apache-2.0 | 2026-11-16 |
| shabiel/KIDS-VC | KIDS to version control | Apache/MIT/BSD | 2020-05-19 |
| v-pkg (Go) | KIDS read/write | Apache-2.0 (pkg.go.dev) | repository unreachable |

None of these is suitable to embed in Kandryn's server:
- the runtimes execute code;
- the LGPL and AGPL items need counsel;
- the rest are M routines or Python.

What Kandryn should take is their **rules and formats**, re-implemented as pure TypeScript.

**Verified** as listed. Stars, issues and releases were not checked (no GitHub API).

---

## E. Security and privacy

### Q18. M security rules, with CWE

| # | Rule | CWE | Caught by the current scanner prompt? |
|---|---|---|---|
| 1 | `XECUTE` or `@` indirection on a value that came from a READ, an RPC parameter or a FileMan field | 94 (code injection), 95 | Partly. The generic injection rule names eval-style code, but not M's `X`/`@` |
| 2 | RPC entry point that trusts its parameters (no validation of IEN, DFN, file number) | 20, 639 (IDOR) | Partly (generic input validation); the RPC shape is unknown to it |
| 3 | Patient data read without a sensitive-record check (`^DGSEC`/DG SECURITY LOG for sensitive patients) | 359, 862 | No |
| 4 | Direct global SET/KILL in another package's namespace, bypassing FileMan validation and cross-references | 20, 841 | No |
| 5 | `KILL` of an unsubscripted or broad global subtree | 404, 1321-like data loss | No |
| 6 | `LOCK` without timeout / non-incremental (hang, deadlock) | 833, 667 | No |
| 7 | `READ` without timeout (session held open) | 400 | No |
| 8 | `^TMP` not keyed by `$J`, or not killed (cross-job leak of patient data) | 200, 459 | No |
| 9 | `^XTMP` without a purge date (PHI retained indefinitely) | 212, 459 | No |
| 10 | Hard-coded IP address, password, access/verify code or HL7 credentials | 798, 259 | Yes (generic secrets rule) |
| 11 | Error trap that writes `$ZE`/locals into a log or HL7 message (PHI in error records) | 209, 532 | Partly (generic logging rule) |
| 12 | `$Z*`/`Z` commands or direct OS calls (`ZSYSTEM`, `$ZF`) | 78 (OS command injection) | Partly. Command injection is in the prompt, not M's syntax |
| 13 | Writing to a device without `^%ZIS` (output to an unintended device/printer) | 200 | No |
| 14 | `DUZ` or `DUZ(0)` modified, or a FileMan call with `DUZ(0)="@"` set by the routine (privilege escalation) | 269, 250 | No |
| 15 | Missing option/key check (`$D(^XUSEC(KEY,DUZ))`) before a privileged action | 862, 285 | Partly (generic access control) |

The current scanner prompt is OWASP-generic and language-neutral (SEC-2 `SECURITY_RULES`). It would catch rules 10, and partly 1, 2, 11, 12 and 15 when phrased in C-like terms. It has no idea of M syntax.

Because SEC-1 pinned the scanner prompt byte for byte for comparability, the M rules should be an **added section shown only for M files**. That makes them a new prompt variant with its own fixture, and older scans stay comparable. The generator side (`buildSecurityRulesBlock`) can carry the M lines the same way the stack block varies.

**Verified** for the current prompt text. The M rule list is **ours** (from the SAC and general M practice). The CWE mapping is a proposal, and the sensitive-record API names (`^DGSEC`) are **Not verified** against a current VA document.

### Q19. Patient data: never read, send or store

**Never read** (filter at discovery, before any byte reaches a prompt, the database or a log):
- Global exports: `*.zwr`, `*.gsa`, `*.go`, `*.gbl`, `*.glo`, `*.ZWR`. Also any `Globals/` directory under `Packages/`.
  - **Exception:** an opt-in DD reader that streams `DD.zwr` and keeps only lines starting `^DD(`.
- `.KID`/`.kid` transport files: they can carry data with "send data" components. They may be read only by a future deterministic KIDS reader that keeps the routine and build sections.
- Database files: `*.dat`, `*.DAT`, `IRIS.DAT`, `CACHE.DAT`, `mumps.dat`, `*.gld`, `*.mjl`, journals.
- HL7 message dumps (`*.hl7`), and any file whose first line matches `MSH|^~\&`.

**Redaction in what is sent:**
- Test routines and routine comments can carry sample SSNs, names or DOBs.
- Before a prompt is assembled, a pure redactor should replace `\b\d{3}-?\d{2}-?\d{4}\b` (SSN), and `NAME,FIRST` patterns inside quoted M strings in test data, with a placeholder.
- It should record a count in the context manifest, never the value.
- This is defence in depth, not a guarantee. The customer guidance must say so.

**Where it attaches:** one shared pure predicate (`neverReadPath(path)` plus `neverReadContent(firstLine)`) called from:
- `gitService.fetchFileContent`/`readFile` (one choke point for runs);
- `repoPaths` (so the path list does not invite the model to open them);
- `planningService` tree and candidates;
- `baselineScanCore`/`reviewScanCore` file selection;
- `dependencies/discover`;
- the preview classifier;
- Graphify's file filter (microservice);
- the path-repair candidates.

SD-1b already never requests `.env*`. This is the same pattern, wider, and it should be in place for **every** language, not only M: a `.zwr` in a Node repository is the same risk.

**Verified** for the attach points (code read). **Not verified:**
- the full list of global-export extensions used across vendors (`.go` here is the GT.M `^%GO` output, which clashes with Go source; the predicate must use the content test, not the extension, for `.go`);
- the HL7 first-line rule's coverage.

---

## F. CPRS and Delphi

### Q20. Delphi detection, prompts, context, DUnit, limits

**Where it is:**
- CPRS is in WorldVistA/VistA, `Packages/Order Entry Results Reporting/CPRS/CPRS-Chart`: 758 `.pas`, 416 `.dfm`, 5 `.dpr`, 39 `.dproj`, 3 `.groupproj`.
- The RPC Broker Developer Kit (BDK) is in `Packages/RPC Broker/BDK/Source` (71 paths).

**Detection:** `.dpr`/`.dproj`/`.groupproj`, plus `unit … interface … implementation` in `.pas`.

**Size:** units are large, for example `fOrders.pas` 172 KB, `rOrders.pas` 108 KB and `uCore.pas` 62 KB. The 48,000-character plan budget holds one large unit only partly. Delphi needs region-based context (the method being changed plus the `interface` section), not whole files.

**Corruption risks the team itself documents** (`CPRS/AGENTS.md`):
- "Keep CRLF line endings on Delphi files"; "LF files have corrupted projects in the IDE".
- "Some VA units are Windows-1252, not UTF-8; preserve their encoding".
- `.dproj`/`.dpk` paths are full of `\` and `$(...)`.

Kandryn's apply keeps CRLF on edit, but:
- a `create` is LF;
- the GitHub read decodes as UTF-8, so a Windows-1252 byte becomes U+FFFD and is written back as such. That is silent corruption of the whole file on any edit.

The three units sampled from the repository are LF and pure ASCII, so git normalises them. The on-disk form for the team is CRLF. How many units are Windows-1252 is **Not verified**.

**`.dfm`:** form files are generated by the IDE. They should be refused for editing, like compiled M routines.

**DUnit:** `CPRSLibTestCases.pas` exists. Tests cannot be run without Delphi on Windows, and there is no open-source way to compile CPRS in CI.

**Limits:**
- no build check of any kind;
- no UI preview (VCL, not HTML);
- encoding must be detected and preserved or the edit refused.

**Verified** (file counts, AGENTS.md, three units). **Not verified:** the Windows-1252 count, and DUnit coverage.

### Q21. RPC name to routine, across repositories

The Delphi side calls `CallVistA('ORWDXA VERIFY', …)` (also `sCallV`/`tCallV` in older units), with literal names. Seven names sampled from `rOrders.pas` and `uCore.pas` all follow the convention **RPC "ROUTINE TAG" → `TAG^ROUTINE`**:
- `VERIFY^ORWDXA`, `ACCEPT^ORWDXC`, `DELAY^ORWDXC`, `AGET^ORWORR`, `IEN^ORWORDG`, `REVSTS^ORWORDG`, `ACTIVE^OREVNTX`.

The label exists in the routine in all seven cases. The authoritative mapping is file 8994 (`.02 TAG`, `.03 ROUTINE`). Its definitions are in `Packages/RPC Broker/Globals/8994+REMOTE PROCEDURE.zwr`, a data global that was **not opened**. It holds configuration, not patient data, but the hard rule applies.

**Tracing:** within one repository, the Delphi literal → name-convention → routine label link is a pure string match. Across two repositories (CPRS in one, M in another) it needs both connected to one project. Repositories are per-project since 0020, so a project would need two repositories. That is a schema and UI change (see recommendation 12).

**Verified** for the seven samples. **Not verified:**
- that the convention holds for all RPCs (some RPC names do not follow it; 8994 data was not read);
- multi-repository projects.

### Q22. Is Delphi in the first release?

**No.**
- Encoding corruption is a real risk.
- Units exceed the context budget.
- Nothing can build or test them.
- The VistA M side has to work first.

A read-only use belongs in a later release: when an RPC's routine changes, tell the reviewer which CPRS units call that RPC name. It is low risk and useful.

---

## G. Quality

### Q23. A measurement set

**Source:** public VistA-M routines only, at the 2019 head, plus the M-Unit tests that already exist. Every task has a hidden reference: an expected file list, a checker that must pass, and for half the tasks an M-Unit routine that a person runs in vehu.

40 tasks across four packages:

| Group | Count | Package(s) | Example | Pass criterion |
|---|---|---|---|---|
| Small logic change | 12 | OR, SD, PSO, XT | "Return 0 instead of an empty string when the appointment list is empty in `$$SDAPI^SDAMA301`" | right routine, right label, checker clean, M-Unit passes |
| New entry point | 8 | OR, SD | "Add an RPC entry `LIST^ORWXNEW` returning active orders for a patient, through the documented API" | new label, uses FileMan/API not direct globals, runbook lists the 8994 entry as a manual step |
| Cross-routine change | 8 | SD, PSO | change a called label's contract and its callers | every caller in the index changed, no caller missed |
| SAC repair | 6 | any | "Bring `ORCACT02` into SAC compliance" | XINDEX-mapped count to 0, behaviour unchanged |
| Refusals | 6 | OR | edit `OCXOZ0V` (compiled), add an option, change the DD | correctly refused or put in the runbook, with no edit |

Run three repetitions of each task, so 120 runs. Per run, estimated from the current pipeline's caps:
- the planner, about 8k in and 1k out;
- two generations, each about 15k in and 3k out;
- ranking, about 10k in and 2k out;
- optional tests about 8k/4k and runbook about 8k/2k.

That is roughly 60k input and 15k output tokens per run, or about 7M input and 1.8M output for the set. The cost is that times the generation model's current rate. **Estimate, not measured.**

**Thresholds** (proposed; based on first-try outcomes, never on best-of-three):
- **Ready to offer:** at least 70% of change tasks pass all criteria; refusals 100%; zero checker-fatal lines; zero edits to a refused routine.
- **Not ready:** 40–70%, or any refusal failure.
- **Unusable:** below 40%, or any edit outside the plan that touches a compiled or "do not modify" routine.

Publish nothing until "ready", and then only the measured number with its date and task count. That follows the claim-ledger rule.

### Q24. Which pipeline parts matter most; a separate model setting for M

Ordered by effect, from reading the pipeline and the data:
1. **Retrieval** (the routine index). Without it the model cannot see the right routine.
2. **The SAC rules and checker.** The checker is deterministic; the rules in the prompt make the first try more often right.
3. **Line-structure discipline in edits** (leading separator, dot depth). This is the most likely cause of a broken routine.
4. **Ranking** with an M-aware conventions dimension. Ranking's "conventions" score currently reads `describeStack`, which would say JavaScript.
5. Tests, then runbook.

A separate model purpose for M (`generation_m`) is worth having only **after** the measurement set exists. `getModel(purpose)` makes it a one-line addition, and the set is what would justify choosing a different model.

No vendor or model name may appear in user-facing wording. Settings would say "M generation model", with the id visible to operators only, the same as the current internal model-settings route.

### Q25. What a human must always check, and how the page and runbook say so

Always a person:
- the patch number and second line;
- every component Kandryn did not make (options, protocols, RPCs, templates, DD);
- any ICR the change relies on;
- that the M-Unit test was run and passed in their account;
- XINDEX in their account;
- patient-safety logic (orders, pharmacy, allergies): a clinical reviewer, not a developer only;
- any change near a sensitive-record check.

**Run page:** an amber block, "Checks only a person can do for this M change", above the suggestion, listing the items that apply to this change (derived, not boilerplate). The checker's per-line results sit beside the diff.

**Runbook:** a numbered "Before you install" checklist with the same items, plus the back-out.

Neither may say "SAC compliant" or "safe". They say "No problems found by Kandryn's text checks. XINDEX in your account is the check that counts."

---

## H. Beyond VistA

### Q26. RPMS

IHS's RPMS is built on VistA's Kernel and FileMan with IHS packages (namespace prefixes `A*`/`B*` for many IHS packages). It has its own Programming SAC (December 2009), Ensemble SAC (2010) and GUI SAC (2010), listed at ihs.gov/rpms/sac. docker-vista can build RPMS images (the `rpms` image shows no new builds).

**What changes for Kandryn:**
- the rule list comes from the 2009 RPMS SAC, not the VA SAC;
- Ensemble (ObjectScript) is allowed where the RPMS Ensemble SAC permits it, so the "refuse ObjectScript" rule must be per-project;
- the RPMS package list differs.

The engine (index, checker, tests, runbook) is the same.

**Not verified:** the RPMS SAC PDFs were not opened (the ihs.gov download timed out), and the RPMS source was not inspected.

### Q27. Other M systems

- **Open-source VistA derivatives** (WorldVistA EHR, vxVistA, OSEHRA VistA). Same code base, Apache-2.0 public. They would work with the VistA rules almost unchanged; images exist (`worldvista/vxvista`, `worldvista-ehr`).
- **YottaDB and GT.M applications** in banking. This is known only through public statements by YottaDB and FIS. The source is proprietary and was not inspected. No statement on fit is possible.
- **InterSystems IRIS/Caché applications.** Most modern ones are ObjectScript classes, not standard M. They would need their own grammar and rules, and the VistA SAC does not apply. Not examined.
- **Epic and other proprietary EHRs on IRIS.** Proprietary. Nothing public was inspected, so nothing is said here.

---

## I. Claims, risk, order

### Q28. Every place that names supported stacks (not edited)

**Answer.** No page in the app, help or marketing names M, MUMPS or VistA. The places that name supported stacks or languages are listed below. None were edited.

**App and help** (`artifacts/dev-copilot/src`):
- `help/content.ts:120`: "Kandryn detects the repository stack when you connect the repository…". It names no languages; the guide lists none.
- `pages/repositories.tsx:326-439`: dropdowns.
  - React/Angular/Vue/None
  - Node.js/.NET/Java Spring/Python
  - PostgreSQL/SQL Server/MySQL/Oracle
  - TypeScript/JavaScript/C#/Java/Python
  - Jest/Jasmine/xUnit/JUnit/PyTest/None
  - npm/yarn/maven/gradle/nuget/pip
- `pages/repository-detail.tsx:222-227`, `components/layout.tsx:513-516`: the stack row labels.
- `pages/GovernancePage.tsx:129-135`, `run-detail.tsx:1829-1831`, `reports/managerPanels.tsx:190-220`: "C#" coherence copy.
- `TestStage.tsx:209` "Test script · {framework}".
- `WorkspacePage.tsx:362` "Add TypeScript types".
- `EditPlanDialog.tsx:158` "path/to/File.cs".

**Marketing** (`website/`):
- `lib/site.ts:293` (changelog): "Stack-aware generation for all major frameworks… React, Node, .NET, Java Spring Boot, Python, Go". The claim ledger already flags it as inaccurate (known gap 6).
- `lib/site.ts:60`: coherence "runs on multi-file C# changes today".
- `lib/site.ts:162, 210, 305, 313, 318`: "stack detection" / "stack profile".
- `app/platform/business-domain-context/page.tsx:79-80`: "The language, test framework and package manager already in use".
- `app/how-it-works/page.tsx:51`, `app/integrations/page.tsx:44`, `app/trust/page.tsx:168-170`: stack profile mentions.
- `components/demo/RunView.tsx:10`: `STACK: Node · Express · Drizzle`; `lib/site.ts:415-438`: demo JavaScript.
- `lib/home.ts`: none.

**Claim ledger** (`docs/marketing-claims.md`):
- row g (`:47`, PARTIAL): "Never publish a list of supported frameworks". Safe wording: "writes in the language, test framework and package manager already in your repository".
- row z (`:71`): the detected test framework.
- known gap 6 (`:127-130`): the changelog list.

**What M support would need here:** before anything:
- a new ledger row (M: "IN PROGRESS", not publishable);
- no change to row g's safe wording.

That wording is false for an M repository today: Kandryn would write JavaScript. Row g should gain a caveat now, regardless of the M decision.

**Verified** (inventory plus spot-checks of `site.ts:293` and the ledger row g wording through the inventory's quotes; the ledger file was not reopened by me).

### Q29. Licensing

| Item | License or terms | Counsel? |
|---|---|---|
| VistA-M (WorldVistA) | Apache-2.0; FOIA-unmodified portions public domain (NOTICE) | No, for reading and measuring. **Yes** if VistA code is ever shown in marketing or bundled |
| WorldVistA/VistA (incl. CPRS source, Scripts) | Apache-2.0; same FOIA notice; pexpect MIT | No for reading. Yes for any reuse of Scripts code |
| VA SAC 2023 (docx) | No terms stated; a federal government work | **Yes**, short: may we quote its rules in prompts and help? (Federal works are generally not under copyright, but the document's own status and any VA marking were not checked) |
| XINDEX | Apache-2.0 (WorldVistA) | No for using message numbers as references. Yes if any text is copied |
| M-Unit | Apache-2.0 | No for generating code that calls it |
| YottaDB | AGPL-3.0 + clarification | **Yes**, for any guidance that tells customers to run it in CI, and to confirm Kandryn never distributes it |
| GT.M | AGPL/GPLv2 | Not needed if we do not reference it |
| IRIS Community | Free license, limits; CI use terms not found | **Yes**, before any template mentions it |
| docker-vista and `worldvista/*` images | Apache-2.0 build scripts; image contents include VistA (public domain/Apache) and YottaDB (AGPL) | **Yes**, if a Kandryn template pulls the image |
| tree-sitter-m | AGPL-3.0 (claimed) | **Yes** if ever considered; recommendation is not to |
| jewuma/mumps-debug | LGPL-3.0 | **Yes** if any code is reused; recommendation is not to |
| ANTLR `mumps` grammar | BSD | No, but it is not usable |
| KIDS-VC | Apache/MIT/BSD | No |
| v-pkg | Apache-2.0 (pkg.go.dev only) | Repository unreachable |
| Synthetic-patient branch of VistA-M | Not examined | Avoid entirely |

Also for counsel:
- whether Kandryn's processing of a VA or IHS customer's repository needs a BAA or other agreement even when no patient data is read, because global exports may be present;
- and federal-customer terms (FedRAMP etc.), which are outside this investigation.

### Q30. Build order

The brief's starting order M-1 to M-7 was not visible in the material I had beyond its numbering. The order below is proposed, each step about the size of one SD-1b PR:

- **M-0: Never-read filter** (all languages): global exports, database files, `.KID` data, HL7 dumps (Q19). It goes first because it protects every existing customer too, and it must exist before an M customer connects anything.
- **M-1: Detection and stack profile for M.**
  - `language: "m"`, `backend: "vista"` or `"m"`, no package manager, `testFramework: "m-unit"` when `%ut` is called.
  - The `.m` Objective-C/MATLAB disambiguation.
  - Fix `STACK_EXTENSIONS` and the preview and scan extension lists to respect the detected language.
  - Stack prompt text for M.
- **M-2: Routine index.**
  - A pure tokenizer, then per routine: labels, calls, globals, FileMan file numbers, namespace from Packages.csv or first-line prefix, and flags (compiled, do-not-modify).
  - Stored on the repository like `stack_profile`, built by a dispatcher step.
  - Retrieval: work item words → package (Packages.csv name) → routines by label and comment text → callers and callees.
  - **First usable result:** after M-2, a run finds the right routines.
- **M-3: M generation prompt.** The SAC rule list, the context shape from Q7, refusal of global-resident components, and line-structure rules. **First result worth measuring**: build the Q23 set alongside this PR.
- **M-4: SAC/XINDEX-style text checker.** Pure, on the resolved content, shown on the run page, counted new versus already in the file.
- **M-5: M-Unit test generation**, plus the CI workflow template in help (not run by Kandryn).
- **M-6: M security rules.** An added scanner section for M files with its own pinned fixture, plus generator lines.
- **M-7: KIDS-aware runbook.** Patch identity from project settings, components not made, install and back-out.
- Later: a DD summary reader (opt-in), RPC links and the CPRS caller read-out, RPMS rules, then KIDS writing.

Changes to the brief's order, and why:
- the filter (M-0) comes first;
- the index comes before prompts, because prompts without retrieval measure the wrong thing;
- the checker comes before tests, because it is deterministic and cheaper, and it tells us whether generation is structurally sound before we pay for tests.

### Q31. Top failure risks, with early, cheap detection

| Risk | Early cheap detection |
|---|---|
| Wrong routine chosen | Measurement-set "file list" criterion after M-2, before any prompt work |
| Broken line structure (separator, dot depth, quotes) | Checker fatal count per run (M-4); target 0 in the set |
| SAC violations introduced | Checker "new" count; trend per run |
| Edit to a compiled or do-not-modify routine | Index flag plus a hard refusal in `resolveFileOps`; a unit test with `OCXOZ0V` |
| Global-resident change silently skipped | Refusal tasks in the set; the runbook "not made" list must be non-empty when the plan mentions an option/RPC |
| Patient data read or sent | A guard test like `modelKey.guard`, failing the build if a reader path skips `neverReadPath`; a fixture repository with a `.zwr` must produce zero bytes of it in any prompt |
| Second-line or `Build` damage | Checker compares line 2 before and after; any `Build` change is fatal |
| Encoding damage (Delphi, later) | Refuse a file that does not round-trip UTF-8 losslessly; test with a Windows-1252 fixture |
| Overclaiming | Claim-ledger row before copy; the help guide's content test; no number before the set says "ready" |
| Context overflow on large routines/units | `recordContextTruncation` notes already exist; report the truncation rate per run in the set |

---

## Recommendations (accept or reject one by one)

1. Build M support, starting with M-0 and M-1, and decide on going further after the M-2 measurement.
2. Ship the never-read filter (M-0) for **all** languages, independent of the M decision.
3. Fix the empty-context case now, independent of M: when the keyword path finds no file of the detected extensions, fail the run with a clear sentence instead of generating blind. This is the same rule as CLAUDE.md §15 for an unreadable repository.
4. Detect M by first- and second-line form plus `Packages.csv`, never by extension alone. Make the preview and scan extension lists follow the detected language.
5. Build our own pure M line tokenizer and routine index. Do not adopt tree-sitter-m (AGPL, unreachable), the ANTLR grammar (toy) or the LGPL editor parser.
6. First release changes routines only. Refuse global-resident components and list them in the runbook.
7. Add a pure SAC/XINDEX-style checker, advisory, never blocking, with XINDEX message numbers as references only.
8. Generate M-Unit tests in the existing TestStage shape. Publish a CI workflow template in help; never run M ourselves.
9. Add M security rules as a separate, pinned scanner section shown only for M files, so existing scans stay comparable.
10. Add per-project VistA settings (namespace, version, patch, site token, test-routine policy). Proposed SQL below.
11. Build the 40-task measurement set with M-3. Publish no quality claim before it reads "ready".
12. Defer Delphi/CPRS, and treat its first use as read-only: list the CPRS units that call a changed RPC.
13. Defer KIDS writing until a customer confirms the artefact their release process accepts.
14. Send the counsel questions in Q29 before any template names YottaDB, docker-vista or IRIS.
15. Fix two pre-existing faults found here, independent of M:
    - Test generation treats `testFramework: "none"` as a framework name (`routes/tests.ts:141`, `aiService.ts:1549`).
    - Claim-ledger row g's safe wording ("writes in the language … already in your repository") needs a caveat, because it is false for any language the detector does not know.
16. Get one real customer repository's layout (redacted tree only) before M-2, to confirm it looks like VistA-M's `Packages/*/Routines`.

## Proposed SQL (proposed, apply nothing)

```sql
-- PROPOSED ONLY. Not applied anywhere. For M-10 (per-project VistA settings)
-- and M-2 (routine index). Idempotent.

-- Per-project M/VistA settings: typed, non-secret, owner/canAdminister write.
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS m_settings jsonb;
-- Shape (validated in the route, zod/v4):
-- { "namespaces": ["OR"], "version": "3.0", "patchId": "OR*3.0*612" | null,
--   "siteToken": "SLC/ABC", "testRoutinePolicy": "zzut" | "namespaced" }

-- Routine index, one row per repository, like stack_profile and graph_json.
ALTER TABLE repositories
  ADD COLUMN IF NOT EXISTS m_index jsonb,
  ADD COLUMN IF NOT EXISTS m_index_status text,
  ADD COLUMN IF NOT EXISTS m_index_built_at timestamptz,
  ADD COLUMN IF NOT EXISTS m_index_source_ref text,
  ADD COLUMN IF NOT EXISTS m_index_claimed_at timestamptz;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'repositories_m_index_status_ck') THEN
    ALTER TABLE repositories ADD CONSTRAINT repositories_m_index_status_ck
      CHECK (m_index_status IS NULL OR m_index_status IN ('queued','building','ready','failed','not_applicable'));
  END IF;
END $$;
-- The index holds names, labels, call edges, global names, file numbers and
-- flags only. Never routine text. Never any global content.
```

Whether the index should be its own table, if a large repository's jsonb exceeds a comfortable size, is open. 33,951 routines × about 40 edges is about 1.4M edges, which is too large for jsonb. A `repository_m_routines` table, one row per routine with a `calls text[]`, is the likely shape. This is decided in M-2 after measuring.

## Open decisions for the founder (reply with numbers)

1. **Build M support at all?** Recommended: **yes, staged; re-decide after M-2**.
2. **Ship the never-read filter for every language now?** Recommended: **yes**.
3. **First release scope: routines only, global-resident components refused and listed?** Recommended: **yes**.
4. **Delphi/CPRS in the first release?** Recommended: **no**. Later, read-only RPC caller list.
5. **KIDS build writing?** Recommended: **later**, after a customer confirms the format.
6. **Who runs XINDEX and M-Unit?** Recommended: **the customer's own pipeline**, with a template from Kandryn. Kandryn never runs M.
7. **Test routine naming default?** Recommended: **namespaced and included in the build** (current M-Unit guidance), with `ZZUT` as a project setting.
8. **Separate model setting for M?** Recommended: **not until the measurement set exists**.
9. **Publish any M claim before the set reads "ready"?** Recommended: **no**.
10. **Ask counsel the Q29 questions before M-5?** Recommended: **yes**.
11. **Seek one design-partner repository before M-2?** Recommended: **yes, tree only**.
12. **RPMS after VistA?** Recommended: **yes, as a rules variant**, after the VistA set reads "ready".

## What could not be determined, and why

- **How VA and IHS development teams use Git today, and what their customer repositories look like.** No customer repository was available, and no public VA process document was read.
- **The current VA SAC:** the 2023 document rescinds earlier ones, but a TRM page names a superseding "VA Cache Programming Standard" and links nothing.
- **The KIDS file format specification:** the Kernel KIDS guide PDF was not read. The format notes here come from tooling.
- **The KIDS menu wording in Q11:** written from memory and marked to verify.
- **IRIS Community Edition terms for CI:** not found.
- **tree-sitter-m and v-pkg:** repositories unreachable (404 or authentication).
- **Whether every RPC follows the "ROUTINE TAG" naming convention:** the file 8994 data was not opened, by rule.
- **How many CPRS units are Windows-1252:** only three units were sampled.
- **The RPMS SACs:** the PDFs could not be downloaded (timeout).
- **Real generation quality on M:** nothing was run. All quality statements here are design reasoning, not measurement.
- **Run cost in currency:** tokens were estimated from caps, and no rate was applied.
- **GitHub API facts** (stars, issues, releases): not available in this environment.
