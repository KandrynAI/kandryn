import type { Metadata } from 'next';
import Breadcrumbs from '@/components/marketing/Breadcrumbs';
import { PageHero, Section, ReviewPair, CtaBlock, LinkGrid, IllustrativeTag, LinkRow } from '@/components/marketing/ui';
import { ReviewClock } from '@/components/marketing/visuals';
import { INDUSTRY_LINKS } from '@/lib/nav';
import { CLAIMS_CLOCK, CLAIMS_RULE, countedDays, elapsedDays } from '@/lib/examples/claimsClock';

export const metadata: Metadata = {
  alternates: { canonical: '/platform/business-domain-context/' },
  title: 'Business & Domain Context',
  description:
    'A ticket says what someone wants. Kandryn connects the requirements, procedures and code a request depends on, and records which of them informed each proposed change.',
};

/**
 * The flagship platform page.
 *
 * It has one job: make the three ideas concrete on a single example, then be
 * exact about what the product actually does with them. The temptation on a
 * page like this is to describe a capability in the abstract, which is how
 * copy drifts past what the code does. Every claim here is pinned to a row of
 * the claim ledger, and the wording limits are in the comments next to the
 * sentences they constrain.
 */

/** The three kinds of context, on one request. */
const THREE = [
  {
    kind: 'Business context',
    question: 'What outcome does the organization want, and why?',
    answer:
      'Accurate reporting on how long claims spend under review, so the operations lead can see the part of the elapsed time the claims team is accountable for.',
  },
  {
    kind: 'Domain context',
    question: 'Which definitions, rules, statuses or dates change the correct implementation?',
    answer:
      'The carrier pauses the review clock while requested documents are outstanding, so waiting intervals are excluded from the measure.',
  },
  {
    kind: 'Repository context',
    question: 'Where and how does that behavior fit in the existing software?',
    answer:
      'The report already groups claims and reads their status history, so the change accumulates intervals over those transitions rather than adding a parallel calculation.',
  },
];

/**
 * Where context comes from. "Who maintains it" is a column rather than a
 * footnote, because it is the answer to the question this page gets asked
 * most: none of it is Kandryn's, and none of it is kept current by Kandryn.
 */
const SOURCES = [
  {
    source: 'The work item and its acceptance criteria',
    contributes: 'What has been asked for, and the conditions that decide whether it was delivered.',
    maintains: 'Your team, in your tracker',
    reviewer: 'The thing the result is judged against. It governs when anything else disagrees with it.',
  },
  {
    source: 'The parent story and epic above it',
    contributes: 'Why the request exists and what it belongs to. Up to three levels.',
    maintains: 'Your team, in your tracker',
    reviewer: 'Background. Useful for intent, never authority over the acceptance criteria.',
  },
  {
    source: 'Documents you upload to the project',
    contributes: 'Passages retrieved per run, where they mention the same things as the work item.',
    maintains: 'Your team. Kandryn does not edit them and does not check whether they are current.',
    reviewer: 'Background, and the place a reviewer looks to confirm a rule was read correctly.',
  },
  {
    source: 'Repository files the change planner selects',
    contributes: 'A capped set judged relevant to the item, plus the directory listing as names only.',
    maintains: 'Your team, by committing',
    reviewer: 'Whether the proposal fits the code that is actually there.',
  },
  {
    source: 'The detected stack, and the project styling',
    contributes: 'The language, test framework and package manager already in use, and, when a change touches the interface, the styling already in the repository.',
    maintains: 'Your team, by committing. Both are read by static parsing.',
    reviewer: 'Whether the change reads like the rest of the codebase.',
  },
];

