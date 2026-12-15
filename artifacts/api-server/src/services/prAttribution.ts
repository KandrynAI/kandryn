/**
 * Who asked for a change, as a line in the pull request Kandryn opens (TA-3).
 * Pure. A display name only: never an email address, never a user id.
 */

export interface NamedUser {
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
}

const NAME_CAP = 80;

function clean(v: string | null | undefined): string {
  // One line, no markup a PR body would render, nothing that reads as an address.
  const s = (v ?? "").replace(/[\r\n\t]+/g, " ").replace(/[<>[\]()`*_#|\\]/g, "").replace(/\s+/g, " ").trim();
  return s.includes("@") ? "" : s;
}

/** The person's display name, or null when they have none we may show. */
export function displayNameOf(user: NamedUser | null | undefined): string | null {
  if (!user) return null;
  const full = clean([user.firstName, user.lastName].filter(Boolean).join(" "));
  const name = full || clean(user.username);
  if (!name) return null;
  return name.length > NAME_CAP ? name.slice(0, NAME_CAP).trimEnd() : name;
}

/** The pull request body: what made it, then who asked, when we know a name. */
export function pullRequestBody(lead: string, commitHash: string, requester: string | null): string {
  return [lead, requester ? `Requested by ${requester}.` : null, `Commit: ${commitHash}`]
    .filter((l): l is string => l != null)
    .join("\n\n");
}
