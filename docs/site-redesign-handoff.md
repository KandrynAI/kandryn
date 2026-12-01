# Marketing site redesign: final handoff

Complete as of 2026-11-30. Branch `claude/repo-setup-6osjsy`, merged to `main`
at `82baf1b`. Both refs point at the same commit.

This is the document to read first. `docs/site-redesign-progress.md` is the
phase-by-phase log and `docs/marketing-claims.md` is the claim ledger that
governs every sentence on the site.

---

## 1. What shipped

Eleven commits, Phase 0 through Phase 6 plus two copy passes and one
documentation correction:

```
82baf1b docs: correct three CLAUDE.md lines the redesign made false
b4a473c Say "fictional" once per page, in one word
5c7afd7 Clear the em dashes from site.ts and the Trust page
4b3bacf Phase 6: release readiness
1609f7e Phase 5: Trust, Privacy, Terms and one contact route
85f365a Phase 4: resources, University, pilot guide, quickstart, changelog, FAQ, company
dabab01 Phase 3: the platform pages and the four use cases
e89f393 Phase 2: the industries overview and six industry pages
378bdde Phase 1: repoint the palette from teal to the wordmark's blue
6ebdfb2 Phase 1: design tokens, header menus, footer, homepage, example fixtures
db2ae1a docs: Phase 0 claim ledger re-keyed to rows a to r, plus the progress log
```

**34 routes**, all in `app/sitemap.ts`: 18 written literally, 16 generated
from `INDUSTRIES` (6), `USE_CASES` (4), `LESSONS` (3) and `GUIDES` (3). It was
28 until `5916d50`: three guides were added, and three pages that already
existed were found missing from the sitemap. See section 5b.

```
/                                     /platform/business-domain-context
/how-it-works                         /platform/review-governance
/integrations                         /industries  + 6 detail pages
/use-cases + 4 detail pages           /university + 3 lessons
/resources + quickstart, pilot-guide, changelog
/faq   /company   /contact   /trust   /privacy   /terms
```

The six industry detail pages are `government/health-human-services`,
`government/public-safety`, `retail`, `banking-financial-services`,
`property-casualty-insurance`, `health-insurance`.

**Twelve permanent redirects** live in `website/vercel.json`, not in
`next.config`: `redirects()` is unsupported under `output: 'export'`. They
cover `/security` → `/trust`, `/pilot` → `/contact/?intent=pilot`,
`/pilot-guide` → `/resources/pilot-guide/`, and the pre-rename use-case and
lesson slugs, each in bare and trailing-slash form.

---

## 2. Where the authority lives

Four files decide what the site may say and how it may look. Nothing should
contradict them, and a page that needs to is a change to the file, not an
exception on the page.

### Tokens: `website/app/globals.css` `:root`, and nowhere else

The palette is generated at the hue of the wordmark in
`public/logos/logo-slate.svg`, `#1D4E76`. `--color-action` is that blue
itself. The pale layer is `--color-wash`, not `--color-mint`: the Phase 1
palette was teal, the owner replaced it with the logo's blue, and a token
named for a hue it no longer holds is how a palette starts lying about
itself.

Cautions are amber (`--color-amber`, `--color-amber-bg`). **There is no red
anywhere on the site**, and status always carries its word as well as its
colour.

Two contrast failures were found and fixed on the way, both pre-existing:
`--color-neutral-600` was `#6e7a76` at 4.46:1 on white and is now `#646d78`;
the Trust page's security block was at 3.94:1.

### Numbers: `website/lib/examples/`

Every figure on the site comes from a fixture. Six named assertions guard
them in `website/scripts/examples.test.ts`:

```bash
cd website && node --experimental-strip-types scripts/examples.test.ts
# pass 6, fail 0
```

There is no test runner in `website/` and adding one for six assertions was
not worth the dependency. The `--experimental-strip-types` flag needs
`allowImportingTsExtensions: true` in the tsconfig, which is safe under
`noEmit`.

**A page must never restate a figure the fixture does not produce.** The
claims clock counts 3 of 6 days because two segments are marked
`counts: false`; if a page says "three days" it is reading `countedDays()`,
not a hardcoded 3.

### Claims: `docs/marketing-claims.md`

24 rows, keyed a to r plus s to x, each verified against code rather than
against CLAUDE.md. A row must exist and read `SHIPPED` before copy about that
capability is written. `PARTIAL` is written exactly as far as it is true.

**Rows q, v and w are shipped in code and not live. Do not publish them:**
Kandryn-supplied model access (q), domain rule extraction with human review
(v), the read-only Jira panel (w).

The ledger corrected the brief three times, and the site follows the ledger:

| Brief said | Code says | Site says |
|---|---|---|
| the index refreshes as commits land | it refreshes **after a Kandryn commit** and is drained on a five-minute dispatcher tick | "after a Kandryn commit" |
| competing proposals are a configuration switch | there is **no switch**; both agents always run and a missing key makes one fail | they need a key for each provider |
| review, security and runbook run automatically | each is **started by a person** | "someone triggers it" |

