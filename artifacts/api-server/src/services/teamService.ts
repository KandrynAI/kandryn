import crypto from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import {
  db,
  teamsTable,
  teamMembersTable,
  teamInvitesTable,
  teamIntegrationsTable,
  type Team,
} from "@workspace/db";
import { PLAN_LIMITS, type TeamPlan, type TeamRole } from "../../../../shared/types/team.js";
import { encryptSecret, decryptSecret } from "./configCrypto.js";
import {
  acceptRefusal,
  inviteStatus,
  normalizeEmail,
  emailMatches,
  INVITE_TTL_MS,
  invitePreview,
  type InviteRefusalCode,
  type InviteStatus,
} from "./inviteCore.js";
import { newWorkspaceEdition } from "./edition.js";

export class TeamError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
    this.name = "TeamError";
  }
}

/**
 * The user's active workspace: the one they joined MOST RECENTLY, with the
 * team row.
 *
 * It was the earliest joined, which meant a person who accepted an invite kept
 * seeing whichever workspace they had before (often an empty one the old
 * sign-up flow made for them), with no way to reach the one they had just
 * joined. There is no switcher yet, so the most recent join is the best
 * statement of intent there is: nobody can create a workspace once they belong
 * to one (create and bootstrap both refuse), so every later membership came
 * from an invite they chose to accept. `id` breaks a tie in `joined_at`, so the
 * answer is stable. Since TA-8 a choice made in the workspace switcher counts
 * too (team_members.selected_at, 0068).
 */
export async function getTeamForUser(
  userId: string,
): Promise<{ team: Team; role: TeamRole } | null> {
  const [row] = await db
    .select({ team: teamsTable, role: teamMembersTable.role })
    .from(teamMembersTable)
    .innerJoin(teamsTable, eq(teamMembersTable.teamId, teamsTable.id))
    .where(eq(teamMembersTable.userId, userId))
    .orderBy(desc(ACTIVE_ORDER), desc(teamMembersTable.id))
    .limit(1);
  return row ? { team: row.team, role: row.role } : null;
}

/**
 * The order that picks the active workspace (TA-8): the latest of when the
 * person last chose it in the switcher and when they joined it. Joining still
 * lands a person in the new workspace, and a later choice wins over an earlier
 * join. Stored on the membership row, so it survives sign-out.
 */
const ACTIVE_ORDER = sql`COALESCE(${teamMembersTable.selectedAt}, ${teamMembersTable.joinedAt})`;

/** Every workspace a person belongs to, active first, for the switcher (TA-8). Names and roles only. */
export async function listWorkspacesForUser(
  userId: string,
): Promise<Array<{ id: number; name: string; role: TeamRole; active: boolean }>> {
  const rows = await db
    .select({ id: teamsTable.id, name: teamsTable.name, role: teamMembersTable.role })
    .from(teamMembersTable)
    .innerJoin(teamsTable, eq(teamMembersTable.teamId, teamsTable.id))
    .where(eq(teamMembersTable.userId, userId))
    .orderBy(desc(ACTIVE_ORDER), desc(teamMembersTable.id));
  return rows.map((r, i) => ({ id: r.id, name: r.name, role: r.role, active: i === 0 }));
}

/**
 * Make a workspace the person's active one (TA-8). Only their own membership
 * row is touched; false when they are not a member, and nothing changes.
 * Switching carries nothing across: what a request reads follows the active
 * workspace, and every project, run and credential stays in its own.
 */
export async function selectWorkspace(userId: string, teamId: number): Promise<boolean> {
  const updated = await db
    .update(teamMembersTable)
    .set({ selectedAt: new Date() })
    .where(and(eq(teamMembersTable.userId, userId), eq(teamMembersTable.teamId, teamId)))
    .returning({ id: teamMembersTable.id });
  return updated.length > 0;
}

export async function getUserRole(userId: string, teamId: number): Promise<TeamRole | null> {
  const [member] = await db
    .select({ role: teamMembersTable.role })
    .from(teamMembersTable)
    .where(and(eq(teamMembersTable.userId, userId), eq(teamMembersTable.teamId, teamId)));
  return member?.role ?? null;
}

