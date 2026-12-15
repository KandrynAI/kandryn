/**
 * The rules for accepting a workspace invite. Pure: no database, no network.
 *
 * An invite link is a credential: whoever holds the token could join. So the
 * token alone is not enough. The signed-in person must also hold a VERIFIED
 * email address equal to the one the invite was sent to, compared without
 * regard to case, and an invite is used once. The token never appears in a log
 * line, an error message or an audit row.
 */

export type InviteRefusalCode =
  | "invite_not_found"
  | "invite_used"
  | "invite_expired"
  | "invite_email_unverified"
  | "invite_email_mismatch"
  | "invite_already_member";

export type InviteStatus = "pending" | "accepted" | "expired";

export interface InviteFacts {
  email: string;
  expiresAt: Date | string;
  acceptedAt: Date | string | null;
}

/** Trimmed and lower-cased, so "Ana@Example.com " and "ana@example.com" are one address. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function inviteStatus(invite: InviteFacts, now: Date): InviteStatus {
  if (invite.acceptedAt) return "accepted";
  return new Date(invite.expiresAt).getTime() <= now.getTime() ? "expired" : "pending";
}

/**
 * What a signed-out visitor holding an invite link may be told: the name of
 * the workspace, and only while the invite is open. A link that is unknown,
 * used or expired gives null, the same for all three, so the landing page
 * reveals nothing about a workspace behind a dead link. Never the email, the
 * role, the inviter or anything else on the row.
 */
export function invitePreview(
  row: { invite: InviteFacts; teamName: string } | null,
  now: Date,
): { teamName: string } | null {
  if (!row) return null;
  if (inviteStatus(row.invite, now) !== "pending") return null;
  return { teamName: row.teamName };
}

export function emailMatches(inviteEmail: string, verifiedEmails: readonly string[]): boolean {
  const want = normalizeEmail(inviteEmail);
  return verifiedEmails.some((e) => normalizeEmail(e) === want);
}

/**
 * Why this person may not accept this invite, or null when they may.
 *
 * Order matters only for what the person is told: a used or expired invite is
 * reported as such before the email check, because "ask for a new invite" is
 * the right advice for both, whoever is signed in.
 */
export function acceptRefusal(
  invite: InviteFacts | null | undefined,
  verifiedEmails: readonly string[],
  now: Date,
): InviteRefusalCode | null {
  if (!invite) return "invite_not_found";
  const status = inviteStatus(invite, now);
  if (status === "accepted") return "invite_used";
  if (status === "expired") return "invite_expired";
  if (verifiedEmails.length === 0) return "invite_email_unverified";
  if (!emailMatches(invite.email, verifiedEmails)) return "invite_email_mismatch";
  return null;
}

/** The HTTP status each refusal is answered with. */
export const INVITE_REFUSAL_STATUS: Record<InviteRefusalCode, number> = {
  invite_not_found: 404,
  invite_used: 409,
  invite_expired: 410,
  invite_email_unverified: 403,
  invite_email_mismatch: 403,
  invite_already_member: 409,
};

/** Seven days, as the invite email says. */
export const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;

/** The accept link an invitee opens. Built in one place so every sender agrees. */
export function inviteUrl(appBaseUrl: string, token: string): string {
  return `${appBaseUrl.replace(/\/+$/, "")}/invite?token=${encodeURIComponent(token)}`;
}
