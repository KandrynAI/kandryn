import { Router, type IRouter } from "express";
import { z } from "zod/v4";
import {
  getTeamForUser,
  listWorkspacesForUser,
  selectWorkspace,
  getTeamMembers,
  getUserRole,
  createTeam,
  ensureUserHasTeam,
  createInvite,
  acceptInvite,
  listInvites,
  deleteInvite,
  listTeamIntegrations,
  setTeamIntegration,
  TeamError,
  InviteRefusal,
  lookupInvite,
  pendingInvitesFor,
  publicInvite,
  getTeamInvite,
  renewInviteIfExpired,
} from "../services/teamService.js";
import { inviteStatus, inviteUrl, INVITE_REFUSAL_STATUS } from "../services/inviteCore.js";
import { verifiedEmails } from "../services/userEmails.js";
import { describeFailure } from "../services/failureCopy.js";
import { requireAdmin } from "../middlewares/team.js";
import { sendTeamInvite } from "../services/emailService.js";
import * as audit from "../services/auditService.js";
import { db, teamsTable, type Team } from "@workspace/db";
import { eq } from "drizzle-orm";
import { AUDIT_RETENTION_DAYS } from "../../../../shared/types/auditLog.js";
import { getWorkspaceSettings, setWorkspaceSettings } from "../services/workspaceSettings.js";
import { platformAvailable } from "../services/modelKey.js";
import { moveConnectionToWorkspace, workspaceConnections } from "../services/projectCredentials.js";
import { isConnectionName } from "../services/projectCredentialsCore.js";
import { requireWorkspaceAdmin } from "../services/settingsAccess.js";
import { changeMemberRole, removeWorkspaceMember } from "../services/memberAdmin.js";
import { memberChangeRefusal } from "../services/memberAdminCore.js";
import { displayName } from "../services/runClaims.js";
import { editionOfTeamRow, workspaceEditions } from "../services/edition.js";
import { DEFAULT_EDITION, type Edition } from "../../../../shared/types/edition.js";

const router: IRouter = Router();

/** Effective audit retention: the per-team override, else the plan default. */
function effectiveRetentionDays(team: Team): number {
  return team.auditRetentionDays ?? AUDIT_RETENTION_DAYS[team.plan] ?? 30;
}

// Credentials a workspace may own.
//
// This list used to exclude GITHUB_TOKEN and the agent keys on the grounds
// that they were personal. 0046 reverses that: a personal GitHub token dies
// with the person who made it, and agent credentials decide spend, which
// provider sees the code, and rotation. Those are organization decisions.
// Since TA-3 a shared project uses these and nothing else: no personal
// override under any policy (services/projectCredentials.ts).
const TEAM_CONFIG_KEYS = [
  "GITHUB_TOKEN",
  "AZURE_REPOS_ORG",
  "AZURE_REPOS_TOKEN",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "JIRA_DOMAIN",
  "JIRA_EMAIL",
  "JIRA_API_TOKEN",
  "AZURE_DEVOPS_ORG",
  "AZURE_DEVOPS_PROJECT",
  "AZURE_DEVOPS_PAT",
  "CONFLUENCE_DOMAIN",
  "CONFLUENCE_EMAIL",
  "CONFLUENCE_API_TOKEN",
  "CONFLUENCE_SPACE_KEY",
  "NOTION_API_TOKEN",
  "NOTION_PARENT_PAGE",
  "AEGIS_JIRA_ISSUE_TYPE",
] as const;

const TeamIdParam = z.object({ teamId: z.coerce.number().int().positive() });
const CreateTeamBody = z.object({ name: z.string().min(1).max(80) });
const InviteBody = z.object({ email: z.string().email().max(200), role: z.enum(["admin", "member"]) });
const AcceptBody = z.union([
  z.object({ token: z.string().min(1).max(200) }),
  z.object({ inviteId: z.number().int().positive() }),
]);
const LookupBody = z.object({ token: z.string().min(1).max(200) });
const InviteParams = z.object({
  teamId: z.coerce.number().int().positive(),
  inviteId: z.coerce.number().int().positive(),
});
const RoleBody = z.object({ role: z.enum(["admin", "member"]) });
const IntegrationBody = z.object({ key: z.enum(TEAM_CONFIG_KEYS), value: z.string().min(1).max(4000) });

