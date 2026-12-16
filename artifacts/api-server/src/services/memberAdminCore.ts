/**
 * The member rules (TA-7), pure so they can be tested without a database.
 *
 * A workspace always keeps at least one admin: the last one can be neither
 * removed nor made a member. This replaced the older "the owner cannot be
 * removed" rule, which protected one named person rather than the workspace,
 * and which left an owner who had stopped working there impossible to remove.
 */
import type { TeamRole } from "../../../../shared/types/team.js";

export interface MemberRow {
  userId: string;
  role: TeamRole;
}

export type MemberChangeRefusal = "member_not_found" | "last_admin";

/**
 * Why a change to `targetUserId` is refused, or null when it may go ahead.
 * `newRole` null means remove; a role means change to that role.
 */
export function memberChangeRefusal(
  members: readonly MemberRow[],
  targetUserId: string,
  newRole: TeamRole | null,
): MemberChangeRefusal | null {
  const target = members.find((m) => m.userId === targetUserId);
  if (!target) return "member_not_found";
  const losesAdmin = target.role === "admin" && (newRole === null || newRole !== "admin");
  if (!losesAdmin) return null;
  const admins = members.filter((m) => m.role === "admin").length;
  return admins <= 1 ? "last_admin" : null;
}

/**
 * Who holds `teams.owner_user_id` after `removedUserId` leaves. The column is
 * NOT NULL and nothing reads it for access any more; it names who the
 * workspace was set up by. The acting admin takes it, or, when an admin
 * removes themselves, the longest-serving remaining admin. Null means no
 * change is needed.
 */
export function nextOwner(
  ownerUserId: string,
  removedUserId: string,
  actorUserId: string,
  remainingAdminsByJoin: readonly string[],
): string | null {
  if (ownerUserId !== removedUserId) return null;
  if (actorUserId !== removedUserId) return actorUserId;
  return remainingAdminsByJoin[0] ?? null;
}
