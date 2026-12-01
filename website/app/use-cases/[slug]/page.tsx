import type { Metadata } from 'next';
import { socialMeta } from '@/lib/meta';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import Breadcrumbs from '@/components/marketing/Breadcrumbs';
import { CtaBlock, SampleTag, LinkRow, PageHero, Section } from '@/components/marketing/ui';
import { USE_CASES, useCaseBySlug } from '@/lib/content/useCases';

export function generateStaticParams() {
  return USE_CASES.map((u) => ({ slug: u.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const uc = useCaseBySlug(slug);
  if (!uc) return {};
  return {
    alternates: { canonical: `/use-cases/${uc.slug}/` },
    title: uc.metaTitle,
    description: uc.metaDescription,
    ...socialMeta(uc.metaTitle, uc.metaDescription),
  };
}

/**
 * One use-case page.
 *
 * Task-shaped rather than domain-shaped: when to reach for it, what to have
 * ready, the worked example and its artifact, what comes back, the one way it
 * usually goes wrong, and a checklist a reviewer can hold against the result.
 *
 * The failure mode has a section of its own because it is the most useful
 * thing on the page. Every one of these tasks has a specific way of looking
 * finished while being wrong, and naming it is worth more than another
 * paragraph about what the product does.
 */
export default async function UseCasePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const uc = useCaseBySlug(slug);
  if (!uc) notFound();

  const others = USE_CASES.filter((u) => u.slug !== uc.slug);

  return (
    <>
      <PageHero eyebrow="Use case" h1={uc.h1} lead={uc.lead}>
        <Breadcrumbs trail={[{ label: 'Use cases', href: '/use-cases' }, { label: uc.label }]} />
        {/* Once, here. The same rule as the industry pages: the declaration
            belongs up front, not threaded through every paragraph. */}
        <p className="body-2" style={{ marginTop: 'var(--space-5)' }}>
          <strong style={{ color: 'var(--color-text)' }}>
            No organization, policy or record named here is real.
          </strong>{' '}
          The example is written for this page.
        </p>
      </PageHero>

      <Section h2="The task">
        <p className="lead-2">{uc.body}</p>
        <div className="cols-2" style={{ marginTop: 'var(--space-7)' }}>
          <div>
            <h3 className="h3">When to reach for this</h3>
            <ul className="measures">
              {uc.whenToUse.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="h3">What to bring</h3>
            <ul className="measures">
              {uc.bring.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </div>
        </div>
      </Section>

      <Section quiet h2={uc.example.heading} lead={uc.example.body}>
        <div className="panel panel-pad" style={{ marginTop: 'var(--space-6)' }}>
          <SampleTag />
          <div style={{ marginTop: 22 }}>{uc.artifact}</div>
          <p className="result-line">{uc.example.result}</p>
          <p className="body-2" style={{ marginTop: 8 }}>
            {uc.example.convention}
          </p>
        </div>
        {uc.artifactNote && (
          <p className="body-2" style={{ marginTop: 'var(--space-5)', maxWidth: '68ch' }}>
            {uc.artifactNote}
          </p>
        )}
      </Section>

      <Section h2="What comes back">
        <ul className="measures">
          {uc.output.map((o) => (
            <li key={o}>{o}</li>
          ))}
        </ul>
      </Section>

      {/* The failure mode. Amber, never red: it is a caution about a way of
          working, not a fault report. */}
      <Section quiet h2="How this usually goes wrong">
        <div className="failure">
          <h3 className="h3">{uc.failureMode.title}</h3>
          <p className="body-2" style={{ marginTop: 10 }}>
            {uc.failureMode.body}
          </p>
        </div>
      </Section>

      <Section
        h2="What a reviewer checks"
        lead="Hold these against the proposal before accepting it. They are the things that separate a change that works from one that returns the right answer today."
      >
        <ul className="checklist">
          {uc.checklist.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <h3 className="h3" style={{ marginTop: 'var(--space-7)' }}>
          What to measure in a pilot
        </h3>
        <p className="body-2" style={{ marginTop: 8, maxWidth: '68ch' }}>
          {uc.pilotMeasure}
        </p>
        <LinkRow links={uc.related} />
      </Section>

      <Section h2="Other use cases">
        <ul className="cols-3" style={{ marginTop: 'var(--space-6)' }}>
          {others.map((o) => (
            <li key={o.slug}>
              <Link href={`/use-cases/${o.slug}`} className="card-link">
                <span className="h3" style={{ display: 'block' }}>
                  {o.label}
                </span>
                <span className="body-2" style={{ display: 'block', marginTop: 8 }}>
                  {o.lead}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>

      <CtaBlock
        h2="Bring a request whose meaning depends on a rule written somewhere else."
        body="Choose one improvement your team wants to make. We will walk through the context behind it, the proposed change, and the decisions your reviewers would make."
        primary={{ label: 'Request a walkthrough', href: `/contact?intent=walkthrough&useCase=${encodeURIComponent(uc.label)}` }}
        secondary={{ label: 'See the pilot guide', href: '/resources/pilot-guide' }}
      />
    </>
  );
}