The third correction is the whole content of
`/platform/review-governance`: a six-row by four-column table across
Automatic / Optional setting / Someone triggers it / Enforced by your
repository, ending on "Merging — Never. Kandryn has no merge path in its
code."

### Copy gate: `website/scripts/check-copy.mjs`

```bash
cd website && npm run check:copy
# check:copy: clean. 89 files scanned, 18 disclosure lines allowlisted.
```

Three jobs. It fails on a model vendor or model name outside
`website/scripts/copy-allowlist.json`, which matches on a line *substring*
rather than a line number and carries a reason per kept line. It holds an
em-dash **ceiling** per file, now **0** for both `lib/site.ts` and
`app/trust/page.tsx`. And it fails on a list of overclaims that are **not
allowlistable on any page, disclosure pages included**: discovered policy,
permanent memory, learning your business or domain, training on customer
data, a domain model, a knowledge base that grows, fine-tuning, and
"Kandryn merges/deploys/approves".

It is **not wired into `build`**. Run it by hand before shipping copy.

One subtlety worth keeping: the overclaim patterns carry lookbehinds for
`no`, `not` and `never`, because the rule fired on the site's own true
denial, "Kandryn ships **no** library of industry rules". A banned-phrase
regex has to tell a claim from its negation. Both directions are covered by
the pattern as it stands.

---

## 3. Structure a later session will want to know

- **`website/lib/nav.ts`** is the single navigation definition. Header,
  mobile menu and footer all read it. Platform and Use Cases render two
  columns with `blurb` support lines; Industries is label-only with a foot
  link.
- **`website/lib/content/industries.tsx`** holds six records on one fixed
  A-to-H template, 1,183 to 1,304 words each. The order of the template is
  the argument, so it does not vary by page. Only the artifact in "What
  reviewers see" differs by industry, because the shape of the
  misunderstanding differs: a timeline cannot show a refund, and a receipt
  cannot show a queue.
- **`website/lib/content/useCases.tsx`** holds four task-shaped pages. Each
  has a `failureMode` section, which is the most useful thing on the page:
  every one of these tasks has a specific way of looking finished while being
  wrong.
- **`website/components/marketing/visuals.tsx`** holds the eight artifacts.
  `ReportQueues` exists because a mechanical content gate caught Public
  Safety and Banking sharing one artifact; reading the pages had not caught
  it.
- **`website/lib/meta.ts`** `socialMeta()` exists because ten routes shipped
  without `og:image`. **Next does not deep-merge `openGraph`**: a page that
  sets its own object replaces the parent's whole, including the
  file-convention `opengraph-image`. Any new page must call `socialMeta`.
- **`website/components/ContactView.tsx`** reads `?intent=`, `?topic=`,
  `?industry=` and `?useCase=` from `window.location.search` on mount, not
  from `useSearchParams`, which would need a Suspense boundary under static
  export. The intent is **not** the API's `type`: that is a closed enum
  (`request-access` | `walkthrough`) in `api-server`, so a pilot posts as
  `walkthrough` with a first message line reading "Pilot on one work item."
  Widening the enum needs an api-server change and a deploy of the app
  project.
- **Examples are labelled "Sample", once per page.** The redesign's final pass
  reduced 41 prose instances of "fictional" across five phrasings to 12 in one
  word, because six repetitions on one page read as protesting too much. On
  2026-12-01 the owner removed the word itself: the badge is now `SampleTag`
  rendering "Sample", source lines read "(sample)", and the page declaration
  leads with "No organization, policy, rule or record named here is real"
  rather than with a label for the example. Nothing on the site uses
  "fictional" any more. No page may name a real customer, agency, carrier,
  retailer, bank or plan, and pricing figures appear nowhere.

---

## 4. Verification at the final commit

Across the 28 routes the redesign shipped: unique title, description and canonical; complete `og`
and `twitter` tags; exactly one H1; valid JSON-LD; no em dash in any
metadata; no horizontal overflow at 1440, 1024, 390 and 320; every text node
meets AA. 43 crawled URLs with no dead link and no missing anchor. All twelve
redirects resolve. 6 of 6 fixtures. Build, typecheck and `check:copy` clean.

`npm run lint` is `next lint` with no ESLint config, so it drops into an
interactive setup prompt and **cannot run unattended**. `npm run build` does
the typecheck.

The verification scripts were kept in the session scratchpad, not the
repository, and are easy to rebuild: a link crawler over the built `out/`, an
overflow sweep, a keyboard and tap-target harness, and a contrast walker that
reads each text node's computed colour and the first opaque background behind
it. The contrast walker skips `aria-hidden` subtrees, because WCAG 1.4.3
governs text and a decorative glyph no assistive technology announces is not
text.

Two of those checks were wrong rather than the site: a redirect audit flagged
`/security`, which is a deliberate `noindex` stub with a meta refresh, and a
Trust check reported the enforcement conditions as collapsed when the only
`<details>` on the page is the mobile section index.

---

## 5. Open items

### Owner and counsel, items 1 to 8 of the brief's A9 list

These were listed and **never rewritten**, as the brief required. All eight
are still open.

