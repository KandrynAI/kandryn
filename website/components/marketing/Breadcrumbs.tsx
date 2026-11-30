import Link from 'next/link';
import { SITE } from '@/lib/site';

export interface Crumb {
  label: string;
  /** Omitted on the last crumb, which is the page you are on. */
  href?: string;
}

/**
 * Breadcrumbs, plus the structured data that goes with them.
 *
 * Both come from one array so the trail a reader sees and the trail a search
 * engine reads cannot disagree. The current page is rendered as plain text
 * with aria-current rather than as a link to itself: a link that goes
 * nowhere is a link a screen reader still announces as one.
 */
export default function Breadcrumbs({ trail }: { trail: Crumb[] }) {
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: trail.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.label,
      ...(c.href ? { item: `https://${SITE.domain}${c.href}` } : {}),
    })),
  };

  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <ol>
        {trail.map((c, i) => (
          <li key={c.label}>
            {c.href ? <Link href={c.href}>{c.label}</Link> : <span aria-current="page">{c.label}</span>}
            {i < trail.length - 1 && (
              <span className="crumbs-sep" aria-hidden="true">
                /
              </span>
            )}
          </li>
        ))}
      </ol>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(ld) }} />
    </nav>
  );
}
