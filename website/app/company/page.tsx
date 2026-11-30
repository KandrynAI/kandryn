import type { Metadata } from 'next';
import Breadcrumbs from '@/components/marketing/Breadcrumbs';
import { PageHero, Section, CtaBlock, LinkRow } from '@/components/marketing/ui';
import { SITE } from '@/lib/site';

export const metadata: Metadata = {
  alternates: { canonical: '/company/' },
  title: 'Company',
  description:
    'Kandryn builds software delivery tools for teams whose work depends on business rules, operating procedures, and domain knowledge.',
};

export default function CompanyPage() {
  return (
    <>
      <PageHero
        eyebrow="Company"
        h1="About Kandryn."
        lead="Kandryn builds software delivery tools for teams whose work depends on business rules, operating procedures, and domain knowledge."
      >
        <Breadcrumbs trail={[{ label: 'Company' }]} />
      </PageHero>
      <Section>
        <p className="lead-2" style={{ marginTop: 0 }}>
          Our focus is the point where a business request becomes an engineering decision. Kandryn brings the relevant
          project context into that decision and gives the team a proposed change to review.
        </p>
      </Section>
      {/* Only what the product demonstrably does. The legal entity, the
          founders, the location and the history are deliberately absent:
          Privacy and Terms name an entity that the owner has flagged as
          needing confirmation, and putting a second version here would make
          the site disagree with itself. */}
      <Section quiet h2="What we work on">
        <p className="lead-2">
          Most software requests arrive as a sentence. The meaning that decides whether an implementation is correct
          usually lives somewhere else: in a procedure, a program definition, a plan rule, a policy. Our work is
          connecting those to the change under review, and giving both the business and the engineering reviewer the
          same example to judge it by.
        </p>
        <p className="body-2" style={{ marginTop: 'var(--space-5)', maxWidth: '68ch' }}>
          We are deliberate about what that does not include. Kandryn does not approve, merge or deploy anything, it
          does not discover rules nobody wrote down, and it works with the documented material a customer supplies
          rather than a library of its own.
        </p>
        <LinkRow
          links={[
            { label: 'How business and domain context is built', href: '/platform/business-domain-context' },
            { label: 'How review and governance works', href: '/platform/review-governance' },
          ]}
        />
      </Section>

      <Section h2="Get in touch">
        <p className="lead-2">
          For product questions, a walkthrough, or a pilot, use the contact form. For security and privacy questions,
          the Trust page carries the current contact details and status.
        </p>
        <p style={{ marginTop: 20, fontSize: 16 }}>
          <a href={`mailto:${SITE.email}`} className="arrowlink">{SITE.email}</a>
        </p>
      </Section>
      <CtaBlock
        h2="See Kandryn work through a business change."
        body="Choose an industry or tell us about a request your team is considering."
        primary={{ label: 'Request a walkthrough', href: '/contact?intent=walkthrough' }}
        secondary={{ label: 'Trust & Security', href: '/trust/' }}
      />
    </>
  );
}