export default function BusinessDomainContextPage() {
  return (
    <>
      <PageHero
        eyebrow="Platform"
        h1="Bring the meaning behind a request into the software change."
        lead="A ticket describes what someone wants. A parent initiative may explain why it matters. A procedure can define an exception, and the existing software determines where the change belongs. Kandryn connects these sources for the work item under review."
      >
        <Breadcrumbs trail={[{ label: 'Platform' }, { label: 'Business & Domain Context' }]} />
      </PageHero>

      <Section h2="Your organization defines the rule">
        <p className="lead-2">
          Two insurers can use the same term and measure it differently. Kandryn works with the requirements,
          procedures and project materials your team supplies. Your business owners remain the authority on what those
          sources mean, and Kandryn ships no rules of its own.
        </p>
      </Section>

      {/* The three ideas, on one request, so they stop being abstractions. */}
      <Section
        quiet
        h2="Three kinds of context, one request"
        lead="A request for review-day reporting needs all three before it can be implemented. Each answers a different question, and leaving any of them out produces a change that is defensible and wrong."
      >
        <div className="cols-3" style={{ marginTop: 'var(--space-6)' }}>
          {THREE.map((t) => (
            <div key={t.kind}>
              <div className="eyebrow">{t.kind}</div>
              <h3 className="h3" style={{ marginTop: 10 }}>
                {t.question}
              </h3>
              <p className="body-2" style={{ marginTop: 10 }}>
                {t.answer}
              </p>
            </div>
          ))}
        </div>

        <div className="panel panel-pad" style={{ marginTop: 'var(--space-7)' }}>
          <IllustrativeTag />
          <dl className="kv" style={{ marginTop: 18 }}>
            <dt>Request</dt>
            <dd>Show the number of days a claim spent in review.</dd>
            <dt>Source</dt>
            <dd>Claims Operating Guide (fictional), section 4.2</dd>
            <dt>Operating rule</dt>
            <dd>{CLAIMS_RULE}</dd>
          </dl>
          <div style={{ marginTop: 26 }}>
            <ReviewClock
              caption="The ticket is reasonable and the data is available. The definition decides the number."
              segments={CLAIMS_CLOCK}
            />
          </div>
          <p className="result-line">
            {countedDays()} review days across {elapsedDays()} elapsed days.
          </p>
          <p className="body-2" style={{ marginTop: 8 }}>
            The same fixture as the homepage and the insurance page, so the three cannot disagree.
          </p>
        </div>
        <LinkRow links={[{ label: 'Explore the insurance example', href: '/industries/property-casualty-insurance' }]} />
      </Section>

      <Section
        h2="Where context comes from"
        lead="Five sources, and none of them Kandryn's. The column worth reading is the third one."
      >
        <div className="scroll-x" style={{ overflowX: 'auto', marginTop: 'var(--space-5)' }}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Source</th>
                <th scope="col">What it contributes</th>
                <th scope="col">Who maintains it</th>
                <th scope="col">How a reviewer uses it</th>
              </tr>
            </thead>
            <tbody>
              {SOURCES.map((s) => (
                <tr key={s.source}>
                  <th scope="row" style={{ fontWeight: 700, color: 'var(--color-text)' }}>
                    {s.source}
                  </th>
                  <td>{s.contributes}</td>
                  <td>{s.maintains}</td>
                  <td>{s.reviewer}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section quiet h2="When the work item and the background disagree">
        <p className="lead-2">
          The acceptance criteria govern the run. Parent items and retrieved passages travel as background and are
          marked as background in the prompt, so a document cannot override what the work item asked for.
        </p>
        <p className="body-2" style={{ marginTop: 'var(--space-5)', maxWidth: '68ch' }}>
          This is an instruction the agents are given, not a check that runs afterwards. It is the right default
          because an uploaded document can be out of date in a way a current ticket is not. Where the two genuinely
          conflict, that is a signal the request needs clarifying before it is built, and the ranking agent scores
          whether a proposal flagged the ambiguity or quietly picked a reading.
        </p>
      </Section>

      {/* A4 lives here. Each verb is one row of the ledger, written no further
          than the code goes. */}
      <Section h2="What stays current, and what does not">
        <dl className="kv kv-wide">
          <dt>Refreshed</dt>
          <dd>
            The repository index, after a Kandryn commit. The refresh is queued and picked up in the background within
            about five minutes. Kandryn does not watch your repository, so a change pushed by someone else is picked
            up the next time the index is rebuilt.
          </dd>
          <dt>Selected per run</dt>
          <dd>
            Relevant material is chosen fresh for every run: the ancestor chain, the repository files the change
            planner judges relevant, and passages retrieved from your uploaded documents. A run where nothing matches
            well enough carries no passages at all rather than weak ones.
          </dd>
          <dt>Recorded</dt>
          <dd>
            What went into the prompts, as identifiers and counts. Tracker keys, passage ids, how many of each. Never
            the text itself, which is why a reviewer can see what informed a change rather than read it back.
          </dd>
          <dt>Maintained by you</dt>
          <dd>
            Your source policies, requirements and documents. Nothing re-checks an uploaded document against the code,
            and the tracker hierarchy is only as current as the last sync.
          </dd>
        </dl>
        <div className="panel panel-pad" style={{ marginTop: 'var(--space-6)' }}>
          <h3 className="h3">The excerpts on this site are not what the product keeps</h3>
          <p className="body-2" style={{ marginTop: 12 }}>
            Every policy excerpt shown in an example here is written for the page. A run records a reference to the
            material it used, not the passage. Kandryn does not detect regulatory changes, does not update your
            policies, and does not build a store of rules between runs.
          </p>
        </div>
      </Section>

      <Section quiet h2="What reviewers can inspect">
        <p className="lead-2">
          A business reviewer can check whether the example satisfies the request. An engineer can inspect the
          proposed code, its fit with the repository, and the recorded context. The review begins with a shared
          question: does this change implement the intended rule?
        </p>
        <ReviewPair
          business="Does this match the way we measure review time, and does it answer the request we made?"
          engineering="Does the calculation exclude waiting periods, resume when review restarts, and fit the code around it?"
        />
      </Section>

      <Section h2="See it in your industry">
        <p className="lead-2">
          Each page carries one request, the rule that changes the answer, and the two reviews that decide whether the
          change is right.
        </p>
        <LinkGrid items={INDUSTRY_LINKS} />
      </Section>

      <CtaBlock
        h2="Bring a request whose meaning depends on a rule written somewhere else."
        body="Choose one improvement your team wants to make. We will walk through the context behind it, the proposed change, and the decisions your reviewers would make."
        primary={{ label: 'Request a walkthrough', href: '/contact?intent=walkthrough' }}
        secondary={{ label: 'See the pilot guide', href: '/resources/pilot-guide' }}
      />
    </>
  );
}