/** Create a team and make the user its admin. */
export async function createTeam(userId: string, name: string): Promise<Team> {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || null;
  const [team] = await db
    .insert(teamsTable)
    .values({ name, slug, ownerUserId: userId, plan: "free", edition: newWorkspaceEdition() })
    .returning();
  await db.insert(teamMembersTable).values({ teamId: team.id, userId, role: "admin" });
  return team;
}

/**
 * Idempotently ensure the user has a team, and return it.
 *
 * Called at the moment a project is created — not on every request, and not
 * during onboarding, where `GET /teams/me` returning `{team: null}` is what
 * sends a brand-new user to /setup. The guarantee is narrower and enough: by
 * the time a project exists, its owner is the admin of a team, so every
 * resource-level admin check has someone to resolve to.
 *
 * Race-safe. The check-then-create was previously two statements, so two
 * concurrent first-project creates by the same user would both observe "no
 * team" and create two. The advisory lock serialises them per user, and the
 * re-check inside the lock is what actually prevents the duplicate — the lock
 * alone would not. A transaction-scoped lock is released on commit or
 * rollback, so a failure here cannot strand it.
 */
export async function ensureUserHasTeam(userId: string, displayName?: string): Promise<Team> {
  const existing = await getTeamForUser(userId);
  if (existing) return existing.team;

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
    const [row] = await tx
      .select({ team: teamsTable })
      .from(teamMembersTable)
      .innerJoin(teamsTable, eq(teamMembersTable.teamId, teamsTable.id))
      .where(eq(teamMembersTable.userId, userId))
      .orderBy(desc(ACTIVE_ORDER), desc(teamMembersTable.id))
      .limit(1);
    if (row) return row.team;

    const name = displayName ?? `Team ${userId.slice(-6)}`;
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || null;
    const [team] = await tx
      .insert(teamsTable)
      // allowPersonalCredentials is stated rather than left to the column
      // default (0053): this insert is the only place a workspace is born, and
      // the whole run #42 failure was a new workspace taking a default that
      // made the resolver ignore its users' own credentials. Stated here, a
      // future change to the column default cannot silently change it back.
      .values({ name, slug, ownerUserId: userId, plan: "free", allowPersonalCredentials: true, edition: newWorkspaceEdition() })
      .returning();
    await tx.insert(teamMembersTable).values({ teamId: team.id, userId, role: "admin" });
    return team;
  });
}

export async function createInvite(
  teamId: number,
  invitedBy: string,
  email: string,
  role: TeamRole,
) {
  const [team] = await db.select().from(teamsTable).where(eq(teamsTable.id, teamId));
  if (!team) throw new TeamError("Team not found.", 404);

  const members = await db.select().from(teamMembersTable).where(eq(teamMembersTable.teamId, teamId));
  const limits = PLAN_LIMITS[team.plan as TeamPlan];
  const adminCount = members.filter((m) => m.role === "admin").length;
  const memberCount = members.filter((m) => m.role === "member").length;
  if (role === "admin" && adminCount >= limits.admins) throw new TeamError("Admin limit reached for this plan.", 409);
  if (role === "member" && memberCount >= limits.members) throw new TeamError("Member limit reached for this plan.", 409);

  // The unique key is (team_id, email) as typed, so "Ana@x.com" and
  // "ana@x.com" would be two invites to one person. Checked here, without
  // regard to case, and new invites are stored normalised.
  const normalized = normalizeEmail(email);
  const [dup] = await db
    .select({ id: teamInvitesTable.id })
    .from(teamInvitesTable)
    .where(and(eq(teamInvitesTable.teamId, teamId), sql`lower(${teamInvitesTable.email}) = ${normalized}`))
    .limit(1);
  if (dup) throw new TeamError("This email has already been invited. Resend the invite from the list instead.", 409);

  const token = newInviteToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
  try {
    const [invite] = await db
      .insert(teamInvitesTable)
      .values({ teamId, invitedBy, email: normalized, role, token, expiresAt })
      .returning();
    return invite;
  } catch (err) {
    const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (code === "23505") throw new TeamError("This email has already been invited.", 409);
    throw err;
  }
}

function newInviteToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

/** A refusal to accept an invite. `code` keys the wording in failureCopy. */
export class InviteRefusal extends Error {
  constructor(public code: InviteRefusalCode) {
    super(code);
    this.name = "InviteRefusal";
  }
}

