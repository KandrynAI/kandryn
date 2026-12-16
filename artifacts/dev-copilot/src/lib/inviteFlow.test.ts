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
  INVITE_LANDING_COPY,
  inviteLandingLinks,
  inviteLandingState,
  inviteRouteView,
  signInUrlFor,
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

// ── The invite landing page (signed out) ─────────────────────────────────────

const signedOut = { isLoaded: true, isSignedIn: false };
const signedIn = { isLoaded: true, isSignedIn: true };

test("a signed-out visitor with an invite link sees the landing page, with the workspace name", () => {
  assert.equal(inviteRouteView(signedOut, "?token=abc123"), "landing");
  const state = inviteLandingState({ status: 200, teamName: "Acme Claims" });
  assert.deepEqual(state, { kind: "ready", teamName: "Acme Claims" });
  assert.equal(INVITE_LANDING_COPY.invited("Acme Claims"), "You've been invited to join Acme Claims");
  // Two buttons, with the words asked for.
  assert.equal(INVITE_LANDING_COPY.createAccount, "Create your account");
  assert.equal(INVITE_LANDING_COPY.haveAccount, "I already have an account");
});

test("a signed-in visitor skips the landing page and goes straight to accept", () => {
  assert.equal(inviteRouteView(signedIn, "?token=abc123"), "accept");
  assert.equal(inviteRouteView(signedIn, ""), "accept");
  // Until Clerk has loaded, neither page is shown.
  assert.equal(inviteRouteView({ isLoaded: false, isSignedIn: undefined }, "?token=abc123"), "loading");
  // Signed out with no token: there is nothing to land on, so sign in as before.
  assert.equal(inviteRouteView(signedOut, ""), "sign-in");
  assert.equal(inviteRouteView(signedOut, "?token=%20"), "sign-in");
});

test("an expired, used or unknown link shows one plain message and nothing about the workspace", () => {
  // The server answers all three with one identical 404 (invitePreview.test.ts).
  assert.deepEqual(inviteLandingState({ status: 404 }), { kind: "unavailable" });
  // A 200 with no usable name is never shown blank.
  assert.deepEqual(inviteLandingState({ status: 200 }), { kind: "unavailable" });
  assert.deepEqual(inviteLandingState({ status: 200, teamName: "  " }), { kind: "unavailable" });
  assert.equal(INVITE_LANDING_COPY.unavailable.sentence, "This invite link cannot be used.");
  // Loading, and a failure to check (server error, network), are their own states.
  assert.deepEqual(inviteLandingState(null), { kind: "loading" });
  assert.deepEqual(inviteLandingState({ status: 500 }), { kind: "error" });
  assert.deepEqual(inviteLandingState({ status: 0 }), { kind: "error" });
});

test("the landing page's dead-link words match the server's failure copy", () => {
  const copy = readFileSync(path.join(here, "../../../api-server/src/services/failureCopy.ts"), "utf8");
  assert.ok(copy.includes(INVITE_LANDING_COPY.unavailable.sentence));
  assert.ok(copy.includes(INVITE_LANDING_COPY.unavailable.action));
});

test("both landing buttons return to the accept page after sign-up and after sign-in", () => {
  const links = inviteLandingLinks("abc123", base);
  const accept = { url: "/invite?token=abc123", invite: true };
  for (const href of [links.signUp, links.signIn]) {
    const u = new URL(href, origin);
    // Straight through: the sign-up or sign-in page reads its return from the query.
    assert.deepEqual(afterAuthUrl(u.search, null, origin, base), accept, href);
    // After an email verification step that dropped the query, the tab's saved return still holds.
    assert.deepEqual(afterAuthUrl("", accept.url, origin, base), accept, href);
  }
  assert.equal(new URL(links.signUp, origin).pathname, "/sign-up");
  assert.equal(new URL(links.signIn, origin).pathname, "/sign-in");
  // And under a base path.
  const based = inviteLandingLinks("abc123", "/app");
  assert.deepEqual(afterAuthUrl(new URL(based.signIn, origin).search, null, origin, "/app"), { url: "/app/invite?token=abc123", invite: true });
  assert.deepEqual(afterAuthUrl(new URL(based.signUp, origin).search, null, origin, "/app"), { url: "/app/invite?token=abc123", invite: true });
  // A token with characters that need escaping survives the round trip.
  const odd = inviteLandingLinks("a&b=c", base);
  assert.deepEqual(afterAuthUrl(new URL(odd.signUp, origin).search, null, origin, base), {
    url: `/invite?token=${encodeURIComponent("a&b=c")}`,
    invite: true,
  });
  assert.equal(signInUrlFor("/invite?token=x", ""), `/sign-in?redirect_url=${encodeURIComponent("/invite?token=x")}`);
});

test("the invite route sends signed-out visitors to the landing page, not straight to sign-in", () => {
  const app = read("App.tsx");
  assert.match(app, /<Route path="\/invite" component=\{InviteRoute\} \/>/);
  assert.doesNotMatch(app, /<RequireAuth><AcceptInvitePage \/><\/RequireAuth>/);
  assert.match(app, /inviteRouteView\(/);
});

test("the landing page shows the workspace name only, from tokens only", () => {
  const page = read("pages/InviteLandingPage.tsx");
  // Nothing about members, emails, roles or the inviter.
  assert.doesNotMatch(page, /\.email|\.role|members|invitedBy|expiresAt/);
  assert.match(page, /state\.teamName/);
  // Colours from the token set (white text on the blue button is the existing pattern).
  const colours = page.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
  assert.deepEqual([...new Set(colours)], ["#fff"]);
  // The token never goes to a log or the console.
  assert.doesNotMatch(page, /console\./);
});
