import type { Metadata } from 'next';
import { Fragment } from 'react';
import { socialMeta } from '@/lib/meta';
import Breadcrumbs from '@/components/marketing/Breadcrumbs';
import { CtaBlock, LinkRow, PageHero, Section } from '@/components/marketing/ui';
import { GATE_SCOPE, GATE_STEPS, guideBySlug } from '@/lib/content/guides';

const GUIDE = guideBySlug('require-the-security-check')!;

export const metadata: Metadata = {
  alternates: { canonical: '/resources/require-the-security-check/' },
  title: GUIDE.metaTitle,
  description: GUIDE.metaDescription,
  ...socialMeta(GUIDE.metaTitle, GUIDE.metaDescription),
};

/**
 * Guide: requiring the security check.
 *
 * Step 3 is the reason this page exists. The scan is started by a person, so
 * requiring its check means a pull request nobody scanned has a required
 * check with no result, and waits. Everything else here is configuration a
 * competent team would work out; that interaction between "someone triggers
 * it" and "your repository requires it" is the one that costs a week.
 *
 * It carries no fictional-example declaration because there is no example on
 * it. Every name on the page is a real product or provider setting, and
 * labelling a GitHub ruleset as fictional would be false.
 */
export default function RequireSecurityCheckPage() {
  return (
    <>
      <PageHero eyebrow="Guide" h1={GUIDE.h1} lead={GUIDE.lead}>
        <Breadcrumbs
          trail={[{ label: 'Resources', href: '/resources' }, { label: GUIDE.label }]}
        />
      </PageHero>

      <Section
        h2="The division of labor"
        lead="Kandryn reports a result. Your repository decides what that result prevents. Keeping those two straight is most of what this page is about."
      >
        <dl className="kv kv-wide" style={{ marginTop: 'var(--space-6)' }}>
          {GATE_SCOPE.map((g) => (
            <Fragment key={g.k}>
              <dt>{g.k}</dt>
              <dd>{g.v}</dd>
            </Fragment>
          ))}
        </dl>
      </Section>

      <Section quiet h2={`${GATE_STEPS.length} steps`}>
        <ol className="steps" style={{ marginTop: 'var(--space-6)' }}>
          {GATE_STEPS.map((s, i) => (
            <li key={s.title} className="steps-row">
              <span className="steps-n" aria-hidden="true">
                {i + 1}
              </span>
              <div>
                <h3 className="h3">{s.title}</h3>
                <p className="body-2" style={{ marginTop: 6 }}>
                  {s.body}
                </p>
                {/* Same two fields as the quickstart, for the same reason:
                    the limitation is what a reader needs before they start,
                    and it is the first thing a longer paragraph buries. */}
                <dl className="step-parts" style={{ marginTop: 'var(--space-4)' }}>
                  <dt>Looks like</dt>
                  <dd>{s.success}</dd>
                  <dt>Worth knowing</dt>
                  <dd>{s.limit}</dd>
                </dl>
              </div>
            </li>
          ))}
        </ol>
      </Section>

      {/* The trap, restated on its own. A reader who skims the five steps and
          takes only this away has still got the valuable part. */}
      <Section h2="The mistake worth repeating">
        <div className="failure">
          <h3 className="h3">A required check that nobody posts blocks everything</h3>
          <p className="body-2" style={{ marginTop: 10 }}>
            Scans are started by a person. A required status check that no scan has posted has no result, and a
            required check with no result is not satisfied, so the pull request waits. This looks like the gate
            working on the first day and like a broken queue on the fifth. Decide who runs the scan, or scope the
            rule to the branches where one is expected, before you make the check required.
          </p>
        </div>
      </Section>

      <Section quiet h2="Where this fits">
        <p className="lead-2">
          The security scan is one of three things a person can ask for on a committed change. None of them runs
          on its own, and a change nobody follows up on has had none of them.
        </p>
        <LinkRow
          links={[
            { label: 'How review and governance works', href: '/platform/review-governance' },
            { label: 'Trust & Security', href: '/trust/' },
            { label: 'Pilot Guide', href: '/resources/pilot-guide' },
          ]}
        />
      </Section>

      <CtaBlock
        h2="Set the gate up on one repository first."
        body="Bring the branch rules you already run and we will go through where the check fits, who should be able to clear a block, and what to do about pull requests nobody scanned."
        primary={{ label: 'Request a walkthrough', href: '/contact?intent=walkthrough&topic=Security%20gate%20setup' }}
        secondary={{ label: 'Discuss a pilot', href: '/contact?intent=pilot' }}
      />
    </>
  );
}
