import type { Metadata } from 'next';
import ContactPageView from './ContactPageView';

export const metadata: Metadata = {
  alternates: { canonical: '/contact/' },
  title: 'Request a walkthrough or discuss a pilot',
  description:
    'Choose your industry or describe a request your team is considering. A walkthrough needs nothing prepared; a pilot runs on one of your own work items.',
};

/**
 * The one contact route.
 *
 * /pilot was a second page with a second heading around the same form. It is
 * now a redirect: the intent comes from ?intent= or from the radio in the
 * form, and the heading follows the intent rather than the URL.
 *
 * The page is a thin server component so the metadata stays static; the
 * headline swap lives in the client component beside it.
 */
export default function ContactPage() {
  return <ContactPageView />;
}