/**
 * Accept an invite, by its token (the emailed link) or by its id (an invite
 * shown to a signed-in person because it was sent to their verified email).
 *
 * Either way the verified-email check is the same, and acceptance is single
 * use: the invite row is locked, re-checked and claimed with a conditional
 * UPDATE inside one transaction, so two concurrent accepts give one membership.
 */
export async function acceptInvite(
  ref: { token: string } | { id: number },
  userId: string,
  verifiedEmails: readonly string[],
  now: Date = new Date(),
): Promise<{ teamId: number; role: TeamRole; teamName: string }> {
  return db.transaction(async (tx) => {
    const where = "token" in ref ? eq(teamInvitesTable.token, ref.token) : eq(teamInvitesTable.id, ref.id);
    const [invite] = await tx.select().from(teamInvitesTable).where(where).for("update");

    const refusal = acceptRefusal(invite ?? null, verifiedEmails, now);
    if (refusal || !invite) throw new InviteRefusal(refusal ?? "invite_not_found");

    const [existing] = await tx
      .select({ id: teamMembersTable.id })
      .from(teamMembersTable)
      .where(and(eq(teamMembersTable.teamId, invite.teamId), eq(teamMembersTable.userId, userId)));
    if (existing) throw new InviteRefusal("invite_already_member");

    const [claimed] = await tx
      .update(teamInvitesTable)
      .set({ acceptedAt: now })
      .where(and(eq(teamInvitesTable.id, invite.id), isNull(teamInvitesTable.acceptedAt)))
      .returning({ id: teamInvitesTable.id });
    if (!claimed) throw new InviteRefusal("invite_used");

    await tx.insert(teamMembersTable).values({ teamId: invite.teamId, userId, role: invite.role });
    const [team] = await tx.select({ name: teamsTable.name }).from(teamsTable).where(eq(teamsTable.id, invite.teamId));
    return { teamId: invite.teamId, role: invite.role, teamName: team?.name ?? "" };
  });
}

/** What the accept page may show about an invite whose token it holds. Never the token or the email. */
export async function lookupInvite(
  token: string,
  verifiedEmailList: readonly string[],
  now: Date = new Date(),
): Promise<{ teamName: string; role: TeamRole; status: InviteStatus; emailMatches: boolean } | null> {
  const [row] = await db
    .select({ invite: teamInvitesTable, teamName: teamsTable.name })
    .from(teamInvitesTable)
    .innerJoin(teamsTable, eq(teamsTable.id, teamInvitesTable.teamId))
    .where(eq(teamInvitesTable.token, token));
  if (!row) return null;
  return {
    teamName: row.teamName,
    role: row.invite.role,
    status: inviteStatus(row.invite, now),
    emailMatches: emailMatches(row.invite.email, verifiedEmailList),
  };
}

/**
 * The landing page's view of an invite link, for a visitor who is not signed
 * in: the workspace name of an open invite, else null (unknown, used and
 * expired alike). See `invitePreview`.
 */
export async function previewInvite(token: string, now: Date = new Date()): Promise<{ teamName: string } | null> {
  const [row] = await db
    .select({ invite: teamInvitesTable, teamName: teamsTable.name })
    .from(teamInvitesTable)
    .innerJoin(teamsTable, eq(teamsTable.id, teamInvitesTable.teamId))
    .where(eq(teamInvitesTable.token, token));
  return invitePreview(row ?? null, now);
}

/**
 * Pending invites sent to any of these (verified) addresses, for a signed-in
 * person who has not opened the emailed link. Carries the invite id, never the
 * token: accepting by id re-checks the same verified email.
 */
export async function pendingInvitesFor(
  verifiedEmailList: readonly string[],
  now: Date = new Date(),
): Promise<Array<{ id: number; teamName: string; role: TeamRole; expiresAt: Date }>> {
  const emails = [...new Set(verifiedEmailList.map(normalizeEmail))];
  if (emails.length === 0) return [];
  const rows = await db
    .select({
      id: teamInvitesTable.id,
      teamName: teamsTable.name,
      role: teamInvitesTable.role,
      expiresAt: teamInvitesTable.expiresAt,
    })
    .from(teamInvitesTable)
    .innerJoin(teamsTable, eq(teamsTable.id, teamInvitesTable.teamId))
    .where(
      and(
        inArray(sql<string>`lower(${teamInvitesTable.email})`, emails),
        isNull(teamInvitesTable.acceptedAt),
        gt(teamInvitesTable.expiresAt, now),
      ),
    )
    .orderBy(desc(teamInvitesTable.id));
  return rows;
}

