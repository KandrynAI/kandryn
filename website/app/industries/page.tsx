import type { Metadata } from 'next';
import Link from 'next/link';
import { CtaBlock, PageHero, Section } from '@/components/marketing/ui';
import { INDUSTRIES } from '@/lib/content/industries';

export const metadata: Metadata = {
  alternates: { canonical: '/industries/' },
  title: 'Industries',
  description:
    'Six fictional worked examples where a program definition, operating procedure or policy exception changes the correct implementation of a software request.',
};

const GROUPS = ['Government', 'Retail & Financial Services', 'Insurance'] as const;

export default function IndustriesPage() {
  return (
    <>
      <PageHero
        eyebrow="Industries"
        h1="Software changes grounded in the way your industry works."
        lead="A requirement becomes useful when the team understands the rule behind it. Explore six examples where a program definition, operating procedure, or policy exception changes the correct implementation."
      />

      <Section h2="The same word, a different operational meaning">
        <p className="lead-2">
          A case can be referred, authorized, assigned or closed, and a program decides which of those starts a
          waiting measure. A claim can stay open while its review clock is paused. A report can belong to an incident
          and still be one person&rsquo;s responsibility. None of these is ambiguous inside the organization that
          wrote the rule. All of them are ambiguous in a ticket.
        </p>
        <p className="body-2" style={{ marginTop: 'var(--space-5)', maxWidth: '68ch' }}>
          Each page below follows one request from the rule behind it to a change a team can review. Every scenario,
          policy and organization on them is fictional. Kandryn ships no library of industry rules and is not limited
          to these six: it works with the documented rules your own team supplies, in any sector.
        </p>
      </Section>

      {GROUPS.map((group) => (
        <Section key={group} quiet={group === 'Retail & Financial Services'} h2={group}>
          <ul className="cols-2" style={{ marginTop: 'var(--space-5)' }}>
            {INDUSTRIES.filter((i) => i.group === group).map((i) => (
              <li key={i.slug}>
                <Link href={`/industries/${i.slug}`} className="card-link">
                  <span className="h3" style={{ display: 'block' }}>
                    {i.label}
                  </span>
                  <span className="card-link-cue" style={{ display: 'block', marginTop: 8 }}>
                    {i.decision}
                  </span>
                  <span className="body-2" style={{ display: 'block', marginTop: 8 }}>
                    {i.blurb}
                  </span>
                  <span className="body-2" style={{ display: 'block', marginTop: 12, color: 'var(--color-text)' }}>
                    {i.exampleHeading}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      ))}

      <CtaBlock
        h2="Bring a request whose meaning depends on a rule written somewhere else."
        body="Choose one improvement your team wants to make. We will walk through the context behind it, the proposed change, and the decisions your reviewers would make."
        primary={{ label: 'Request a walkthrough', href: '/contact?intent=walkthrough' }}
        secondary={{ label: 'See the pilot guide', href: '/resources/pilot-guide' }}
      />
    </>
  );
}