/** A refusal or failure in failureCopy's words: `{error: sentence, failure}`. */
function sendFailure(res: import("express").Response, status: number, code: Parameters<typeof describeFailure>[0]): void {
  const failure = describeFailure(code);
  res.status(status).json({ error: failure.sentence, failure });
}

function appBaseUrl(): string {
  return process.env.APP_BASE_URL ?? "https://app.kandryn.com";
}

/**
 * The person's verified addresses, or null when the sign-in provider could not
 * be asked. Null is a refusal, never an acceptance.
 */
async function emailsOrNull(req: import("express").Request): Promise<string[] | null> {
  try {
    return await verifiedEmails(req.userId);
  } catch (err) {
    req.log.warn({ err }, "Could not read the user's verified email addresses");
    return null;
  }
}

/**
 * Send (or resend) an invite email. Never throws; answers whether it went out.
 * The link is a credential: the error is logged, the link never is.
 */
async function deliverInvite(
  req: import("express").Request,
  email: string,
  teamName: string,
  token: string,
): Promise<boolean> {
  try {
    return await sendTeamInvite(email, teamName, inviteUrl(appBaseUrl(), token));
  } catch (err) {
    // Only the status: a provider's error body is not ours to trust not to echo the message.
    const reason = err instanceof Error ? (err.message.match(/^Resend responded \d+/)?.[0] ?? err.name) : "unknown";
    req.log.warn({ reason }, "Invite email failed");
    return false;
  }
}

function toTeamErr(res: import("express").Response, err: unknown): boolean {
  if (err instanceof TeamError) {
    res.status(err.status).json({ error: err.message });
    return true;
  }
  return false;
}

/**
 * A workspace as it leaves the server (TA-8): the owner's user id is not needed
 * on a page and is not sent. The edition (ED-1) is read through
 * services/edition.ts, the one reader of the column.
 */
function publicTeam<T extends { ownerUserId: string; edition: unknown }>(
  team: T,
): Omit<T, "ownerUserId" | "edition"> & { edition: Edition } {
  const { ownerUserId: _owner, edition: _edition, ...rest } = team;
  return { ...rest, edition: editionOfTeamRow(team) };
}

/** Each workspace with its edition (ED-1), read through services/edition.ts. */
async function withEditions<W extends { id: number }>(workspaces: W[]): Promise<Array<W & { edition: Edition }>> {
  const editions = await workspaceEditions(workspaces.map((w) => w.id));
  return workspaces.map((w) => ({ ...w, edition: editions.get(w.id) ?? DEFAULT_EDITION }));
}

// GET /teams/me — current user's team + role + member count (null if none).
router.get("/teams/me", async (req, res): Promise<void> => {
  const membership = await getTeamForUser(req.userId);
  if (!membership) {
    res.json({ team: null });
    return;
  }
  const members = await getTeamMembers(membership.team.id);
  res.json({
    team: publicTeam(membership.team),
    role: membership.role,
    memberCount: members.length,
    effectiveAuditRetentionDays: effectiveRetentionDays(membership.team),
    // For the switcher: names, roles and editions of the caller's own workspaces only.
    workspaces: await withEditions(await listWorkspacesForUser(req.userId)),
  });
});

// POST /teams/switch — choose the active workspace (TA-8). The caller's own
// membership only; any other workspace is "not a member", the same answer
// whether it exists or not. Stored on the membership row, so it survives
// sign-out. Nothing moves between workspaces: lists, counts and reports
// follow the active one from the next request on.
const SwitchBody = z.object({ teamId: z.number().int().positive() });
router.post("/teams/switch", async (req, res): Promise<void> => {
  const parsed = SwitchBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Choose a workspace." });
    return;
  }
  if (!(await selectWorkspace(req.userId, parsed.data.teamId))) {
    const failure = describeFailure("workspace_not_member");
    res.status(404).json({ error: failure.sentence, failure });
    return;
  }
  res.json({ ok: true, teamId: parsed.data.teamId });
});

