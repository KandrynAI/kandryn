/**
 * How the member list reads (TA-7). People are shown by display name only,
 * never by user id; the id is only the handle the change and remove calls
 * take. Kept out of the .tsx so it can be tested.
 */
export interface MemberView {
  displayName: string;
  isYou: boolean;
  role: "admin" | "member";
  lastAdmin: boolean;
  capabilities?: { changeRole?: boolean; remove?: boolean };
}

export function memberLabel(m: MemberView): string {
  return m.isYou ? `${m.displayName} (you)` : m.displayName;
}

/** Two letters from the name, for the round badge. */
export function memberInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

/** Anything missing means not allowed, as for every other capability. */
export function memberActions(m: MemberView): { changeRole: boolean; remove: boolean } {
  return { changeRole: m.capabilities?.changeRole === true, remove: m.capabilities?.remove === true };
}

/** Why an admin sees no controls on a row, or null. */
export function memberNote(m: MemberView, viewerIsAdmin: boolean): string | null {
  return viewerIsAdmin && m.lastAdmin ? "The last admin. Make another member an admin before changing this." : null;
}

export function removeMemberText(m: MemberView): { title: string; body: string } {
  if (m.isYou) {
    return {
      title: "Leave this workspace?",
      body: "You lose access to its projects at once. Projects you created stay with the workspace.",
    };
  }
  return {
    title: `Remove ${m.displayName}?`,
    body:
      "They lose access to this workspace's projects at once. Projects they created stay with the workspace, their history stays under their name, their scheduled runs are held, and invitations they sent are cancelled.",
  };
}