/** An invite as an admin's list shows it: no token. */
export function publicInvite(
  row: { id: number; email: string; role: TeamRole; expiresAt: Date; acceptedAt: Date | null },
  now: Date = new Date(),
) {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    expiresAt: row.expiresAt,
    acceptedAt: row.acceptedAt,
    status: inviteStatus(row, now),
  };
}

/**
 * One invite of one workspace, for the admin actions (copy link, resend).
 * Scoped by team as well as id, so an admin of one workspace can never reach
 * another workspace's invite: that reads as not found.
 */
export async function getTeamInvite(teamId: number, inviteId: number) {
  const [invite] = await db
    .select()
    .from(teamInvitesTable)
    .where(and(eq(teamInvitesTable.id, inviteId), eq(teamInvitesTable.teamId, teamId)));
  return invite ?? null;
}

/**
 * Make an unaccepted invite sendable again. A pending invite keeps its token
 * and expiry, so a link already sent still works. An expired one gets a NEW
 * token and a fresh seven days: the old link stays dead.
 */
export async function renewInviteIfExpired(
  teamId: number,
  inviteId: number,
  now: Date = new Date(),
) {
  const invite = await getTeamInvite(teamId, inviteId);
  if (!invite) return null;
  if (inviteStatus(invite, now) !== "expired") return invite;
  const [renewed] = await db
    .update(teamInvitesTable)
    .set({ token: newInviteToken(), expiresAt: new Date(now.getTime() + INVITE_TTL_MS) })
    .where(and(eq(teamInvitesTable.id, inviteId), eq(teamInvitesTable.teamId, teamId), isNull(teamInvitesTable.acceptedAt)))
    .returning();
  return renewed ?? (await getTeamInvite(teamId, inviteId));
}

export async function getTeamMembers(teamId: number) {
  return db
    .select()
    .from(teamMembersTable)
    .where(eq(teamMembersTable.teamId, teamId))
    .orderBy(asc(teamMembersTable.joinedAt));
}

export async function removeMember(teamId: number, userId: string): Promise<void> {
  await db
    .delete(teamMembersTable)
    .where(and(eq(teamMembersTable.teamId, teamId), eq(teamMembersTable.userId, userId)));
}

export async function setMemberRole(teamId: number, userId: string, role: TeamRole): Promise<void> {
  await db
    .update(teamMembersTable)
    .set({ role })
    .where(and(eq(teamMembersTable.teamId, teamId), eq(teamMembersTable.userId, userId)));
}

export async function listInvites(teamId: number) {
  return db
    .select()
    .from(teamInvitesTable)
    .where(eq(teamInvitesTable.teamId, teamId))
    .orderBy(desc(teamInvitesTable.id));
}

export async function deleteInvite(teamId: number, inviteId: number): Promise<boolean> {
  const [deleted] = await db
    .delete(teamInvitesTable)
    .where(and(eq(teamInvitesTable.id, inviteId), eq(teamInvitesTable.teamId, teamId)))
    .returning({ id: teamInvitesTable.id });
  return Boolean(deleted);
}

export async function listTeamIntegrations(teamId: number) {
  const rows = await db
    .select({ key: teamIntegrationsTable.key, value: teamIntegrationsTable.value, setBy: teamIntegrationsTable.setBy, setAt: teamIntegrationsTable.setAt })
    .from(teamIntegrationsTable)
    .where(eq(teamIntegrationsTable.teamId, teamId))
    .orderBy(asc(teamIntegrationsTable.key));
  return rows.map((r) => ({ ...r, value: decryptSecret(r.value) }));
}

export async function setTeamIntegration(
  teamId: number,
  key: string,
  value: string,
  setBy: string,
): Promise<void> {
  // Throws CredentialEncryptionUnavailable with no key, before any write.
  const encrypted = encryptSecret(value);
  await db
    .insert(teamIntegrationsTable)
    .values({ teamId, key, value: encrypted, setBy })
    .onConflictDoUpdate({
      target: [teamIntegrationsTable.teamId, teamIntegrationsTable.key],
      set: { value: encrypted, setBy, setAt: new Date() },
    });
}