| # | Question | Where |
|---|---|---|
| 1 | The legal entity. Privacy and Terms name "Venakan Info Solutions LLC, incorporated in Ohio"; the owner flagged it as needing confirmation | `app/privacy/page.tsx:33,40,234`, `app/terms/page.tsx:40,178,211`, `website/package.json:5` |
| 2 | Co-founder database access, under Authorisation | `app/trust/page.tsx:521-522` |
| 3 | Model versions named per agent | `app/trust/page.tsx:168-172` |
| 4 | Assurance milestones and their dates | `app/trust/page.tsx:92,93,94,96,97,685` |
| 5 | The sub-processor lists on Trust and Privacy differ | Trust `:216` vs Privacy `:135-140` |
| 6 | Plan names Free / Pro / Max / Enterprise | Trust `:93,482,606-612`, Privacy `:160`, Terms `:146` |
| 7 | "Pricing available at kandryn.com" with no pricing page | `app/terms/page.tsx:146` |
| 8 | No incident-response section on Trust | `app/trust/page.tsx` |

**Item 1 blocks the Company page.** `app/company/page.tsx` deliberately names
no legal entity, no founders, no location and no history, and the file says so
in a comment at line 29: Privacy and Terms name an entity the owner has
flagged, and putting a second version on Company would make the site disagree
with itself. Resolve item 1 and the Company page can be completed in one pass.

### Two smaller open items

- **The reference image was never supplied.** The brief's step 4 asked for a
  visual comparison against
  `website/design/industries-dropdown-reference.png`. That file does not
  exist, so the header was built to the written A6 spec and the comparison is
  **unverified**. If the image appears, compare the Industries panel against
  it before assuming the header is finished.
- **The hero card and the interactive sample tell two different stories.**
  `HERO_PREVIEW` in `lib/home.ts` is the claims-clock example;
  `components/home/ProductPreview.tsx` with `DEMO_*` in `lib/site.ts` is
  still the payments scenario, deliberately unchanged. Reworking the sample
  to match the hero is a self-contained piece of work.

### Writing that earned the cards back: done

`/resources` lost twelve resource cards and a monthly newsletter in an earlier
pass because none of the thirteen pieces existed: the cards rendered "Read" as
plain text with no link behind them, each with a reading time.

Three guides were written and three cards went back, at `5916d50`:
`/resources/acceptance-criteria/`, `/resources/scope-a-work-item/` and
`/resources/require-the-security-check/`. Each card is a real `<Link>`, and
each card's count is read from the guide's own array, so a card cannot come to
disagree with the page it points at. The spines live in
`website/lib/content/guides.ts`; the prose lives in the three page files,
because the three guides have genuinely different shapes and a shared template
would have flattened them.

**The rule that produced them still holds for any fourth guide: write the
guide, then add the card.** Two ledger rows (`y`, how two proposals are
ranked; `z`, generated test cases) and one extension to row `l` were added
*before* a word of copy, each verified against the api-server rather than
against CLAUDE.md. Row `y`'s weights are deliberately unpublishable: a prompt
instruction to a model is not a measurement, and a published weight reads as a
specification.

If a fourth and fifth are ever wanted, the gaps a pilot still hits are reading
a run's recorded context, and what to do when a proposal is wrong in a way the
acceptance criteria did not anticipate.

---

## 5b. Two defects found after the redesign was called complete

Both were reported clean by the Phase 6 verification. Both were clean by the
check that was run rather than by the facts, which is the part worth keeping.

- **Three pages were absent from the sitemap.** `/use-cases/`,
  `/resources/quickstart/` and `/resources/changelog/` were real, linked, and
  declared canonicals. The audit compared the sitemap against itself, so it
  could not see them. The check that does find it is now written into
  `app/sitemap.ts`: compare against the page files,
  `grep -rln canonical app --include=page.tsx`, not against the sitemap.
- **`app/opengraph-image.alt.txt` held an em dash**, emitting `og:image:alt`
  and `twitter:image:alt` with one on the 22 pages that inherit the parent
  `openGraph`. The em-dash pass never scanned it because it is a `.txt`, and
  `check:copy`'s ceilings cover two `.ts`/`.tsx` files. Fixed mechanically, to
  a colon. **Still open, as a copy decision:** that alt text reads "the
  backlog writes the code back to you", which predates the repositioning and
  is not what `SITE.tagline` says. Rewriting it is a judgment call, not a
  mechanical fix, so it was left.

## 6. Scope held throughout

Nothing outside `website/` was changed except `docs/marketing-claims.md`
(26 rows now, after `y`, `z` and the `l` extension),
`docs/site-redesign-progress.md`, this file, and a Phase 6 block plus three
factual corrections in `CLAUDE.md` §11. The app, `app.kandryn.com`, auth,
agents, prompts, permissions, billing, the database, the product APIs, the
root `vercel.json` and `pnpm-workspace.yaml` were not touched. No dependency
was added. Nothing was deployed outside the branch workflow.

One deviation from the brief, at the owner's explicit instruction: **A6
specified a teal palette and the site is blue**, generated at the hue of the
wordmark. The brief and the shipped site disagree on this one point, and the
site is what the owner asked for.
