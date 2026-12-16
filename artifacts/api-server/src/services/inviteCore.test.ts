import { test } from "node:test";
import assert from "node:assert/strict";
import {
  acceptRefusal,
  emailMatches,
  inviteStatus,
  invitePreview,
  inviteUrl,
  INVITE_REFUSAL_STATUS,
  INVITE_TTL_MS,
  normalizeEmail,
} from "./inviteCore.js";
import { describeFailure } from "./failureCopy.js";

const now = new Date("2026-12-15T12:00:00Z");
const later = new Date(now.getTime() + INVITE_TTL_MS);
const earlier = new Date(now.getTime() - 1000);
const open = { email: "ana@example.com", expiresAt: later, acceptedAt: null };

test("the right verified email is accepted", () => {
  assert.equal(acceptRefusal(open, ["ana@example.com"], now), null);
});

test("a wrong email is refused", () => {
  assert.equal(acceptRefusal(open, ["bob@example.com"], now), "invite_email_mismatch");
});

test("a case or spacing difference is accepted", () => {
  assert.equal(acceptRefusal(open, ["Ana@Example.COM"], now), null);
  assert.equal(acceptRefusal({ ...open, email: "ANA@example.com" }, [" ana@example.com "], now), null);
  assert.equal(normalizeEmail("  X@Y.Z "), "x@y.z");
  assert.equal(emailMatches("A@b.c", ["z@z.z", "a@B.c"]), true);
});

test("any one of the account's verified addresses may match", () => {
  assert.equal(acceptRefusal(open, ["other@example.com", "ana@example.com"], now), null);
});

test("a used invite is refused", () => {
  assert.equal(acceptRefusal({ ...open, acceptedAt: earlier }, ["ana@example.com"], now), "invite_used");
});

test("an expired invite is refused, at the boundary too", () => {
  assert.equal(acceptRefusal({ ...open, expiresAt: earlier }, ["ana@example.com"], now), "invite_expired");
  assert.equal(acceptRefusal({ ...open, expiresAt: now }, ["ana@example.com"], now), "invite_expired");
});

test("no verified address and no invite are refused", () => {
  assert.equal(acceptRefusal(open, [], now), "invite_email_unverified");
  assert.equal(acceptRefusal(null, ["ana@example.com"], now), "invite_not_found");
});

test("used and expired are reported before the email check", () => {
  assert.equal(acceptRefusal({ ...open, acceptedAt: earlier }, ["bob@example.com"], now), "invite_used");
  assert.equal(acceptRefusal({ ...open, expiresAt: earlier }, [], now), "invite_expired");
});

test("status reads pending, accepted or expired; string dates work", () => {
  assert.equal(inviteStatus(open, now), "pending");
  assert.equal(inviteStatus({ ...open, acceptedAt: earlier.toISOString() }, now), "accepted");
  assert.equal(inviteStatus({ ...open, expiresAt: earlier.toISOString() }, now), "expired");
});

test("every refusal has an HTTP status and failureCopy words", () => {
  for (const [code, status] of Object.entries(INVITE_REFUSAL_STATUS)) {
    assert.ok(status >= 400 && status < 500, code);
    const f = describeFailure(code as Parameters<typeof describeFailure>[0]);
    assert.equal(f.code, code);
    assert.ok(f.sentence.length > 0 && f.action.length > 0, code);
  }
  for (const code of ["invite_check_failed", "invite_email_failed", "credentials_unprotected"] as const) {
    assert.equal(describeFailure(code).code, code);
  }
});

test("the invite link is built in one shape and encodes the token", () => {
  assert.equal(inviteUrl("https://app.kandryn.com/", "a b"), "https://app.kandryn.com/invite?token=a%20b");
  assert.equal(inviteUrl("https://app.kandryn.com", "tok"), "https://app.kandryn.com/invite?token=tok");
});

test("the landing page preview: the workspace name of an open invite, nothing else", () => {
  const now = new Date("2026-12-15T12:00:00Z");
  const open = { email: "a@example.com", expiresAt: new Date("2026-12-20T00:00:00Z"), acceptedAt: null };
  const preview = invitePreview({ invite: open, teamName: "Acme" }, now);
  assert.deepEqual(preview, { teamName: "Acme" });
  // Only the name: no email, role or date can ride along.
  assert.deepEqual(Object.keys(preview ?? {}), ["teamName"]);
});

test("the landing page preview: unknown, used and expired are all null", () => {
  const now = new Date("2026-12-15T12:00:00Z");
  const used = { email: "a@example.com", expiresAt: new Date("2026-12-20T00:00:00Z"), acceptedAt: new Date("2026-12-14T00:00:00Z") };
  const expired = { email: "a@example.com", expiresAt: new Date("2026-12-15T11:59:59Z"), acceptedAt: null };
  const expiresNow = { email: "a@example.com", expiresAt: now, acceptedAt: null };
  assert.equal(invitePreview(null, now), null);
  assert.equal(invitePreview({ invite: used, teamName: "Acme" }, now), null);
  assert.equal(invitePreview({ invite: expired, teamName: "Acme" }, now), null);
  assert.equal(invitePreview({ invite: expiresNow, teamName: "Acme" }, now), null);
});
