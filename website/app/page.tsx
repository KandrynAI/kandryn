import Link from 'next/link';
import { Section, CtaBlock, LinkRow } from '@/components/marketing/ui';
import HeroArt from '@/components/marketing/HeroArt';
import ClaimsExample from '@/components/marketing/ClaimsExample';
import { INDUSTRY_LINKS } from '@/lib/nav';

/**
 * The homepage, in the six sections the brief sets out.
 *
 * Each one answers the next question a reader has: what changes when a rule
 * is brought in, how that context is identified and kept current, where it
 * applies in their own industry, how two kinds of reviewer read the same
 * change, who decides what merges, and what to do next.
 *
 * Everything is visible. No carousel, no tabs, nothing behind a first click
 * except the two disclosures inside the example, which open detail rather
 * than hiding the point: the result is printed above them in plain text.
 */

/**
 * The three ideas, named. Business, domain and repository context are the
 * spine of the whole site, so the homepage states them once in order rather
 * than letting each page invent its own vocabulary.
 */
const CONTEXT_BLOCKS = [
  {
    h: 'Business context',
    sub: 'Identify the rule.',
    body: 'The outcome the organization wants, who it is for, and why it matters now. Kandryn follows the work item to the initiative above it and to the requirements, project documents and code that bear on the request.',
  },
  {
    h: 'Domain context',
    sub: 'Build the context for this change.',
    body: 'The definitions, statuses, exceptions and dates that decide what a correct implementation looks like. Kandryn brings the acceptance criteria and the supporting material together for the change under review. Where background material and the work item differ, the acceptance criteria govern the run.',
  },
  {
    h: 'Repository context',
    sub: 'Keep up with the project.',
    body: 'The code, data structures, conventions and tests the change has to fit. Kandryn refreshes its repository index after a Kandryn commit and selects relevant material fresh for each run. Your team maintains its own source policies and requirements.',
  },
];

/** The decision each industry page turns on, in one line. */
const INDUSTRY_DECISION: Record<string, string> = {
  '/industries/government/health-human-services': 'Which date starts a wait.',
  '/industries/government/public-safety': 'Who owns a returned report.',
  '/industries/retail': 'How much is refunded.',
  '/industries/banking-financial-services': 'Where an exception goes.',
  '/industries/property-casualty-insurance': 'When a claim clock pauses.',
  '/industries/health-insurance': 'Which plan version applies.',
};

const REVIEW_PAIR = [
  {
    h: 'What the business reviewer checks',
    body: 'Whether the result matches the request. The acceptance example is written in the language of the rule, with one input and the outcome the owner expects, so judging it does not require reading code.',
  },
  {
    h: 'What the engineer checks',
    body: 'Whether the implementation fits the repository and the test fails when the rule is broken by accident. The proposal arrives as a branch and a pull request, inside the review process the team already runs.',
  },
];

export default function HomePage() {
  return (
    <>
      <section className="hero-wrap">
        <HeroArt />
        <div className="container">
          <div className="hero-grid-2">
            <div>
              <h1 className="hero-h1">Deliver business improvements sooner.</h1>
              <p className="hero-lead">
                Kandryn connects the business rules behind a software request to your requirements and existing code.
                Your engineers get a proposed change to review, and your business team can see how it reflects the
                way you work.
              </p>
              <div className="hero-actions">
                <Link className="btn btn-primary" href="/contact?intent=walkthrough">
                  Request a walkthrough
                </Link>
                <Link className="hero-textlink" href="/industries">
                  Explore your industry &rarr;
                </Link>
              </div>
            </div>
            <div />
          </div>
        </div>
      </section>

      {/* 1. One rule, one number. The whole argument in a single example. */}
      <Section
        h2="See how one business rule changes the answer."
        lead="A claims manager asks for time-in-review reporting. A claim spent six days moving through the process, but three of those days were spent waiting for documents. The carrier's definition determines the correct number."
      >
        <ClaimsExample />
      </Section>

      {/* 2. The three ideas the rest of the site is built on. */}
      <Section
        quiet
        h2="How Kandryn builds and maintains business context."
        lead="The reason for a change usually lives in more than one place. Kandryn brings the relevant pieces together for the work item under review, and records which material it used."
      >
        <div className="cols-3" style={{ marginTop: 'var(--space-6)' }}>
          {CONTEXT_BLOCKS.map((b) => (
            <div key={b.h}>
              <div className="eyebrow">{b.h}</div>
              <h3 className="h3" style={{ marginTop: 10 }}>{b.sub}</h3>
              <p className="body-2" style={{ marginTop: 10 }}>{b.body}</p>
            </div>
          ))}
        </div>
        <LinkRow links={[{ label: 'Explore business and domain context', href: '/platform/business-domain-context' }]} />
      </Section>

      {/* 3. Six industries, each named by its decision rather than its sector. */}
      <Section
        h2="Find your industry."
        lead="A case, an approval, or an effective date can mean something different in every organization. Choose your domain to see how that difference shapes a software change."
      >
        <ul className="cols-3" style={{ marginTop: 'var(--space-6)' }}>
          {INDUSTRY_LINKS.map((l) => (
            <li key={l.href}>
              <Link href={l.href} className="card-link">
                <span className="h3" style={{ display: 'block' }}>{l.label}</span>
                <span className="card-link-cue" style={{ display: 'block', marginTop: 8 }}>
                  {INDUSTRY_DECISION[l.href]}
                </span>
                <span className="body-2" style={{ display: 'block', marginTop: 8 }}>{l.blurb}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>

      {/* 4. Two reviewers, one change. */}
      <Section
        quiet
        h2="Business and technical teams review the same change."
        lead="A proposal is easier to judge when both reviewers can see the rule it came from and the result it produces. Kandryn gives them the same acceptance example and lets each read it the way they read everything else."
      >
        <div className="cols-2" style={{ marginTop: 'var(--space-6)' }}>
          {REVIEW_PAIR.map((r) => (
            <div key={r.h}>
              <h3 className="h3">{r.h}</h3>
              <p className="body-2" style={{ marginTop: 10 }}>{r.body}</p>
            </div>
          ))}
        </div>
        <p className="lead-2" style={{ marginTop: 'var(--space-6)' }}>
          Your team decides what merges.
        </p>
      </Section>

      {/* 5. Governance, stated as plainly as it behaves. */}
      <Section h2="What Kandryn does, and where it stops.">
        <p className="lead-2">
          Kandryn prepares the proposed change in the repository connected to your project and opens a pull request on
          its own branch. It never writes to your default branch and it never merges. The post-commit review, security
          scan and runbook are each started by a person. A security scan posts a status check, and that check blocks a
          merge once you require it in your repository rules.
        </p>
        <LinkRow
          links={[
            { label: 'Review & Governance', href: '/platform/review-governance' },
            { label: 'Trust & Security', href: '/trust/' },
          ]}
        />
      </Section>

      {/* 6. One work item. */}
      <CtaBlock
        h2="Bring a request whose meaning depends on a rule written somewhere else."
        body="Choose one improvement your team wants to make. We will walk through its business context, the proposed implementation, and the decisions your reviewers would make."
        primary={{ label: 'Discuss a pilot', href: '/contact?intent=pilot' }}
        secondary={{ label: 'See the pilot guide', href: '/resources/pilot-guide' }}
      />
    </>
  );
}
