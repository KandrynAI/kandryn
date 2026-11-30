import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHero, Section } from '@/components/marketing/ui';
import { GUIDES } from '@/lib/content/guides';

export const metadata: Metadata = {
  alternates: { canonical: '/resources/' },
  title: 'Resources',
  description:
    'Learn the workflow with a guided lesson, look up setup requirements, prepare a pilot, or read what has shipped.',
};

/**
 * Resources is now an overview, not a two-section page.
 *
 * Quickstart and the changelog used to live here behind anchors, which meant
 * a menu could only reach them by pointing into the middle of another page.
 * They are their own routes now. The two ids stay on this page and link
 * forward, so an inbound /resources#quickstart still lands somewhere that
 * takes the reader where they meant to go.
 *
 * The guide cards below are a separate section rather than three more entries
 * in PATHS, because PATHS answers "where do I start" and a guide answers one
 * specific question. Eight cards in one list answers neither.
 *
 * Every card is a real link. An earlier version of this page carried twelve
 * cards whose "Read" cue was plain text with nothing behind it, each with an
 * invented reading time, for writing that did not exist. The counts here are
 * read from the guides' own arrays, so a card cannot come to disagree with the
 * page it points at.
 */
const PATHS = [
  {
    id: 'learn',
    kicker: 'Learn',
    label: 'Kandryn University',
    href: '/university',
    body: 'Three short lessons that follow one business change from the rule behind it to a proposed implementation. Each has an exercise and a sample answer, and none of them needs an account.',
  },
  {
    id: 'quickstart',
    kicker: 'Configure',
    label: 'Quickstart',
    href: '/resources/quickstart',
    body: 'Connect one tracker project and one repository, then run a first work item. Six steps, with what success looks like at each one and the limitation that applies.',
  },
  {
    id: 'evaluate',
    kicker: 'Evaluate',
    label: 'Pilot Guide',
    href: '/resources/pilot-guide',
    body: 'What makes a work item worth piloting, who needs to be in the room, and how to score the result so both teams are measuring the same thing.',
  },
  {
    id: 'faq',
    kicker: 'Evaluate',
    label: 'Frequently Asked Questions',
    href: '/faq',
    body: 'Context, review, security and commercial questions, answered as far as the product actually goes.',
  },
  {
    id: 'changelog',
    kicker: 'Updates',
    label: 'Changelog',
    href: '/resources/changelog',
    body: 'What has shipped, with dates. Released improvements to project context, software delivery, review and integrations.',
  },
];

export default function ResourcesPage() {
  return (
    <>
      <PageHero
        eyebrow="Resources"
        h1="Learn the workflow. Evaluate it on your own work."
        lead="Start with a guided lesson, look up setup requirements, or prepare a pilot for your team."
      />

      <Section h2="Where to start">
        <ul className="cols-2" style={{ marginTop: 'var(--space-2)' }}>
          {PATHS.map((p) => (
            <li key={p.id} id={p.id} style={{ scrollMarginTop: 96 }}>
              <Link href={p.href} className="card-link">
                <span className="eyebrow" style={{ display: 'block' }}>{p.kicker}</span>
                <span className="h3" style={{ display: 'block', marginTop: 10 }}>{p.label}</span>
                <span className="body-2" style={{ display: 'block', marginTop: 8 }}>{p.body}</span>
                <span className="card-link-cue" style={{ display: 'block', marginTop: 14 }}>
                  Open &rarr;
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>

      <Section
        quiet
        h2="Guides"
        lead="One question each, answered as far as the product goes. Written for the person who will run the work item, not for the person deciding whether to buy."
      >
        <ul className="cols-3" style={{ marginTop: 'var(--space-5)' }}>
          {GUIDES.map((g) => (
            <li key={g.slug}>
              <Link href={`/resources/${g.slug}`} className="card-link">
                <span className="eyebrow" style={{ display: 'block' }}>{g.kicker}</span>
                <span className="h3" style={{ display: 'block', marginTop: 10 }}>{g.label}</span>
                <span className="body-2" style={{ display: 'block', marginTop: 8 }}>{g.card}</span>
                <span className="card-link-cue" style={{ display: 'block', marginTop: 14 }}>
                  {g.count} {g.countLabel} &middot; Read &rarr;
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