// PATCH /teams/:teamId/settings — team-level governance settings (admin only).
// Currently: audit-log retention override. null resets to the plan default.
const TeamSettingsBody = z.object({
  auditRetentionDays: z.number().int().min(1).max(3650).nullable(),
});
router.patch("/teams/:teamId/settings", requireAdmin, async (req, res): Promise<void> => {
  const params = TeamIdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid team id" });
    return;
  }
  // requireAdmin confirms the caller is an admin of THEIR team; make sure the
  // path targets that same team, never another.
  if (req.teamId !== params.data.teamId) {
    res.status(404).json({ error: "Workspace not found." });
    return;
  }
  const parsed = TeamSettingsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid settings" });
    return;
  }

  const [before] = await db.select().from(teamsTable).where(eq(teamsTable.id, params.data.teamId));
  if (!before) {
    res.status(404).json({ error: "Team not found" });
    return;
  }
  const [team] = await db
    .update(teamsTable)
    .set({ auditRetentionDays: parsed.data.auditRetentionDays })
    .where(eq(teamsTable.id, params.data.teamId))
    .returning();

  if (before.auditRetentionDays !== parsed.data.auditRetentionDays) {
    audit.log({
      userId: req.userId,
      teamId: team.id,
      action: "team.updated",
      entityType: "team",
      entityId: team.id,
      metadata: { auditRetentionDays: { from: before.auditRetentionDays, to: parsed.data.auditRetentionDays } },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
  }

  res.json({ team: publicTeam(team), effectiveAuditRetentionDays: effectiveRetentionDays(team) });
});

