import type { Metadata } from 'next';
import { Fragment } from 'react';
import { socialMeta } from '@/lib/meta';
import Breadcrumbs from '@/components/marketing/Breadcrumbs';
import { CtaBlock, SampleTag, LinkRow, PageHero, Section } from '@/components/marketing/ui';
import { AC_INPUTS, AC_REWRITE, AC_TESTS, guideBySlug } from '@/lib/content/guides';

const GUIDE = guideBySlug('acceptance-criteria')!;

export const metadata: Metadata = {
  alternates: { canonical: '/resources/acceptance-criteria/' },
  title: GUIDE.metaTitle,
  description: GUIDE.metaDescription,
  ...socialMeta(GUIDE.metaTitle, GUIDE.metaDescription),
};

/**
 * Guide: writing acceptance criteria an agent can implement.
 *
 * The inputs section comes before the tests on purpose. Every one of the six
 * tests is a consequence of what a run is actually given, and a reader who
 * has not seen that list first reads the tests as style advice.
 *
 * The caveat under that section is the one sentence on the page that must not
 * be softened. The acceptance criteria governing a conflict is an instruction
 * in the prompt, not a check the server runs, and a guide that implies
 * otherwise teaches someone to stop reading the proposal.
 */
export default function AcceptanceCriteriaPage() {
  return (
    <>
      <PageHero eyebrow="Guide" h1={GUIDE.h1} lead={GUIDE.lead}>
        <Breadcrumbs
          trail={[{ label: 'Resources', href: '/resources' }, { label: GUIDE.label }]}
        />
        <p className="body-2" style={{ marginTop: 'var(--space-5)' }}>
          <strong style={{ color: 'var(--color-text)' }}>
            No organization, policy or record named here is real.
          </strong>{' '}
          The examples are written for this page.
        </p>
      </PageHero>

      <Section
        h2="What a run is given"
        lead="Each of the tests below follows from this list. The criteria are one of four inputs, and they are the only one written for this particular change."
      >
        <dl className="kv kv-wide" style={{ marginTop: 'var(--space-6)' }}>
          {AC_INPUTS.map((i) => (
            <Fragment key={i.from}>
              <dt>{i.from}</dt>
              <dd>{i.what}</dd>
            </Fragment>
          ))}
        </dl>
        <p className="body-2" style={{ marginTop: 'var(--space-6)', maxWidth: '68ch' }}>
          Where those inputs disagree, the prompt tells the agents that the acceptance criteria govern. That is
          worth knowing because it tells you where to put the decisive sentence. It is an instruction in the
          prompt rather than a check the server runs, so it is the right way to write the criteria and the wrong
          thing to rely on. Read the proposal.
        </p>
      </Section>

      <Section
        quiet
        h2={`${AC_TESTS.length} tests for a draft`}
        lead="Each test has a line that fails it and the same line rewritten. The weak versions are not strawmen: they are the shapes acceptance criteria actually take when somebody writes them in a hurry."
      >
        <ol className="boundaries">
          {AC_TESTS.map((t) => (
            <li key={t.test}>
              <h3 className="h3">{t.test}</h3>
              <p className="body-2" style={{ marginTop: 10 }}>
                {t.why}
              </p>
              <dl className="compare">
                <div className="is-weak">
                  <dt>Fails</dt>
                  <dd>{t.weak}</dd>
                </div>
                <div className="is-strong">
                  <dt>Passes</dt>
                  <dd>{t.strong}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ol>
      </Section>

      {/* One request, both versions, so the tests add up to something. */}
      <Section
        h2="The same request, rewritten"
        lead="Nothing in the second version is new information. All of it was known to the person who wrote the first, and none of it reached the run."
      >
        <div className="panel panel-pad" style={{ marginTop: 'var(--space-6)' }}>
          <SampleTag />
          <dl className="kv kv-wide" style={{ marginTop: 18 }}>
            <dt>The request</dt>
            <dd>{AC_REWRITE.request}</dd>
            <dt>The rule behind it</dt>
            <dd>{AC_REWRITE.rule}</dd>
          </dl>

          <h3 className="h3" style={{ marginTop: 'var(--space-6)' }}>
            As written
          </h3>
          <ul className="measures">
            {AC_REWRITE.before.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>

          <h3 className="h3" style={{ marginTop: 'var(--space-6)' }}>
            Rewritten
          </h3>
          <ul className="measures">
            {AC_REWRITE.after.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>

          <p className="result-line">{AC_REWRITE.note}</p>
        </div>
      </Section>

      <Section quiet h2="What happens to the criteria after this">
        <p className="lead-2">
          They are given to the change planner and to both generation agents. Acceptance-criteria coverage is one
          of six dimensions the proposals are ranked on, reported as a single figure out of ten. And if you ask
          for tests on a committed change, the criteria are what the cases are written from, split one per line.
        </p>
        <p className="body-2" style={{ marginTop: 'var(--space-5)', maxWidth: '68ch' }}>
          Test generation is something a person asks for, on a change that is already committed. It proposes
          Given, When and Then cases and one runnable script. Committing that script and pushing the cases back
          to your tracker are two further things a person does.
        </p>
        <LinkRow
          links={[
            { label: 'Scoping a first work item', href: '/resources/scope-a-work-item' },
            { label: 'Review against requirements', href: '/use-cases/review-against-requirements' },
            { label: 'How business and domain context is built', href: '/platform/business-domain-context' },
          ]}
        />
      </Section>

      <CtaBlock
        h2="Bring a request whose meaning depends on a rule written somewhere else."
        body="Write the criteria using the tests above, then bring the item to a walkthrough. We will go through the context Kandryn identifies, the change it proposes, and what your reviewers would inspect."
        primary={{ label: 'Request a walkthrough', href: '/contact?intent=walkthrough&topic=Acceptance%20criteria' }}
        secondary={{ label: 'See the pilot guide', href: '/resources/pilot-guide' }}
      />
    </>
  );
}
