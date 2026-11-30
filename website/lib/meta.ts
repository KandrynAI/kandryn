import type { Metadata } from 'next';

/**
 * Per-page social metadata.
 *
 * Next does not merge `openGraph` with the parent's: a page that sets its own
 * object replaces it whole. Two pages did, and silently lost the share image,
 * the site name and the url that the root layout and the file-convention
 * opengraph-image supply. On a site whose industry and use-case pages are the
 * ones most likely to be pasted into a channel, that is ten of the twenty-
 * eight routes sharing nothing but a bare title.
 *
 * Calling this instead of writing the object by hand is what stops it
 * happening again. The image is a relative path resolved against
 * `metadataBase` in the root layout.
 */
export function socialMeta(title: string, description: string): Pick<Metadata, 'openGraph' | 'twitter'> {
  const full = `${title} | Kandryn`;
  return {
    openGraph: {
      type: 'website',
      siteName: 'Kandryn',
      title: full,
      description,
      images: ['/opengraph-image.png'],
    },
    twitter: {
      card: 'summary_large_image',
      title: full,
      description,
      images: ['/opengraph-image.png'],
    },
  };
}
