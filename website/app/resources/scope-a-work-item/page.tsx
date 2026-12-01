import type { Metadata } from 'next';
import { socialMeta } from '@/lib/meta';
import Breadcrumbs from '@/components/marketing/Breadcrumbs';
import { CtaBlock, SampleTag, LinkRow, PageHero, Section } from '@/components/marketing/ui';
import {
  SCOPE_BEFORE,
  SCOPE_PAIR,
  SCOPE_PITFALLS,
  SCOPE_QUESTIONS,
  guideBySlug,
} from '@/lib/content/guides';

const GUIDE = guideBySlug('scope-a-work-item')!;

export const metadata: Metadata = {
  alternates: { canonical: '/resources/scope-a-work-item/' },
  title: GUIDE.metaTitle,
  description: GUIDE.metaDescription,
  ...socialMeta(GUIDE.metaTitle, GUIDE.metaDescription),
};

/**
 * Guide: scoping a first work item.
 *
 * The pitfalls section is deliberately not about choosing the item. All three
 * entries are process failures that leave a well-chosen item producing
 * nothing you can act on, and they are the ones a team walks into after
 * reading a page about item selection and concluding that selection was the
 * whole job.
 *
 * The worked pair at the end exists because the five questions are abstract
 * until two candidates sit side by side with a reason for the choice.
 */
export default function ScopeWorkItemPage() {
  return (
    <>
      <PageHero eyebrow="Guide" h1={GUIDE.h1} lead={GUIDE.lead}>
        <Breadcrumbs
          trail={[{ label: 'Resources', href: '/resources' }, { label: GUIDE.label }]}
        />
        <p className="body-2" style={{ marginTop: 'var(--space-5)' }}>
          <strong style={{ color: 'var(--color-text)' }}>
            No organization, program or record named here is real.
          </strong>{' '}
          The examples are written for this page.
        </p>
      </PageHero>

      <Section
        h2={`${SCOPE_QUESTIONS.length} questions about a candidate`}
        lead="Ask them in order. The first one decides whether the run is worth doing at all, and the rest decide whether you will be able to read the result."
      >
        <ol className="boundaries">
          {SCOPE_QUESTIONS.map((q) => (
            <li key={q.question}>
              <h3 className="h3">{q.question}</h3>
              <p className="body-2" style={{ marginTop: 10 }}>
                {q.why}
              </p>
              <dl className="compare">
                <div className="is-strong">
                  <dt>Good sign</dt>
                  <dd>{q.good}</dd>
                </div>
                <div className="is-weak">
                  <dt>Warning sign</dt>
                  <dd>{q.poor}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ol>
      </Section>

      {/* What the server does first, because scope is visible in the plan
          before it is visible in a diff. */}
      <Section
        quiet
        h2="What happens before any code is written"
        lead={`${SCOPE_BEFORE.length} things, in this order. The second is where a scoping mistake first becomes visible, and it becomes visible before anything expensive has happened.`}
      >
        <ol className="boundaries">
          {SCOPE_BEFORE.map((s) => (
            <li key={s.title}>
              <h3 className="h3">{s.title}</h3>
              <p className="body-2" style={{ marginTop: 10 }}>
                {s.body}
              </p>
            </li>
          ))}
        </ol>
      </Section>

      <Section
        h2="Two candidates from the same program"
        lead="Both are real work. One of them tells you whether the rule reached the code, and the other tells you how long a dashboard takes."
      >
        <div className="panel panel-pad" style={{ marginTop: 'var(--space-6)' }}>
          <SampleTag />
          <dl className="kv kv-wide" style={{ marginTop: 18 }}>
            <dt>The rule</dt>
            <dd>{SCOPE_PAIR.rule}</dd>
          </dl>

          <h3 className="h3" style={{ marginTop: 'var(--space-6)' }}>
            Run this one
          </h3>
          <p className="body-2" style={{ marginTop: 8, color: 'var(--color-text)', fontWeight: 600 }}>
            {SCOPE_PAIR.chosen.item}
          </p>
          <p className="body-2" style={{ marginTop: 8 }}>
            {SCOPE_PAIR.chosen.why}
          </p>

          <h3 className="h3" style={{ marginTop: 'var(--space-6)' }}>
            Not first
          </h3>
          <p className="body-2" style={{ marginTop: 8, color: 'var(--color-text)', fontWeight: 600 }}>
            {SCOPE_PAIR.deferred.item}
          </p>
          <p className="body-2" style={{ marginTop: 8 }}>
            {SCOPE_PAIR.deferred.why}
          </p>
        </div>
      </Section>

      {/* Amber, never red: these are cautions about how a pilot is run, not
          faults in anything. */}
      <Section
        quiet
        h2={`${SCOPE_PITFALLS.length} ways a well-chosen item still tells you nothing`}
        lead="None of these is about the item. All three are things a team can get wrong around a good one."
      >
        {SCOPE_PITFALLS.map((p) => (
          <div key={p.title} className="failure">
            <h3 className="h3">{p.title}</h3>
            <p className="body-2" style={{ marginTop: 10 }}>
              {p.body}
            </p>
          </div>
        ))}
      </Section>

      <Section h2="Once you have picked one">
        <p className="lead-2">
          Write the acceptance criteria next, because that is what decides whether the run can be judged. Then
          agree the comparison and who is in the room.
        </p>
        <LinkRow
          links={[
            { label: 'Writing acceptance criteria', href: '/resources/acceptance-criteria' },
            { label: 'Pilot Guide', href: '/resources/pilot-guide' },
            { label: 'Lesson 1: choose your first business change', href: '/university/choose-your-first-business-change' },
          ]}
        />
      </Section>

      <CtaBlock
        h2="Bring the item you picked."
        body="A walkthrough needs nothing prepared. Bring the request, the rule behind it, and one example of the result you expect, and we will go through what a run would do with it."
        primary={{ label: 'Request a walkthrough', href: '/contact?intent=walkthrough&topic=Scoping%20a%20first%20work%20item' }}
        secondary={{ label: 'Discuss a pilot', href: '/contact?intent=pilot' }}
      />
    </>
  );
}
