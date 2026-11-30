import type { Metadata } from 'next';
import { PageHero, Section, LinkRow } from '@/components/marketing/ui';
import { QUICKSTART } from '@/lib/site';

export const metadata: Metadata = {
  alternates: { canonical: '/resources/quickstart/' },
  title: 'Quickstart',
  description:
    'Connect one tracker project and one repository, then run a first work item. Six steps, with what success looks like at each one.',
};

/**
 * Quickstart, as its own route.
 *
 * It used to be a section of /resources reached by an anchor, which made it
 * unlinkable from a menu without pointing at the middle of another page.
 * The steps are the same verified ones, read from the same array; /resources
 * now links forward and keeps the old anchor working.
 */
export default function QuickstartPage() {
  return (
    <>
      <PageHero
        eyebrow="Quickstart"
        h1="Set up one project and review your first change."
        lead="Use a scoped item in a tracker project and repository you are authorized to connect. About fifteen minutes of setup, and one real work item. The times below are how long each step takes, not how long a run takes."
      />

      <Section h2="Six steps">
        <ol className="steps" style={{ marginTop: 'var(--space-6)' }}>
          {QUICKSTART.map((q) => (
            <li key={q.n} className="steps-row">
              <span className="steps-n" aria-hidden="true">{q.n}</span>
              <div>
                <h3 className="h3">{q.title}</h3>
                <p className="body-2" style={{ marginTop: 6 }}>{q.body}</p>
                {/* Success and the limitation are separate fields, not a
                    longer paragraph. The limitation is the one a reader needs
                    before they start, and it is the first thing a paragraph
                    buries. */}
                <dl className="step-parts" style={{ marginTop: 'var(--space-4)' }}>
                  <dt>Looks like</dt>
                  <dd>{q.success}</dd>
                  <dt>Worth knowing</dt>
                  <dd>{q.limit}</dd>
                </dl>
              </div>
              <span className="steps-time">{q.time}</span>
            </li>
          ))}
        </ol>
        <LinkRow
          links={[
            { label: 'What you can connect', href: '/integrations' },
            { label: 'Plan a pilot', href: '/resources/pilot-guide' },
          ]}
        />
      </Section>
    </>
  );
}
