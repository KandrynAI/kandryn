import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  afterAuthUrl,
  asInviteReturn,
  inviteActions,
  inviteLookupState,
  inviteReturnFrom,
  inviteSendToast,
  inviteStatusLabel,
  inviteTokenFrom,
  noWorkspaceDestination,
  signUpUrlFor,
  INVITE_STATE_COPY,
} from "./inviteFlow.ts";

const origin = "https://app.kandryn.com";
const base = "";
const inviteHref = `${origin}/invite?token=abc123`;

// What RedirectToSignIn produces when a signed-out person opens the invite link.
const signInSearch = `?redirect_url=${encodeURIComponent(inviteHref)}`;

test("signing in from an invite link returns to the invite page, not the dashboard", () => {
  assert.deepEqual(afterAuthUrl(signInSearch, null, origin, base), { url: "/invite?token=abc123", invite: true });
});

test("signing up from an invite link returns to the invite page", () => {
  // Arrived on sign-up through the "Create your account" link…
  const viaOurLink = new URL(signUpUrlFor("/invite?token=abc123", base), origin).search;
  assert.equal(afterAuthUrl(viaOurLink, null, origin, base).url, "/invite?token=abc123");
  // …or through the sign-in page's own sign-up link, which carries the force param.
  const viaClerk = `?sign_up_force_redirect_url=${encodeURIComponent(inviteHref)}`;
  assert.equal(afterAuthUrl(viaClerk, null, origin, base).url, "/invite?token=abc123");
});

test("an email verification step that drops the query string still returns to the invite", () => {
  assert.deepEqual(afterAuthUrl("", "/invite?token=abc123", origin, base), { url: "/invite?token=abc123", invite: true });
});

test("without an invite, sign-in lands on the dashboard as before", () => {
  assert.deepEqual(afterAuthUrl("", null, origin, base), { url: "/dashboard", invite: false });
  assert.deepEqual(afterAuthUrl(`?redirect_url=${encodeURIComponent(`${origin}/runs/4`)}`, null, origin, base), {
    url: "/dashboard",
    invite: false,
  });
});

test("only this app's invite page is accepted, never another site", () => {
  assert.equal(asInviteReturn("https://evil.example/invite?token=x", origin, base), null);
  assert.equal(asInviteReturn("//evil.example/invite?token=x", origin, base), null);
  assert.equal(asInviteReturn("javascript:alert(1)", origin, base), null);
  assert.equal(asInviteReturn(`${origin}/invitex?token=x`, origin, base), null);
  assert.equal(asInviteReturn(`${origin}/invite/?token=x`, origin, base), "/invite?token=x");
  assert.equal(inviteReturnFrom("?redirect_url=%%%", origin, base), null);
  assert.equal(afterAuthUrl("", "https://evil.example/invite", origin, base).invite, false);
});

test("a base path is honoured", () => {
  assert.equal(asInviteReturn(`${origin}/app/invite?token=x`, origin, "/app"), "/app/invite?token=x");
  assert.equal(asInviteReturn(`${origin}/invite?token=x`, origin, "/app"), null);
});

test("the invite page reads its token", () => {
  assert.equal(inviteTokenFrom("?token=abc"), "abc");
  assert.equal(inviteTokenFrom("?token="), null);
  assert.equal(inviteTokenFrom(""), null);
});

test("a signed-in person with no workspace and a pending invite sees the invite first", () => {
  assert.equal(noWorkspaceDestination(1), "/invite");
  assert.equal(noWorkspaceDestination(0), "/setup");
  assert.equal(noWorkspaceDestination(null), "/setup");
});

test("the accept page states: used and expired first, then the account checks", () => {
  assert.equal(inviteLookupState({ status: "pending", emailMatches: true, emailVerified: true }).kind, "ready");
  assert.equal(inviteLookupState({ status: "accepted", emailMatches: false, emailVerified: true }).kind, "accepted");
  assert.equal(inviteLookupState({ status: "expired", emailMatches: true, emailVerified: true }).kind, "expired");
  assert.equal(inviteLookupState({ status: "pending", emailMatches: false, emailVerified: false }).kind, "unverified");
  assert.equal(inviteLookupState({ status: "pending", emailMatches: false, emailVerified: true }).kind, "mismatch");
  for (const copy of Object.values(INVITE_STATE_COPY)) assert.ok(copy.sentence && copy.action);
});

test("the admin list: statuses and the actions each offers", () => {
  assert.equal(inviteStatusLabel("pending"), "Pending");
  assert.equal(inviteStatusLabel("accepted"), "Accepted");
  assert.equal(inviteStatusLabel("expired"), "Expired");
  assert.deepEqual(inviteActions("pending"), { copyLink: true, resend: true, cancel: true });
  assert.deepEqual(inviteActions("expired"), { copyLink: false, resend: true, cancel: true });
  assert.deepEqual(inviteActions("accepted"), { copyLink: false, resend: false, cancel: false });
});

test("a failed invite email is reported as a failure, never 'Invite sent'", () => {
  const failed = inviteSendToast(
    "ana@example.com",
    {
      emailSent: false,
      failure: {
        sentence: "The invite was saved, but the email could not be sent.",
        action: "Copy the invite link and send it yourself, or resend the email from the invite list.",
      },
    },
    false,
  );
  assert.equal(failed.warn, true);
  assert.doesNotMatch(failed.title, /invite sent/i);
  assert.match(failed.title, /saved/);
  // Even with no failure copy in the body.
  assert.doesNotMatch(inviteSendToast("a@b.c", { emailSent: false, failure: null }, true).title, /invite sent|sent again/i);
  assert.equal(inviteSendToast("a@b.c", { emailSent: true, failure: null }, false).title, "Invite sent");
});

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(path.join(here, "..", p), "utf8");

test("sign-in and sign-up no longer force the dashboard", () => {
  const app = read("App.tsx");
  assert.doesNotMatch(app, /forceRedirectUrl=\{`\$\{basePath\}\/dashboard`\}/);
  assert.match(app, /signUpForceRedirectUrl=\{after\.url\}/);
  assert.match(app, /signInForceRedirectUrl=\{after\.url\}/);
});

test("the accept page names the workspace and no longer promises a switcher", () => {
  const page = read("pages/AcceptInvitePage.tsx");
  assert.doesNotMatch(page, /switch between/i);
  assert.doesNotMatch(page, /a Kandryn team/);
  assert.match(page, /lookup\.teamName/);
});
