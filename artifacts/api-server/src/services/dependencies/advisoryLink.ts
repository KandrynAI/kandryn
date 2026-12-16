/**
 * The outside link for an advisory (SD-1c). Pure.
 *
 * Built ONLY from the advisory id, against this fixed list of hosts. A URL
 * inside the vulnerability data (its references) is never used: the data is
 * untrusted, and a link from it could point anywhere.
 */
export const ADVISORY_LINK_HOSTS = ["github.com", "osv.dev"] as const;

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,80}$/;

export function advisoryLink(advisoryId: string): string | null {
  if (!ID.test(advisoryId)) return null;
  const id = encodeURIComponent(advisoryId);
  return advisoryId.startsWith("GHSA-")
    ? `https://github.com/advisories/${id}`
    : `https://osv.dev/vulnerability/${id}`;
}
