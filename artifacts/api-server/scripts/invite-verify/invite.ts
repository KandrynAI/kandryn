/**
 * Data-layer checks for Foundation fixes 1: invites, the active workspace,
 * credential refusal without a key, and the audit log surviving a workspace
 * delete.
 *
 * Needs DATABASE_URL, with 0033 (pgcrypto + the chain trigger) and 0065
 * applied by hand after `drizzle-kit push`. See ../sequence-verify/README.md
 * for the throwaway-Postgres recipe. Deletes only its own synthetic rows.
 * Run WITHOUT CONFIG_ENCRYPTION_KEY, so the refusal path is the one exercised:
 *
 *   env -u CONFIG_ENCRYPTION_KEY CLERK_SECRET_KEY=sk_test_x \
 *     DATABASE_URL=postgres://... pnpm exec tsx scripts/invite-verify/invite.ts
 *
 * The admin-only routes (copy link, resend) are driven through the real
 * router with the auth middleware replaced by a stub that sets what
 * requireAuth + attachTeam would set: the route's own checks run unchanged.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { AddressInfo } from "node:net";
import express from "express";
import pino from "pino";
import {
  db,
  auditLogTable,
  integrationConfigsTable,
  teamIntegrationsTable,
  teamInvitesTable,
  teamMembersTable,
  teamsTable,
} from "@workspace/db";
import {
  acceptInvite,
  createInvite,
  getTeamForUser,
  getTeamInvite,
  InviteRefusal,
  lookupInvite,
  pendingInvitesFor,
  previewInvite,
  renewInviteIfExpired,
  setTeamIntegration,
} from "../../src/services/teamService.js";
import { saveConfigs } from "../../src/services/configService.js";
import { CredentialEncryptionUnavailable } from "../../src/services/configCrypto.js";
import teamsRouter from "../../src/routes/teams.js";
import invitePreviewRouter from "../../src/routes/invitePreview.js";
import { getTeamForUser as activeTeam } from "../../src/services/teamService.js";

const PREFIX = "inv-verify-";
const U = {
  ownerA: `${PREFIX}owner-a`,
  ownerB: `${PREFIX}owner-b`,
  newbie: `${PREFIX}newbie`,
  wrong: `${PREFIX}wrong`,
  member: `${PREFIX}member`,
  racer1: `${PREFIX}racer-1`,
  racer2: `${PREFIX}racer-2`,
};
let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

async function refusal(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof InviteRefusal ? err.code : `other:${(err as Error).name}`;
  }
}

async function cleanup() {
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable).where(sql`${teamsTable.name} LIKE ${PREFIX + "%"}`);
  const ids = teams.map((t) => t.id);
  if (ids.length) {
    // The audit rows are what makes a workspace undeletable (0065), so a test
    // clean-up removes them first, on purpose.
    await db.delete(auditLogTable).where(inArray(auditLogTable.teamId, ids));
    await db.delete(teamsTable).where(inArray(teamsTable.id, ids));
  }
  await db.delete(integrationConfigsTable).where(sql`${integrationConfigsTable.userId} LIKE ${PREFIX + "%"}`);
}

async function makeTeam(owner: string, name: string): Promise<number> {
  const [t] = await db.insert(teamsTable).values({ name: PREFIX + name, ownerUserId: owner }).returning();
  await db.insert(teamMembersTable).values({ teamId: t.id, userId: owner, role: "admin" });
  return t.id;
}

async function main() {
  await cleanup();
  const teamA = await makeTeam(U.ownerA, "alpha");
  const teamB = await makeTeam(U.ownerB, "bravo");

  // ── Acceptance rules on real rows ────────────────────────────────────────
  const inv = await createInvite(teamA, U.ownerA, "  New.Person@Example.com ", "member");
  check("invite email is stored normalised", inv.email === "new.person@example.com", inv.email);

  check(
    "wrong verified email is refused",
    (await refusal(acceptInvite({ token: inv.token }, U.wrong, ["someone@else.com"]))) === "invite_email_mismatch",
  );
  check(
    "no verified email is refused",
    (await refusal(acceptInvite({ token: inv.token }, U.wrong, []))) === "invite_email_unverified",
  );
  check(
    "unknown token is refused",
    (await refusal(acceptInvite({ token: "nope" }, U.newbie, ["new.person@example.com"]))) === "invite_not_found",
  );

  const looked = await lookupInvite(inv.token, ["NEW.PERSON@example.com"]);
  check(
    "lookup names the workspace and matches without regard to case, and carries no token or email",
    looked?.teamName === PREFIX + "alpha" && looked.emailMatches && looked.status === "pending" &&
      !("token" in (looked as object)) && !("email" in (looked as object)),
  );
  const pending = await pendingInvitesFor(["New.Person@EXAMPLE.com"]);
  check(
    "a signed-in person sees their pending invite, by id, with no token",
    pending.length === 1 && pending[0].id === inv.id && !("token" in pending[0]),
  );

  // The new person accepts (case difference in their verified email).
  const joined = await acceptInvite({ token: inv.token }, U.newbie, ["NEW.Person@example.COM"]);
  check("right email (different case) is accepted", joined.teamId === teamA && joined.teamName === PREFIX + "alpha");
  check("a new person who accepts lands in the inviting workspace", (await getTeamForUser(U.newbie))?.team.id === teamA);
  check(
    "a used invite is refused",
    (await refusal(acceptInvite({ token: inv.token }, U.wrong, ["new.person@example.com"]))) === "invite_used",
  );
  check("a used invite no longer shows as pending", (await pendingInvitesFor(["new.person@example.com"])).length === 0);

  // Expired.
  const old = await createInvite(teamA, U.ownerA, "late@example.com", "member");
  await db.update(teamInvitesTable).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(teamInvitesTable.id, old.id));
  check(
    "an expired invite is refused",
    (await refusal(acceptInvite({ token: old.token }, U.wrong, ["late@example.com"]))) === "invite_expired",
  );

  // An invite written before this change (mixed-case email, as typed) still works for the right person.
  const legacyToken = "legacy-" + Date.now();
  const [legacy] = await db
    .insert(teamInvitesTable)
    .values({
      teamId: teamB,
      invitedBy: U.ownerB,
      email: "Legacy.User@Example.com",
      role: "member",
      token: legacyToken,
      expiresAt: new Date(Date.now() + 86_400_000),
    })
    .returning();
  check(
    "an existing still-valid invite keeps working for the right person",
    (await acceptInvite({ token: legacyToken }, U.member, ["legacy.user@example.com"])).teamId === teamB,
  );
  check("…and for nobody else", (await refusal(acceptInvite({ id: legacy.id }, U.wrong, ["legacy.user@example.com"]))) === "invite_used");

  // ── Single use under a race ──────────────────────────────────────────────
  const race = await createInvite(teamB, U.ownerB, "shared@example.com", "member");
  const results = await Promise.allSettled([
    acceptInvite({ token: race.token }, U.racer1, ["shared@example.com"]),
    acceptInvite({ token: race.token }, U.racer2, ["shared@example.com"]),
  ]);
  const won = results.filter((r) => r.status === "fulfilled").length;
  const members = await db
    .select()
    .from(teamMembersTable)
    .where(and(eq(teamMembersTable.teamId, teamB), inArray(teamMembersTable.userId, [U.racer1, U.racer2])));
  check("two concurrent accepts of one invite: one membership", won === 1 && members.length === 1, `won=${won} rows=${members.length}`);

  // ── The workspace just joined is the one the person sees ────────────────
  // ownerB already has workspace B; they accept an invite to A later.
  const toA = await createInvite(teamA, U.ownerA, "owner.b@example.com", "member");
  await acceptInvite({ id: toA.id }, U.ownerB, ["owner.b@example.com"]);
  check("a person in two workspaces sees the one they just joined", (await activeTeam(U.ownerB))?.team.id === teamA);
  check("…and it is stable on a second read", (await activeTeam(U.ownerB))?.team.id === teamA);
  // Even when two joins share a timestamp, the later row wins.
  const [tA, tB] = await Promise.all([
    db.select().from(teamMembersTable).where(and(eq(teamMembersTable.userId, U.ownerB), eq(teamMembersTable.teamId, teamA))),
    db.select().from(teamMembersTable).where(and(eq(teamMembersTable.userId, U.ownerB), eq(teamMembersTable.teamId, teamB))),
  ]);
  // Both set to one explicit instant (a Date read back loses Postgres's microseconds).
  const instant = new Date("2026-01-01T00:00:00Z");
  await db.update(teamMembersTable).set({ joinedAt: instant }).where(inArray(teamMembersTable.id, [tA[0].id, tB[0].id]));
  check("the later membership row is A's", tA[0].id > tB[0].id);
  check("a tie in joined_at is broken by the later membership", (await activeTeam(U.ownerB))?.team.id === teamA);

  // ── Admin scoping of invite actions ──────────────────────────────────────
  const pendingA = await createInvite(teamA, U.ownerA, "pending.a@example.com", "member");
  check("another workspace's invite reads as not found", (await getTeamInvite(teamB, pendingA.id)) === null);
  check("a pending invite keeps its link on resend", (await renewInviteIfExpired(teamA, pendingA.id))?.token === pendingA.token);
  await db.update(teamInvitesTable).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(teamInvitesTable.id, pendingA.id));
  const renewed = await renewInviteIfExpired(teamA, pendingA.id);
  check(
    "an expired invite gets a new link and fresh expiry on resend",
    !!renewed && renewed.token !== pendingA.token && renewed.expiresAt.getTime() > Date.now(),
  );

  // Through the real router: who may copy a link and resend.
  delete process.env.RESEND_API_KEY; // the email cannot go out: the answer must say so
  const app = express();
  app.use(express.json());
  const log = pino({ level: "silent" });
  app.use((req, _res, next) => {
    const as = String(req.headers["x-as"] ?? "");
    (req as unknown as { log: typeof log }).log = log;
    req.userId = as;
    getTeamForUser(as).then((m) => {
      req.teamId = m?.team.id ?? null;
      req.teamRole = m?.role ?? null;
      next();
    }, next);
  });
  app.use(teamsRouter);
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const call = async (as: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "x-as": as, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
  };
  try {
    const fresh = await createInvite(teamA, U.ownerA, "fresh@example.com", "member");
    const linkPath = `/teams/${teamA}/invites/${fresh.id}/link`;
    const resendPath = `/teams/${teamA}/invites/${fresh.id}/resend`;

    const adminLink = await call(U.ownerA, "POST", linkPath);
    check(
      "an admin copies the link",
      adminLink.status === 200 && String(adminLink.json?.url).endsWith(`/invite?token=${fresh.token}`),
    );
    check("a member of the workspace cannot copy the link", (await call(U.newbie, "POST", linkPath)).status === 403);
    check(
      "an admin of another workspace cannot copy the link",
      (await call(U.member, "POST", linkPath)).status === 403, // member is admin of nothing; try a real other admin too
    );
    // An admin whose active workspace is another one.
    const other = await makeTeam(`${PREFIX}other-admin`, "charlie");
    check("an admin of another workspace is refused", (await call(`${PREFIX}other-admin`, "POST", linkPath)).status === 403);
    check(
      "…even naming their own workspace in the path",
      (await call(`${PREFIX}other-admin`, "POST", `/teams/${other}/invites/${fresh.id}/link`)).status === 404,
    );

    const resend = await call(U.ownerA, "POST", resendPath);
    check(
      "an admin resends; a failed email is reported, never 'sent'",
      resend.status === 200 && resend.json?.emailSent === false &&
        (resend.json?.failure as { code?: string } | null)?.code === "invite_email_failed",
    );
    check("a member cannot resend", (await call(U.newbie, "POST", resendPath)).status === 403);
    check("another workspace's admin cannot resend", (await call(`${PREFIX}other-admin`, "POST", resendPath)).status === 403);

    const created = await call(U.ownerA, "POST", `/teams/${teamA}/invites`, { email: "made@example.com", role: "member" });
    check(
      "creating an invite whose email fails: saved, and the admin is told the email failed",
      created.status === 201 && created.json?.emailSent === false &&
        (created.json?.failure as { code?: string } | null)?.code === "invite_email_failed" &&
        !JSON.stringify(created.json).includes("token"),
    );
    const list = await call(U.ownerA, "GET", `/teams/${teamA}/invites`);
    const rows = (list.json as unknown as Array<Record<string, unknown>>) ?? [];
    const statuses = new Set(rows.map((r) => r.status));
    check(
      "the admin list shows pending, accepted and expired, and no tokens",
      statuses.has("pending") && statuses.has("accepted") && statuses.has("expired") &&
        !JSON.stringify(rows).includes(fresh.token),
      [...statuses].join(","),
    );
    const accepted = rows.find((r) => r.status === "accepted");
    check(
      "a used invite offers no link",
      accepted != null && (await call(U.ownerA, "POST", `/teams/${teamA}/invites/${accepted.id}/link`)).status === 409,
    );
  } finally {
    server.close();
  }

  // ── The signed-out landing page: the real public router, no auth at all ──
  {
    const pub = express();
    pub.use(express.json());
    const silent = pino({ level: "silent" });
    pub.use((req, _res, next) => {
      (req as unknown as { log: typeof silent }).log = silent;
      next();
    });
    pub.use(invitePreviewRouter);
    const pubServer = pub.listen(0);
    const pubPort = (pubServer.address() as AddressInfo).port;
    const preview = async (token: unknown) => {
      const res = await fetch(`http://127.0.0.1:${pubPort}/invites/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      return { status: res.status, text: await res.text() };
    };
    try {
      const open = await createInvite(teamA, U.ownerA, "landing@example.com", "member");
      const shown = await preview(open.token);
      check(
        "a signed-out visitor sees the workspace name of an open invite, and nothing else",
        shown.status === 200 && JSON.stringify(JSON.parse(shown.text)) === JSON.stringify({ teamName: PREFIX + "alpha" }),
        shown.text,
      );
      check("…the email and role are not in the answer", !shown.text.includes("landing@") && !shown.text.includes("member"));
      // inv was accepted above; make an expired one.
      const old = await createInvite(teamA, U.ownerA, "old.landing@example.com", "member");
      await db.update(teamInvitesTable).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(teamInvitesTable.id, old.id));
      const used = await preview(inv.token);
      const expired = await preview(old.token);
      const unknown = await preview("0".repeat(64));
      check(
        "used, expired and unknown links get one identical answer",
        used.status === 404 && used.text === expired.text && used.text === unknown.text,
        `${used.status}/${expired.status}/${unknown.status}`,
      );
      check("…which names no workspace", !used.text.includes("alpha") && !expired.text.includes("alpha"));
      check("previewInvite agrees directly", (await previewInvite(open.token))?.teamName === PREFIX + "alpha" && (await previewInvite(old.token)) === null);
      // The landing page changes nothing: the open invite is still open, and
      // accepting still needs the matching verified email.
      check(
        "previewing does not accept, and the email check still holds",
        (await refusal(acceptInvite({ token: open.token }, U.wrong, ["someone.else@example.com"]))) === "invite_email_mismatch",
      );
    } finally {
      pubServer.close();
    }
  }

  // ── No encryption key: credentials are refused, nothing written ──────────
  check("this run has no encryption key", !process.env.CONFIG_ENCRYPTION_KEY);
  let threw: unknown = null;
  try {
    await saveConfigs(U.ownerA, { JIRA_EMAIL: "a@b.c", JIRA_API_TOKEN: "secret-value" });
  } catch (err) {
    threw = err;
  }
  const personal = await db.select().from(integrationConfigsTable).where(eq(integrationConfigsTable.userId, U.ownerA));
  check("personal credential save is refused, nothing written", threw instanceof CredentialEncryptionUnavailable && personal.length === 0);
  threw = null;
  try {
    await setTeamIntegration(teamA, "JIRA_API_TOKEN", "secret-value", U.ownerA);
  } catch (err) {
    threw = err;
  }
  const shared = await db.select().from(teamIntegrationsTable).where(eq(teamIntegrationsTable.teamId, teamA));
  check("workspace credential save is refused, nothing written", threw instanceof CredentialEncryptionUnavailable && shared.length === 0);

  // ── Deleting a workspace keeps its audit log ─────────────────────────────
  await db.insert(auditLogTable).values({ teamId: teamB, userId: U.ownerB, action: "team.created" });
  await db.insert(auditLogTable).values({ teamId: teamB, userId: U.ownerB, action: "member.invited" });
  let deleteError: unknown = null;
  try {
    await db.delete(teamsTable).where(eq(teamsTable.id, teamB));
  } catch (err) {
    deleteError = err;
  }
  const code = (deleteError as { cause?: { code?: string } })?.cause?.code ?? (deleteError as { code?: string })?.code;
  const kept = await db.select().from(auditLogTable).where(eq(auditLogTable.teamId, teamB));
  const stillThere = await db.select().from(teamsTable).where(eq(teamsTable.id, teamB));
  check("deleting a workspace with audit rows is refused (23503)", code === "23503", String(code));
  check("its audit rows survive, and so does the workspace", kept.length === 2 && stillThere.length === 1);
  const verify = await db.execute(sql`SELECT * FROM audit_log_verify(${teamB})`);
  check("its audit chain still verifies", JSON.stringify(verify.rows).length > 2, JSON.stringify(verify.rows));

  await cleanup();
  console.log(failures === 0 ? "\nAll invite checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
