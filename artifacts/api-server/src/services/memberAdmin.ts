/**
 * Changing a member's role and removing a member (TA-7).
 *
 * Both run in one transaction that locks every membership row of the
 * workspace, so two admins demoting each other at the same moment cannot both
 * succeed and leave the workspace with none: the second waits, re-reads, and
 * is refused as the last admin.
 *
 * Removal also releases what the person held in this workspace:
 *  - open invitations they sent, and open invitations addressed to them (a
 *    leftover invite would let them walk straight back in);
 *  - their stale action claims on the workspace's runs. A claim that is still
 *    fresh is a request of theirs that may be writing right now (a commit, a
 *    regeneration); deleting it would let a second one start beside it, so it
 *    ends when that request ends or at its stale limit, as for anyone.
 * Access itself needs nothing: every request re-reads `team_members`, so the
 * person loses every project of this workspace on their next request.
 */
import { and, asc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import {
  db,
  projectsTable,
  runActionClaimsTable,
  runsTable,
  teamInvitesTable,
  teamMembersTable,
  teamsTable,
} from "@workspace/db";
import type { TeamRole } from "../../../../shared/types/team.js";
import { memberChangeRefusal, nextOwner, type MemberChangeRefusal } from "./memberAdminCore.js";
import { CLAIM_STALE_MS, RUN_ACTIONS } from "./runClaims.js";
import { normalizeEmail } from "./inviteCore.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function lockMembers(tx: Tx, teamId: number) {
  return tx
    .select({ userId: teamMembersTable.userId, role: teamMembersTable.role, joinedAt: teamMembersTable.joinedAt })
    .from(teamMembersTable)
    .where(eq(teamMembersTable.teamId, teamId))
    .orderBy(asc(teamMembersTable.joinedAt), asc(teamMembersTable.id))
    .for("update");
}

export type MemberChange = { ok: true } | { ok: false; code: MemberChangeRefusal };

export async function changeMemberRole(teamId: number, targetUserId: string, role: TeamRole): Promise<MemberChange> {
  return db.transaction(async (tx) => {
    const members = await lockMembers(tx, teamId);
    const refusal = memberChangeRefusal(members, targetUserId, role);
    if (refusal) return { ok: false, code: refusal } as const;
    await tx
      .update(teamMembersTable)
      .set({ role })
      .where(and(eq(teamMembersTable.teamId, teamId), eq(teamMembersTable.userId, targetUserId)));
    return { ok: true } as const;
  });
}

export type MemberRemoval =
  | { ok: true; invitesReleased: number; claimsReleased: number; ownerChanged: boolean }
  | { ok: false; code: MemberChangeRefusal };

/**
 * `targetEmails` are the person's verified addresses, looked up by the caller
 * before the transaction (a network call must not hold row locks). Empty when
 * the lookup failed; the invitations they sent are still released.
 */
export async function removeWorkspaceMember(
  teamId: number,
  targetUserId: string,
  actorUserId: string,
  targetEmails: readonly string[],
  now: Date = new Date(),
): Promise<MemberRemoval> {
  return db.transaction(async (tx) => {
    const members = await lockMembers(tx, teamId);
    const refusal = memberChangeRefusal(members, targetUserId, null);
    if (refusal) return { ok: false, code: refusal } as const;

    await tx
      .delete(teamMembersTable)
      .where(and(eq(teamMembersTable.teamId, teamId), eq(teamMembersTable.userId, targetUserId)));

    const [team] = await tx
      .select({ ownerUserId: teamsTable.ownerUserId })
      .from(teamsTable)
      .where(eq(teamsTable.id, teamId))
      .for("update");
    const remainingAdmins = members.filter((m) => m.role === "admin" && m.userId !== targetUserId).map((m) => m.userId);
    const owner = team ? nextOwner(team.ownerUserId, targetUserId, actorUserId, remainingAdmins) : null;
    if (owner) await tx.update(teamsTable).set({ ownerUserId: owner }).where(eq(teamsTable.id, teamId));

    const emails = targetEmails.map(normalizeEmail);
    const released = await tx
      .delete(teamInvitesTable)
      .where(
        and(
          eq(teamInvitesTable.teamId, teamId),
          isNull(teamInvitesTable.acceptedAt),
          emails.length > 0
            ? or(eq(teamInvitesTable.invitedBy, targetUserId), inArray(sql`lower(${teamInvitesTable.email})`, emails))
            : eq(teamInvitesTable.invitedBy, targetUserId),
        ),
      )
      .returning({ id: teamInvitesTable.id });

    // Stale claims only; see the header. One condition per action, because
    // each action has its own stale limit.
    const workspaceRuns = tx
      .select({ id: runsTable.id })
      .from(runsTable)
      .innerJoin(projectsTable, eq(runsTable.projectId, projectsTable.id))
      .where(eq(projectsTable.teamId, teamId));
    const claims = await tx
      .delete(runActionClaimsTable)
      .where(
        and(
          eq(runActionClaimsTable.userId, targetUserId),
          inArray(runActionClaimsTable.runId, workspaceRuns),
          or(
            ...RUN_ACTIONS.map((a) =>
              and(
                eq(runActionClaimsTable.action, a),
                lt(runActionClaimsTable.claimedAt, new Date(now.getTime() - CLAIM_STALE_MS[a])),
              ),
            ),
          ),
        ),
      )
      .returning({ id: runActionClaimsTable.id });

    return { ok: true, invitesReleased: released.length, claimsReleased: claims.length, ownerChanged: owner != null } as const;
  });
}
