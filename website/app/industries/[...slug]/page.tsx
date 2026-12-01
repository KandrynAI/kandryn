import type { Metadata } from 'next';
import { socialMeta } from '@/lib/meta';
import Link from 'next/link';
import { Fragment } from 'react';
import { notFound } from 'next/navigation';
import Breadcrumbs from '@/components/marketing/Breadcrumbs';
import { CtaBlock, SampleTag, LinkRow, PageHero, ReviewPair, Section } from '@/components/marketing/ui';
import { INDUSTRIES, industryBySlug, type Industry } from '@/lib/content/industries';

export function generateStaticParams() {
  return INDUSTRIES.map((i) => ({ slug: i.slug.split('/') }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const industry = industryBySlug(slug.join('/'));
  if (!industry) return {};
  return {
    alternates: { canonical: `/industries/${industry.slug}/` },
    title: industry.metaTitle,
    description: industry.metaDescription,
    ...socialMeta(industry.metaTitle, industry.metaDescription),
  };
}

/**
 * One industry page.
 *
 * The template is the same for all six and the order is fixed, because the
 * order is the argument: what the team is trying to do, where the meaning
 * lives, why the ticket alone will not do, what Kandryn does with it, what a
 * reviewer sees, where it gets hard, what keeps it current, and how to judge
 * whether any of it helped.
 *
 * Only the artifact in "What reviewers see" differs by industry, because the
 * shape of the misunderstanding differs by industry: a timeline cannot show
 * a refund, and a receipt cannot show a queue.
 */
export default async function IndustryPage({ params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  const industry = industryBySlug(slug.join('/'));
  if (!industry) notFound();

  const others = INDUSTRIES.filter((i) => i.slug !== industry.slug);
  const pilotHref = `/contact?intent=pilot&industry=${encodeURIComponent(industry.label)}`;

  return (
    <>
      <PageHero eyebrow={industry.group} h1={industry.h1} lead={industry.lead}>
        <Breadcrumbs
          trail={[
            { label: 'Industries', href: '/industries' },
            { label: industry.group, href: '/industries' },
            { label: industry.short },
          ]}
        />
        <p className="body-2" style={{ marginTop: 'var(--space-5)' }}>
          <strong style={{ color: 'var(--color-text)' }}>Written for:</strong> {industry.audience}
        </p>
        {/* Said once, here, so the prose below does not have to say it in
            every other sentence. One declaration up front is what a reader
            actually needs. It leads with what is not real rather than with a
            label for the example, because the second half is the part that
            carries information: Kandryn ships no rules of its own. */}
        <p className="body-2" style={{ marginTop: 'var(--space-3)' }}>
          <strong style={{ color: 'var(--color-text)' }}>
            No organization, policy, rule or record named here is real.
          </strong>{' '}
          Kandryn ships none of them. It works with the documented rules your own team supplies.
        </p>
      </PageHero>

      {/* A. What the business team is trying to accomplish. */}
      <Section h2="What the team is trying to get right">
        <p className="lead-2">{industry.objective}</p>
        <h3 className="h3" style={{ marginTop: 'var(--space-6)' }}>
          What it costs to get wrong
        </h3>
        <p className="body-2" style={{ marginTop: 10, maxWidth: '68ch' }}>
          {industry.costOfGettingItWrong}
        </p>
      </Section>

      {/* B. Where the meaning lives. */}
      <Section
        quiet
        h2="Where the meaning lives"
        lead="Four sources, each contributing something the others do not. Kandryn reads the ones your team supplies and connects them to the request. It ships none of these rules, and it has no library of them."
      >
        <div className="scroll-x" style={{ overflowX: 'auto', marginTop: 'var(--space-5)' }}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Source</th>
                <th scope="col">What it contributes</th>
              </tr>
            </thead>
            <tbody>
              {industry.sources.map((s) => (
                <tr key={s.source}>
                  <th scope="row" style={{ fontWeight: 700, color: 'var(--color-text)' }}>
                    {s.source}
                  </th>
                  <td>{s.contributes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      {/* C. Why the ticket alone is not enough. */}
      <Section h2="Why the ticket alone is not enough">
        <blockquote className="ticket">
          <p>{industry.ticket}</p>
          <footer>The request, as written</footer>
        </blockquote>
        <p className="body-2" style={{ marginTop: 'var(--space-5)', maxWidth: '68ch' }}>
          That sentence has two defensible readings, and they produce different software.
        </p>
        <ol className="readings">
          {industry.interpretations.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ol>
        <div className="panel panel-pad" style={{ marginTop: 'var(--space-5)' }}>
          <div className="eyebrow">The documented rule resolves it</div>
          <p className="body-2" style={{ marginTop: 8, color: 'var(--color-text)', fontWeight: 600 }}>
            {industry.rule}
          </p>
        </div>
        <h3 className="h3" style={{ marginTop: 'var(--space-6)' }}>
          What still needs a person
        </h3>
        <p className="body-2" style={{ marginTop: 10, maxWidth: '68ch' }}>
          {industry.humanDecision}
        </p>
      </Section>

      {/* D. How Kandryn helps on this request. */}
      <Section quiet h2="What Kandryn does with it">
        <dl className="kv kv-wide" style={{ marginTop: 'var(--space-5)' }}>
          {industry.help.map((h) => (
            <Fragment key={h.label}>
              <dt>{h.label}</dt>
              <dd>{h.body}</dd>
            </Fragment>
          ))}
        </dl>
      </Section>

      {/* E. What reviewers see. */}
      <Section h2={industry.exampleHeading} lead={industry.example}>
        <div className="panel panel-pad" style={{ marginTop: 'var(--space-6)' }}>
          <SampleTag />
          <dl className="kv" style={{ marginTop: 18 }}>
            {industry.rows.map(([k, v]) => (
              <Fragment key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </Fragment>
            ))}
          </dl>
          <div style={{ marginTop: 26 }}>{industry.visual}</div>
          <p className="result-line">{industry.result}</p>
          <p className="body-2" style={{ marginTop: 8 }}>
            {industry.convention}
          </p>
        </div>
        <ReviewPair business={industry.businessReview} engineering={industry.engineeringReview} />
      </Section>

      {/* F. Boundary cases. */}
      <Section
        quiet
        h2="Where it gets hard"
        lead="The cases a first implementation usually misses. Two of them have a right answer. At least one does not, and belongs to whoever owns the rule."
      >
        <ul className="boundaries">
          {industry.boundaries.map((b) => (
            <li key={b.situation}>
              <h3 className="h3">{b.situation}</h3>
              <p className="body-2" style={{ marginTop: 8 }}>
                {b.expected}
              </p>
              {b.ownerQuestion && <span className="owner-q">Question for the domain owner</span>}
            </li>
          ))}
        </ul>
      </Section>

      {/* G. Keeping context current. */}
      <Section h2="When the rule changes">
        <dl className="kv kv-wide">
          <dt>What changes</dt>
          <dd>{industry.current.change}</dd>
          <dt>What your team does</dt>
          <dd>{industry.current.customer}</dd>
          <dt>What the next run sees</dt>
          <dd>{industry.current.kandryn}</dd>
        </dl>
        <p className="body-2" style={{ marginTop: 'var(--space-5)', maxWidth: '68ch' }}>
          Kandryn does not detect changes outside your project. It refreshes its repository index after a Kandryn
          commit and selects relevant material for each run. Your team maintains its own source policies, requirements
          and documents.
        </p>
      </Section>

      {/* H. How to evaluate value. */}
      <Section quiet h2="How to judge whether it helped">
        <dl className="kv kv-wide">
          <dt>The request to bring</dt>
          <dd>{industry.pilot.request}</dd>
          <dt>Who needs to be there</dt>
          <dd>{industry.pilot.people}</dd>
        </dl>
        <h3 className="h3" style={{ marginTop: 'var(--space-6)' }}>
          What to measure
        </h3>
        <p className="body-2" style={{ marginTop: 8, maxWidth: '68ch' }}>
          Agree these before the run and compare them with how the same work goes today. They are things to measure,
          not results we are promising.
        </p>
        <ul className="measures">
          {industry.pilot.measures.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
        <LinkRow
          links={[
            { label: industry.relatedUseCase.label, href: industry.relatedUseCase.href },
            { label: 'How business and domain context is built', href: '/platform/business-domain-context' },
            { label: 'How review and governance works', href: '/platform/review-governance' },
          ]}
        />
      </Section>

      <Section h2="Other industries">
        <ul className="cols-3" style={{ marginTop: 'var(--space-6)' }}>
          {others.map((o: Industry) => (
            <li key={o.slug}>
              <Link href={`/industries/${o.slug}`} className="card-link">
                <span className="h3" style={{ display: 'block' }}>
                  {o.label}
                </span>
                <span className="card-link-cue" style={{ display: 'block', marginTop: 8 }}>
                  {o.decision}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>

      <CtaBlock
        h2={industry.cta}
        body="Bring the request, the rule behind it, and one example of the result you expect. We will walk through the context Kandryn identifies, the change it proposes, and what your reviewers would inspect before deciding."
        primary={{ label: 'Discuss a pilot', href: pilotHref }}
        secondary={{ label: 'See the pilot guide', href: '/resources/pilot-guide' }}
      />
    </>
  );
}
