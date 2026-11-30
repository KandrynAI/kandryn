'use client';

import { useState } from 'react';
import ContactView, { type Intent } from '@/components/ContactView';
import { LinkRow } from '@/components/marketing/ui';

/**
 * One contact page, two asks.
 *
 * /pilot used to be a second route with a second copy of the form. The form
 * was always the same component, so the only real difference was the heading
 * and the preparation list, and keeping two routes meant two places for a
 * CTA to point and two chances for them to drift. The intent now comes from
 * ?intent= or from the radio, and the heading follows it.
 *
 * The headline is swapped on the client, so the exported HTML carries the
 * walkthrough copy and a visitor with no JavaScript gets a page that is
 * correct for the commoner of the two asks rather than one that is blank.
 */
const COPY: Record<Intent, { eyebrow: string; h1: string; lead: string; facts: [string, string][] }> = {
  walkthrough: {
    eyebrow: 'Walkthrough',
    h1: 'See Kandryn work through a business change.',
    lead: 'Choose your industry or describe a request your team is considering. We will use a sample change to show how business context shapes the proposal and what your reviewers can inspect.',
    facts: [
      ['Typical reply', 'Within one business day, with a time and a short checklist.'],
      ['To prepare', 'Nothing at all. A walkthrough needs no credentials, no repository and no project.'],
      ['What you will see', 'The context a run assembles, the change it proposes, and what a reviewer inspects before deciding.'],
      ['If you would rather bring your own work item', 'Switch the choice below to a pilot, or read the pilot guide first.'],
    ],
  },
  pilot: {
    eyebrow: 'Pilot',
    h1: 'Discuss a pilot on your work item.',
    lead: 'Bring a scoped request, its source rule, and an example of the expected result. We will discuss project setup and how your team wants to evaluate the outcome.',
    facts: [
      ['Typical reply', 'Within one business day, with a time and a short checklist.'],
      ['To prepare', 'One tracker project, one repository, credentials for both, and model access. The pilot guide lists them in full.'],
      ['What you will judge', 'The context Kandryn identified, the change it proposed, and the effort it took your team to reach a decision.'],
      ['Not ready for that yet', 'Switch the choice below to a walkthrough. It needs nothing prepared.'],
    ],
  },
};

export default function ContactPageView() {
  const [intent, setIntent] = useState<Intent>('walkthrough');
  const copy = COPY[intent];

  return (
    <>
      <header className="sec" style={{ background: 'var(--color-bg)', borderBottom: '1px solid var(--color-divider)' }}>
        <div className="container">
          <div className="eyebrow">{copy.eyebrow}</div>
          <h1
            style={{
              fontSize: 'clamp(32px, 4.2vw, 52px)',
              fontWeight: 700,
              lineHeight: 1.08,
              letterSpacing: '-0.025em',
              maxWidth: '18ch',
            }}
          >
            {copy.h1}
          </h1>
          <p className="lead-2" style={{ marginTop: 20 }}>
            {copy.lead}
          </p>
        </div>
      </header>

      <section className="sec">
        <div className="container">
          <div className="contact-split">
            <div>
              <div className="rows">
                {copy.facts.map(([lead, body]) => (
                  <p key={lead} className="body-2">
                    <strong style={{ fontWeight: 700, color: 'var(--color-text)' }}>{lead}.</strong> {body}
                  </p>
                ))}
              </div>
              <LinkRow
                links={[
                  { label: 'Explore your industry', href: '/industries' },
                  { label: 'Read the pilot guide', href: '/resources/pilot-guide' },
                ]}
              />
            </div>
            <ContactView onIntentChange={setIntent} />
          </div>
        </div>
      </section>
    </>
  );
}
