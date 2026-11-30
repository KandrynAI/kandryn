# Marketing site redesign: progress log

A fresh session should be able to resume from this file alone. Updated at the
end of every phase. Scope rule for all phases: changes live in `website/`,
plus this log and `docs/marketing-claims.md`.

---

## Where things stand

**Phase 0 (discovery and claim ledger): complete.** Report posted 2026-11-27.

**Phase 1 (design system, header, menus, footer, homepage): complete and
merged to main on 2026-11-30** (`6ebdfb2`, `378bdde`). The palette is blue,
derived from the wordmark's own `#1D4E76` rather than the teal section A6
names, on the founder's instruction. Worked-example fixtures live in
`website/lib/examples/` with `website/scripts/examples.test.ts`, run with
`node --experimental-strip-types`.

**Phase 2 (industries overview and six industry pages): complete and merged
to main on 2026-11-30** (`e89f393`). Each page runs the A to H template at 1,183 to 1,304 words, with
its own artifact, three or more boundary cases, at least one explicit
question for the domain owner, a "when the rule changes" section and pilot
measures. A mechanical content gate in the Phase 2 commit message describes
what it checks.

**Phase 3 (platform pages and use cases): complete and merged to main on
2026-11-30** (`dabab01`).
Business & Domain Context carries the five-source table with a "who maintains
it" column and the A4 wording split into refreshed, selected, recorded and
maintained. Review & Governance is built around a six-row table with four
separate columns, so an action that does not happen on its own cannot be
described as though it does. How Kandryn Works states input, action, decision
and output per step, with the decision row tinted. The four use-case pages
each carry the artifact the brief names: a decision table with an
undecided row, a printable metric worksheet, a full transition table, and an
example review comment.

A9 items 9 to 12 are closed and were verified rather than assumed: 9 and 10
already carry corrected wording, 11 survives only as a code comment nothing
renders, and 12 names no agents in the metadata.

**Phase 4 (resources, University, pilot guide, quickstart, changelog, FAQ,
company): complete and merged to main on 2026-11-30** (`85f365a`). Lessons gained an objective and a
worked example before the exercise, and lesson 3's blank scorecard is on the
page rather than behind the sample answer. Quickstart states success and the
relevant limitation per step. Five changelog entries were added for shipped
work since 2026-10-20, dated from git history; the Jira app and the domain
extractor stay unpublished per ledger rows w and v. The pilot guide gained a
sample brief, a prerequisites checklist, the two roles and an industry-aware
CTA. The FAQ gained the two questions the brief names that had none, and
links on the security and commercial answers. A9 item 14 was already clean:
the FAQ names no model vendor.

**Phase 5 (Trust, Privacy, Terms, Contact): complete and merged to main on
2026-11-30** (`1609f7e`). The
Trust control status is a real table with column headers, row headers and a
caption; the security contact moved to the top of the page. Privacy and Terms
are byte-identical in text: the before/after diff of the rendered pages shows
no line added or removed on either. `/pilot` folded into `/contact`, which
reads `?intent=`, `?industry=` and `?useCase=` and swaps its headline to match.

**Before/after baseline.** The Phase 0 and Phase 5 text captures live in the
session scratchpad and are reproducible: strip script, style, header and
footer from the built HTML, split on tags, and sort unique. Trust shows
additions only, except one colour legend reworded so the status word leads
and the colour repeats it.

**Important inherited state.** This branch, `claude/repo-setup-6osjsy`, already
carries a substantially complete redesign built against two earlier versions of
the brief (commits `acb4cfe`, `75ded86` and the ones between). The phased brief
supersedes those. Phases 1 to 5 are therefore partly *reconciliation* rather
than greenfield work: the palette, header, dropdowns, mobile accordion, six
industry pages, platform pages, use-case detail pages, University lessons,
Trust rail and legal restyle all exist and build clean. What each phase must
change is listed below under "Phase N delta".

Unrelated work on the same branch: `f99aa01` is the backend domain-rule
extractor (migration `0052`, api-server only). It is not part of the marketing
site and must not be touched or reverted by this work.

---

## Project facts established in Phase 0

- Marketing project: `website/`, Next.js 15.1.11, React 19, **npm**, outside the
  pnpm workspace (globs are `artifacts/*`, `lib/*`, `lib/integrations/*`,
  `scripts`). Static export, `trailingSlash: true`.
- Scripts: `dev`, `build`, `vercel-build`, `start`, `lint`, `check:copy`.
  **There is no test script and no test runner.** `build` performs the
  typecheck. `lint` is `next lint` with no ESLint config, so it drops into an
  interactive setup prompt and cannot run unattended.
- Deploy: Vercel project `kandryn_marketing`, root `website/`, its own
  `website/vercel.json` holding two permanent redirects (`/security` and
  `/security/` to `/trust/#boundaries`). The product is a separate Vercel
  project driven by the root `vercel.json`.
- Fonts: Archivo and JetBrains Mono via `next/font/google` in `app/layout.tsx`.
- Tokens: `website/app/globals.css` `:root`. The A6 palette is already the
  shipped palette.

---

## Open owner and counsel questions

See the A9 list in the Phase 0 report and the final section of
`docs/marketing-claims.md`. Nothing in that list has been changed.

---

**Phase 6 (release readiness): complete, awaiting review.** The redesign is
finished. Metadata, redirects, overflow, contrast, keyboard, print and the
legal comparison all pass across the full route set. Four defects were found
and fixed in this phase, listed in the Phase 6 commit.

## Verification scripts

Kept in the session scratchpad rather than the repository, and easy to
rebuild: a link crawler over the built `out/`, an overflow sweep at 320, 390
and 1024, a keyboard and tap-target harness, and a contrast walker that reads
each text node's computed colour and the first opaque background behind it.
The contrast walker skips `aria-hidden` subtrees, because WCAG 1.4.3 governs
text and a decorative glyph no assistive technology announces is not text.

## Next

All six phases are complete and merged. **`docs/site-redesign-handoff.md` is
now the document to read first**: it carries the route inventory, where the
tokens, fixtures, ledger and copy gate live, the final verification results,
and every open item with its file and line.

Nothing on the site is waiting on a build step. What remains is either an
owner or counsel decision (A9 items 1 to 8, with item 1 blocking the Company
page), the never-supplied Industries dropdown reference image, the hero card
and interactive sample telling two different stories, or the alt text on the
social image, which still carries a tagline from before the repositioning.

The three pilot guides were written at `5916d50` and their cards are back on
`/resources`, which closes the one item on this list that was writing rather
than a decision. Two ledger rows and one row extension went in first, as the
copy rule requires.
