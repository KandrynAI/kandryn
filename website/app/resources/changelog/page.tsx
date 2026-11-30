import type { Metadata } from 'next';
import { PageHero, Section } from '@/components/marketing/ui';
import { CHANGELOG } from '@/lib/site';

export const metadata: Metadata = {
  alternates: { canonical: '/resources/changelog/' },
  title: 'Changelog',
  description: 'Released improvements to project context, software delivery, review and integrations, with dates.',
};

/** A stable anchor per entry, so a release can be linked to directly. */
function anchorFor(date: string, title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
    .slice(0, 48);
  return `${date}-${slug}`;
}

export default function ChangelogPage() {
  return (
    <>
      <PageHero
        eyebrow="Changelog"
        h1="What shipped in Kandryn."
        lead="Released improvements to project context, software delivery, review and integrations. Dates are the dates the work shipped."
      />

      <Section>
        <ol className="changelog">
          {CHANGELOG.map((c) => {
            const id = anchorFor(c.date, c.title);
            return (
              <li key={id} id={id} className="changelog-row">
                <time className="changelog-date" dateTime={c.date}>
                  {c.date}
                </time>
                <div>
                  <h2 className="h3">
                    <a href={`#${id}`} className="changelog-link">
                      {c.title}
                    </a>
                  </h2>
                  <p className="body-2" style={{ marginTop: 6 }}>{c.body}</p>
                </div>
              </li>
            );
          })}
        </ol>
      </Section>
    </>
  );
}
