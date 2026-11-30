import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHero, Section } from '@/components/marketing/ui';
import { USE_CASES } from '@/lib/content/useCases';

export const metadata: Metadata = {
  alternates: { canonical: '/use-cases/' },
  title: 'Use cases',
  description:
    'Start with the change your team needs to make. Four tasks, each with the request, the rule behind it, and a result your team can evaluate.',
};

/**
 * The use-case overview.
 *
 * It answers one question, "what work can I evaluate", so each card leads
 * with the decision rather than the feature. The worked example on each card
 * is the one the detail page expands; the numbers come from the shared
 * fixtures, so a card and its page cannot disagree.
 */

/** The decision each use case helps a team make, in one line. */
const DECISION: Record<string, string> = {
  'implement-a-business-rule': 'Which cases does the policy actually cover?',
  'change-an-operational-report': 'Which dates and statuses belong in the measure?',
  'update-a-workflow': 'Whose turn is it after this status change?',
  'review-against-requirements': 'Does this proposal match the rule it came from?',
};

export default function UseCasesOverviewPage() {
  return (
    <>
      <PageHero
        eyebrow="Use cases"
        h1="Start with the change your team needs to make."
        lead="Choose the task in front of you. Each one shows the request, the business context that affects it, and a result your team can evaluate. The examples are fictional operating rules, written so the correct answer is not a matter of opinion."
      />

      <Section>
        <ul className="cols-2" style={{ marginTop: 'var(--space-2)' }}>
          {USE_CASES.map((u) => (
            <li key={u.slug}>
              <Link href={`/use-cases/${u.slug}`} className="card-link">
                <span className="eyebrow" style={{ display: 'block' }}>
                  {DECISION[u.slug]}
                </span>
                <span className="h3" style={{ display: 'block', marginTop: 10 }}>
                  {u.label}
                </span>
                <span className="body-2" style={{ display: 'block', marginTop: 8 }}>
                  {u.lead}
                </span>
                <span className="card-link-cue" style={{ display: 'block', marginTop: 14 }}>
                  Read the example &rarr;
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