// POST /teams — create a team (one per user for now).
router.post("/teams", async (req, res): Promise<void> => {
  const parsed = CreateTeamBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid submission" });
    return;
  }
  if (await getTeamForUser(req.userId)) {
    res.status(409).json({ error: "You already belong to a team." });
    return;
  }
  const team = await createTeam(req.userId, parsed.data.name);
  req.log.info({ teamId: team.id }, "Team created");
  audit.log({
    userId: req.userId,
    teamId: team.id,
    action: "team.created",
    entityType: "team",
    entityId: team.id,
    metadata: { name: team.name },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.status(201).json({ team: publicTeam(team) });
});

// POST /teams/bootstrap — auto-provision the user's first team (onboarding).
router.post("/teams/bootstrap", async (req, res): Promise<void> => {
  if (await getTeamForUser(req.userId)) {
    res.status(409).json({ error: "You already belong to a team." });
    return;
  }
  const name = typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 80) : undefined;
  const team = await ensureUserHasTeam(req.userId, name);
  req.log.info({ teamId: team.id }, "Team bootstrapped");
  audit.log({
    userId: req.userId,
    teamId: team.id,
    action: "team.created",
    entityType: "team",
    entityId: team.id,
    metadata: { name: team.name, bootstrap: true },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.status(201).json({ team: publicTeam(team) });
});

// POST /invites/lookup — what the accept page may show for a token: the
// workspace name, the role, the status, and whether the invite was sent to one
// of the signed-in person's verified addresses. Never the token or the email.
// The token travels in the body, not the URL, so no request log can carry it.
router.post("/invites/lookup", async (req, res): Promise<void> => {
  const parsed = LookupBody.safeParse(req.body);
  if (!parsed.success) {
    sendFailure(res, 404, "invite_not_found");
    return;
  }
  const emails = await emailsOrNull(req);
  try {
    const found = await lookupInvite(parsed.data.token, emails ?? []);
    if (!found) {
      sendFailure(res, 404, "invite_not_found");
      return;
    }
    res.json({ ...found, emailVerified: emails != null && emails.length > 0 });
  } catch (err) {
    // A query error can quote its parameters, and one of them is the token.
    req.log.error({ code: (err as { cause?: { code?: string } })?.cause?.code ?? null }, "Invite lookup failed");
    sendFailure(res, 500, "invite_check_failed");
  }
});

// GET /invites/pending — invites sent to the signed-in person's verified
// addresses that are still open. What a new teammate sees when they arrive
// without the emailed link, instead of the create-workspace page.
router.get("/invites/pending", async (req, res): Promise<void> => {
  const emails = await emailsOrNull(req);
  if (emails == null) {
    sendFailure(res, 503, "invite_check_failed");
    return;
  }
  res.json({ invites: await pendingInvitesFor(emails) });
});

// POST /invites/accept — accept an invite (must be signed in), by the emailed
// token or by the id of a pending invite for the person's verified address.
// Either way the verified email must equal the invited one, without regard to
// case, and an invite is used once.
router.post("/invites/accept", async (req, res): Promise<void> => {
  const parsed = AcceptBody.safeParse(req.body);
  if (!parsed.success) {
    sendFailure(res, 404, "invite_not_found");
    return;
  }
  const emails = await emailsOrNull(req);
  if (emails == null) {
    sendFailure(res, 503, "invite_check_failed");
    return;
  }
  const ref = "token" in parsed.data ? { token: parsed.data.token } : { id: parsed.data.inviteId };
  try {
    const joined = await acceptInvite(ref, req.userId, emails);
    req.log.info({ teamId: joined.teamId }, "Invite accepted");
    audit.log({
      userId: req.userId,
      teamId: joined.teamId,
      action: "member.joined",
      metadata: { role: joined.role },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
    res.json(joined);
  } catch (err) {
    if (err instanceof InviteRefusal) {
      sendFailure(res, INVITE_REFUSAL_STATUS[err.code], err.code);
      return;
    }
    const code = (err as { cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code;
    if (code === "23505") {
      sendFailure(res, 409, "invite_already_member");
      return;
    }
    req.log.error({ code: code ?? null }, "Invite accept failed");
    sendFailure(res, 500, "invite_check_failed");
  }
});

// GET /teams/:teamId/members — members of the caller's team, by display
// name, with what the viewer may do to each (TA-7). The user id stays in the
// payload only as the handle the change and remove routes take; the page
// never shows it.
router.get("/teams/:teamId/members", async (req, res): Promise<void> => {
  const params = TeamIdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid team id" });
    return;
  }
  // Someone who is not a member of it (or no longer is) is told it does not
  // exist, as for every other read (TA-1, TA-7).
  if (req.teamId !== params.data.teamId) {
    res.status(404).json({ error: "Workspace not found" });
    return;
  }
  const rows = await getTeamMembers(params.data.teamId);
  const viewerIsAdmin = rows.some((m) => m.userId === req.userId && m.role === "admin");
  res.json(
    await Promise.all(
      rows.map(async (m) => {
        const lastAdmin = memberChangeRefusal(rows, m.userId, null) === "last_admin";
        return {
          id: m.id,
          teamId: m.teamId,
          userId: m.userId,
          role: m.role,
          joinedAt: m.joinedAt,
          displayName: await displayName(m.userId),
          isYou: m.userId === req.userId,
          lastAdmin,
          capabilities: { changeRole: viewerIsAdmin && !lastAdmin, remove: viewerIsAdmin && !lastAdmin },
        };
      }),
    ),
  );
});

// POST /teams/:teamId/invites — invite a member (admin).
router.post("/teams/:teamId/invites", requireAdmin, async (req, res): Promise<void> => {
  const params = TeamIdParam.safeParse(req.params);
  const body = InviteBody.safeParse(req.body);
  if (!params.success || !body.success) {
    res.status(400).json({ error: "email and role are required." });
    return;
  }
  if (req.teamId !== params.data.teamId) {
    res.status(404).json({ error: "Workspace not found." });
    return;
  }
  try {
    const invite = await createInvite(params.data.teamId, req.userId, body.data.email, body.data.role);
    const [team] = await db.select().from(teamsTable).where(eq(teamsTable.id, params.data.teamId));
    const emailSent = await deliverInvite(req, invite.email, team?.name ?? "your team", invite.token);
    audit.log({
      userId: req.userId,
      teamId: req.teamId ?? null,
      action: "member.invited",
      metadata: { email: invite.email, role: body.data.role, emailSent },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
    // The invite is saved either way. When the email did not go out the admin
    // is told so in failureCopy's words, never "Invite sent".
    res.status(201).json({
      invite: publicInvite(invite),
      emailSent,
      failure: emailSent ? null : describeFailure("invite_email_failed"),
    });
  } catch (err) {
    if (toTeamErr(res, err)) return;
    throw err;
  }
});

// GET /teams/:teamId/invites — pending + accepted invites (admin).
router.get("/teams/:teamId/invites", requireAdmin, async (req, res): Promise<void> => {
  const params = TeamIdParam.safeParse(req.params);
  if (!params.success || req.teamId !== params.data.teamId) {
    res.status(404).json({ error: "Workspace not found." });
    return;
  }
  // Status is computed here so the screen and the server agree on "expired".
  // The token is left out: copying a link is its own audited request.
  const now = new Date();
  res.json((await listInvites(params.data.teamId)).map((i) => publicInvite(i, now)));
});

// POST /teams/:teamId/invites/:inviteId/link — the accept link, for an admin
// of THIS workspace to copy and send themselves. Audited. An invite of another
// workspace reads as not found. An expired invite has no live link: resend it.
router.post("/teams/:teamId/invites/:inviteId/link", requireAdmin, async (req, res): Promise<void> => {
  const params = InviteParams.safeParse(req.params);
  if (!params.success || req.teamId !== params.data.teamId) {
    res.status(404).json({ error: "Workspace not found." });
    return;
  }
  const invite = await getTeamInvite(params.data.teamId, params.data.inviteId);
  if (!invite) {
    sendFailure(res, 404, "invite_not_found");
    return;
  }
  const status = inviteStatus(invite, new Date());
  if (status === "accepted") {
    sendFailure(res, 409, "invite_used");
    return;
  }
  if (status === "expired") {
    sendFailure(res, 410, "invite_expired");
    return;
  }
  audit.log({
    userId: req.userId,
    teamId: params.data.teamId,
    action: "invite.link_copied",
    metadata: { inviteId: invite.id, email: invite.email },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.json({ url: inviteUrl(appBaseUrl(), invite.token) });
});

// POST /teams/:teamId/invites/:inviteId/resend — send the email again. A
// pending invite keeps its link; an expired one gets a new link and seven more
// days. An accepted invite cannot be resent.
router.post("/teams/:teamId/invites/:inviteId/resend", requireAdmin, async (req, res): Promise<void> => {
  const params = InviteParams.safeParse(req.params);
  if (!params.success || req.teamId !== params.data.teamId) {
    res.status(404).json({ error: "Workspace not found." });
    return;
  }
  const current = await getTeamInvite(params.data.teamId, params.data.inviteId);
  if (!current) {
    sendFailure(res, 404, "invite_not_found");
    return;
  }
  if (current.acceptedAt) {
    sendFailure(res, 409, "invite_used");
    return;
  }
  const invite = await renewInviteIfExpired(params.data.teamId, params.data.inviteId);
  if (!invite || invite.acceptedAt) {
    sendFailure(res, 409, "invite_used");
    return;
  }
  const [team] = await db.select().from(teamsTable).where(eq(teamsTable.id, params.data.teamId));
  const emailSent = await deliverInvite(req, invite.email, team?.name ?? "your team", invite.token);
  audit.log({
    userId: req.userId,
    teamId: params.data.teamId,
    action: "invite.resent",
    metadata: { inviteId: invite.id, email: invite.email, emailSent, renewed: invite.token !== current.token },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.json({
    invite: publicInvite(invite),
    emailSent,
    failure: emailSent ? null : describeFailure("invite_email_failed"),
  });
});

// DELETE /teams/:teamId/invites/:inviteId — cancel a pending invite (admin).
router.delete("/teams/:teamId/invites/:inviteId", requireAdmin, async (req, res): Promise<void> => {
  const params = z
    .object({ teamId: z.coerce.number().int().positive(), inviteId: z.coerce.number().int().positive() })
    .safeParse(req.params);
  if (!params.success || req.teamId !== params.data.teamId) {
    res.status(404).json({ error: "Workspace not found." });
    return;
  }
  const ok = await deleteInvite(params.data.teamId, params.data.inviteId);
  if (!ok) {
    res.status(404).json({ error: "Invite not found." });
    return;
  }
  res.sendStatus(204);
});

/**
 * The member routes decide from the workspace in the URL, never the caller's
 * active one (TA-7): someone who is not a member of it is told it does not
 * exist; a member who is not its admin gets `admin_only`. An admin of one
 * workspace therefore has no power over another.
 */
async function memberRouteTeam(req: import("express").Request, res: import("express").Response): Promise<number | null> {
  const params = TeamIdParam.safeParse(req.params);
  if (!params.success) {
    res.status(404).json({ error: "Workspace not found" });
    return null;
  }
  if ((await getUserRole(req.userId, params.data.teamId)) == null) {
    res.status(404).json({ error: "Workspace not found" });
    return null;
  }
  return params.data.teamId;
}

// DELETE /teams/:teamId/members/:userId — remove a member (admin; never the last admin).
router.delete("/teams/:teamId/members/:userId", async (req, res): Promise<void> => {
  const teamId = await memberRouteTeam(req, res);
  if (teamId == null) return;
  if (!(await requireWorkspaceAdmin(req.userId, res, teamId))) return;
  const targetUserId = String(req.params.userId);
  if ((await getUserRole(targetUserId, teamId)) == null) {
    sendFailure(res, 404, "member_not_found");
    return;
  }
  // Their verified addresses, so an open invitation addressed to them is
  // released too. Looked up before the transaction; a failure releases only
  // the invitations they sent, and is logged.
  let emails: string[] = [];
  try {
    emails = await verifiedEmails(targetUserId);
  } catch {
    req.log.warn({ teamId }, "Member removal: could not read the person's addresses; invitations addressed to them are kept");
  }
  const name = await displayName(targetUserId);
  const result = await removeWorkspaceMember(teamId, targetUserId, req.userId, emails);
  if (!result.ok) {
    sendFailure(res, result.code === "last_admin" ? 409 : 404, result.code);
    return;
  }
  audit.log({
    userId: req.userId,
    teamId,
    action: "member.removed",
    metadata: {
      removedUserId: targetUserId,
      removedName: name,
      invitesReleased: result.invitesReleased,
      claimsReleased: result.claimsReleased,
      ownerChanged: result.ownerChanged,
    },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.sendStatus(204);
});

// PATCH /teams/:teamId/members/:userId — change a member's role (admin; never demote the last admin).
router.patch("/teams/:teamId/members/:userId", async (req, res): Promise<void> => {
  const teamId = await memberRouteTeam(req, res);
  if (teamId == null) return;
  if (!(await requireWorkspaceAdmin(req.userId, res, teamId))) return;
  const body = RoleBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "role is required." });
    return;
  }
  const targetUserId = String(req.params.userId);
  const result = await changeMemberRole(teamId, targetUserId, body.data.role);
  if (!result.ok) {
    sendFailure(res, result.code === "last_admin" ? 409 : 404, result.code);
    return;
  }
  audit.log({
    userId: req.userId,
    teamId,
    action: "member.role_changed",
    metadata: { targetUserId, targetName: await displayName(targetUserId), newRole: body.data.role },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.json({ userId: targetUserId, role: body.data.role });
});

// ---------------------------------------------------------------------------
// GET /teams/:teamId/settings — the two settings an admin owns
//
// Readable by any member, because the Workspace tab shows every member what
// the workspace has decided; only the writes are admin-gated. Carries no
// credential and no environment variable name.
// ---------------------------------------------------------------------------
router.get("/teams/:teamId/settings", async (req, res): Promise<void> => {
  const params = TeamIdParam.safeParse(req.params);
  if (!params.success || req.teamId !== params.data.teamId) {
    res.status(404).json({ error: "Workspace not found." });
    return;
  }
  const settings = await getWorkspaceSettings(params.data.teamId);
  res.json({
    ...settings,
    platformAvailable: platformAvailable(),
    canEdit: req.teamRole === "admin",
  });
});

const WorkspaceSettingsBody = z.object({
  agentKeySource: z.enum(["kandryn", "workspace_keys"]).optional(),
  allowPersonalCredentials: z.boolean().optional(),
});

// PUT /teams/:teamId/settings — admin only, enforced here and not in the UI.
router.put("/teams/:teamId/settings", requireAdmin, async (req, res): Promise<void> => {
  const params = TeamIdParam.safeParse(req.params);
  const body = WorkspaceSettingsBody.safeParse(req.body);
  if (!params.success || req.teamId !== params.data.teamId) {
    res.status(404).json({ error: "Workspace not found." });
    return;
  }
  if (!body.success) {
    res.status(400).json({ error: "Invalid workspace settings" });
    return;
  }
  const teamId = params.data.teamId;

  // The server refuses what the screen disables, so a forged request cannot
  // park a workspace in a mode this deployment cannot serve.
  if (body.data.agentKeySource === "kandryn" && !platformAvailable()) {
    res.status(409).json({ error: "Kandryn Agents is not available in this environment." });
    return;
  }

  const before = await getWorkspaceSettings(teamId);
  await setWorkspaceSettings(teamId, body.data);

  // One entry per field that actually moved. Both values are safe to record:
  // neither is a credential.
  if (body.data.agentKeySource !== undefined && body.data.agentKeySource !== before.agentKeySource) {
    audit.log({
      userId: req.userId, teamId,
      action: "workspace_agent_source.changed",
      metadata: { from: before.agentKeySource, to: body.data.agentKeySource },
      ipAddress: audit.getIp(req), userAgent: req.headers["user-agent"],
    });
  }
  if (
    body.data.allowPersonalCredentials !== undefined &&
    body.data.allowPersonalCredentials !== before.allowPersonalCredentials
  ) {
    audit.log({
      userId: req.userId, teamId,
      action: "workspace_personal_credentials.changed",
      metadata: { from: before.allowPersonalCredentials, to: body.data.allowPersonalCredentials },
      ipAddress: audit.getIp(req), userAgent: req.headers["user-agent"],
    });
  }

  res.json(await getWorkspaceSettings(teamId));
});

// GET /teams/:teamId/integrations — team credentials (keys only, values masked).
router.get("/teams/:teamId/integrations", async (req, res): Promise<void> => {
  const params = TeamIdParam.safeParse(req.params);
  if (!params.success || req.teamId !== params.data.teamId) {
    res.status(404).json({ error: "Workspace not found." });
    return;
  }
  const rows = await listTeamIntegrations(params.data.teamId);
  // Credential values stay masked; non-secret preferences return their value so
  // the UI can reflect the current selection.
  const PREF_KEYS = new Set(["AEGIS_JIRA_ISSUE_TYPE"]);
  res.json(
    rows.map((r) => ({
      key: r.key,
      setAt: r.setAt,
      masked: "••••••••",
      value: PREF_KEYS.has(r.key) ? r.value : undefined,
    })),
  );
});

// POST /teams/:teamId/integrations — set a shared team credential (admin).
router.post("/teams/:teamId/integrations", requireAdmin, async (req, res): Promise<void> => {
  const params = TeamIdParam.safeParse(req.params);
  const body = IntegrationBody.safeParse(req.body);
  if (!params.success || req.teamId !== params.data.teamId) {
    res.status(404).json({ error: "Workspace not found." });
    return;
  }
  if (!body.success) {
    res.status(400).json({ error: "key must be a shareable team credential and value is required." });
    return;
  }
  await setTeamIntegration(params.data.teamId, body.data.key, body.data.value, req.userId);
  req.log.info({ teamId: params.data.teamId, key: body.data.key }, "Team integration set");
  audit.log({
    userId: req.userId,
    teamId: req.teamId ?? null,
    action: "team_credential.set",
    metadata: { key: body.data.key }, // NEVER the value
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.status(201).json({ key: body.data.key, setAt: new Date().toISOString() });
});

// GET /teams/:teamId/connections — which connections this workspace has and
// which it is missing (TA-3). An admin of THAT workspace; yes/no and counts
// only, never a value.
router.get("/teams/:teamId/connections", async (req, res): Promise<void> => {
  const params = TeamIdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid workspace id" });
    return;
  }
  if (!(await requireWorkspaceAdmin(req.userId, res, params.data.teamId))) return;
  res.json({ connections: await workspaceConnections(params.data.teamId, req.userId) });
});

// POST /teams/:teamId/connections/:connection/move — copy the admin's own
// complete connection into the workspace (TA-3). Done on the server from the
// stored ciphertext; the value is never read into a response or a log.
router.post("/teams/:teamId/connections/:connection/move", async (req, res): Promise<void> => {
  const params = TeamIdParam.safeParse(req.params);
  const connection = req.params.connection;
  if (!params.success || !isConnectionName(connection)) {
    res.status(400).json({ error: "Unknown connection" });
    return;
  }
  if (!(await requireWorkspaceAdmin(req.userId, res, params.data.teamId))) return;
  const outcome = await moveConnectionToWorkspace(params.data.teamId, req.userId, connection);
  if (!outcome.moved) {
    res.status(outcome.status).json({ error: outcome.refusal.sentence, failure: outcome.refusal });
    return;
  }
  req.log.info({ teamId: params.data.teamId, connection }, "Connection moved to the workspace");
  audit.log({
    userId: req.userId,
    teamId: params.data.teamId,
    action: "team_credential.moved",
    metadata: { connection, keys: outcome.keys }, // names only, NEVER a value
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  res.json({ connections: await workspaceConnections(params.data.teamId, req.userId) });
});

export default router;
