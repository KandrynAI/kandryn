/**
 * The invite flow's client rules, kept pure so they can be tested (a `.tsx`
 * cannot be).
 *
 * The problem this solves: an invited person who is not signed in is sent to
 * sign-in by `RedirectToSignIn`, which adds `redirect_url` (the invite page,
 * token included). The sign-in and sign-up components used to set
 * `forceRedirectUrl` to the dashboard, and a force redirect wins over
 * `redirect_url`, so the person landed on the dashboard, had no workspace, and
 * was sent to create their own. The invite was never seen.
 */

/** Where a pending return to the invite page is kept, for this tab only. */
export const INVITE_RETURN_KEY = "kandryn.inviteReturn";

/**
 * The query parameters Clerk carries a return address in. `redirect_url` is
 * what `RedirectToSignIn` adds; the two force parameters are what a sign-in
 * page passes to its own "sign up" link (and the reverse), so the return
 * survives a switch between the two.
 */
const RETURN_PARAMS = [
  "redirect_url",
  "sign_up_force_redirect_url",
  "sign_in_force_redirect_url",
  "sign_up_fallback_redirect_url",
  "sign_in_fallback_redirect_url",
] as const;

/**
 * The invite page address in `url`, as a path plus query, when it is one:
 * same origin as the app and exactly the invite page. Anything else is null,
 * so this can never become an open redirect.
 */
export function asInviteReturn(url: string | null | undefined, origin: string, basePath: string): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url, origin);
  } catch {
    return null;
  }
  if (parsed.origin !== origin) return null;
  if (parsed.pathname !== `${basePath}/invite` && parsed.pathname !== `${basePath}/invite/`) return null;
  return `${basePath}/invite${parsed.search}`;
}

/** The invite return carried in a sign-in or sign-up page's query string, if any. */
export function inviteReturnFrom(search: string, origin: string, basePath: string): string | null {
  const params = new URLSearchParams(search);
  for (const name of RETURN_PARAMS) {
    const found = asInviteReturn(params.get(name), origin, basePath);
    if (found) return found;
  }
  return null;
}

/**
 * Where sign-in or sign-up should send the person once they are through,
 * including after an email verification step. The query string wins; failing
 * that, the return saved earlier in this tab (Clerk's verification step can
 * drop the query string); failing both, the dashboard, as before.
 */
export function afterAuthUrl(
  search: string,
  saved: string | null,
  origin: string,
  basePath: string,
): { url: string; invite: boolean } {
  const fromQuery = inviteReturnFrom(search, origin, basePath);
  if (fromQuery) return { url: fromQuery, invite: true };
  const fromSaved = asInviteReturn(saved, origin, basePath);
  if (fromSaved) return { url: fromSaved, invite: true };
  return { url: `${basePath}/dashboard`, invite: false };
}

/** The sign-up address that keeps the invite return, for the "create your account" link. */
export function signUpUrlFor(inviteReturn: string, basePath: string): string {
  return `${basePath}/sign-up?redirect_url=${encodeURIComponent(inviteReturn)}`;
}

/** The token on the invite page's own query string, or null. */
export function inviteTokenFrom(search: string): string | null {
  const token = new URLSearchParams(search).get("token");
  return token && token.trim() ? token.trim() : null;
}

/**
 * Where a signed-in person with no workspace goes: their pending invites when
 * there are any, the create-workspace page otherwise. When the invites could
 * not be read, the create-workspace page, which shows them itself once it can.
 */
export function noWorkspaceDestination(pendingCount: number | null): "/invite" | "/setup" {
  return pendingCount != null && pendingCount > 0 ? "/invite" : "/setup";
}

export type InviteLookupState =
  | { kind: "ready" }
  | { kind: "accepted" }
  | { kind: "expired" }
  | { kind: "unverified" }
  | { kind: "mismatch" };

/**
 * What the accept page shows for a looked-up invite. Order matters: a used or
 * expired invite says so whoever is signed in, and only an open invite is
 * checked against the account.
 */
export function inviteLookupState(lookup: {
  status: "pending" | "accepted" | "expired";
  emailMatches: boolean;
  emailVerified: boolean;
}): InviteLookupState {
  if (lookup.status === "accepted") return { kind: "accepted" };
  if (lookup.status === "expired") return { kind: "expired" };
  if (!lookup.emailVerified) return { kind: "unverified" };
  if (!lookup.emailMatches) return { kind: "mismatch" };
  return { kind: "ready" };
}

/** The words for each state that is not "ready". The same sentences the server's failureCopy sends. */
export const INVITE_STATE_COPY: Record<Exclude<InviteLookupState["kind"], "ready">, { sentence: string; action: string }> = {
  accepted: {
    sentence: "This invite has already been used.",
    action: "Sign in with the account that accepted it, or ask for a new invite.",
  },
  expired: {
    sentence: "This invite has expired.",
    action: "Ask the person who invited you to send it again.",
  },
  unverified: {
    sentence: "Your account has no verified email address yet.",
    action: "Verify your email address, then open the invite again.",
  },
  mismatch: {
    sentence: "This invite was sent to a different email address than the one on your account.",
    action: "Sign in with the address the invite was sent to, or ask for an invite to this one.",
  },
};

export type InviteDisplayStatus = "pending" | "accepted" | "expired";

/** How an admin's invite list labels each invite. */
export function inviteStatusLabel(status: InviteDisplayStatus): string {
  return status === "pending" ? "Pending" : status === "accepted" ? "Accepted" : "Expired";
}

/** Which admin actions an invite offers. A used invite offers none. */
export function inviteActions(status: InviteDisplayStatus): { copyLink: boolean; resend: boolean; cancel: boolean } {
  if (status === "accepted") return { copyLink: false, resend: false, cancel: false };
  if (status === "expired") return { copyLink: false, resend: true, cancel: true };
  return { copyLink: true, resend: true, cancel: true };
}

/** The admin's toast after creating or resending an invite. Never "Invite sent" unless it was. */
export function inviteSendToast(
  email: string,
  result: { emailSent: boolean; failure: { sentence: string; action: string } | null },
  resend: boolean,
): { title: string; description: string; warn: boolean } {
  if (result.emailSent) {
    return { title: resend ? "Invite email sent again" : "Invite sent", description: email, warn: false };
  }
  const f = result.failure ?? {
    sentence: "The invite was saved, but the email could not be sent.",
    action: "Copy the invite link and send it yourself, or resend the email from the invite list.",
  };
  return { title: f.sentence, description: `${email}. ${f.action}`, warn: true };
}

/** The sign-in address that keeps the invite return, for "I already have an account". */
export function signInUrlFor(inviteReturn: string, basePath: string): string {
  return `${basePath}/sign-in?redirect_url=${encodeURIComponent(inviteReturn)}`;
}

/**
 * What the invite address renders. A signed-in person goes straight to the
 * accept page, with or without a token. A signed-out visitor holding a link
 * sees the landing page, which needs no sign-in. A signed-out visitor with no
 * token has nothing to land on (the pending-invites list is per account), so
 * they sign in as before.
 */
export type InviteRouteView = "loading" | "accept" | "landing" | "sign-in";

export function inviteRouteView(auth: { isLoaded: boolean; isSignedIn: boolean | undefined }, search: string): InviteRouteView {
  if (!auth.isLoaded) return "loading";
  if (auth.isSignedIn) return "accept";
  return inviteTokenFrom(search) ? "landing" : "sign-in";
}

/**
 * The landing page's two ways on. Both carry the invite page as the return,
 * which the sign-in and sign-up pages turn into their force redirect (and save
 * for the tab), so either path, including an email verification step, ends on
 * the accept page.
 */
export function inviteLandingLinks(token: string, basePath: string): { signUp: string; signIn: string } {
  const back = `${basePath}/invite?token=${encodeURIComponent(token)}`;
  return { signUp: signUpUrlFor(back, basePath), signIn: signInUrlFor(back, basePath) };
}

export type InviteLandingState =
  | { kind: "loading" }
  | { kind: "ready"; teamName: string }
  | { kind: "unavailable" }
  | { kind: "error" };

/**
 * The landing page's state from the preview call. A 404 is the server's one
 * answer for a link that is unknown, used or expired; anything else that is
 * not a name is a failure to check, which offers a retry. A 200 without a
 * usable name is treated as unavailable rather than shown blank.
 */
export function inviteLandingState(
  result: { status: number; teamName?: unknown } | null,
): InviteLandingState {
  if (!result) return { kind: "loading" };
  if (result.status === 200) {
    return typeof result.teamName === "string" && result.teamName.trim()
      ? { kind: "ready", teamName: result.teamName }
      : { kind: "unavailable" };
  }
  if (result.status === 404) return { kind: "unavailable" };
  return { kind: "error" };
}

/** The landing page's words. One plain message for a dead link, with nothing about a workspace. */
export const INVITE_LANDING_COPY = {
  invited: (teamName: string) => `You've been invited to join ${teamName}`,
  intro: "Create your account or sign in. You come straight back here to accept the invite.",
  createAccount: "Create your account",
  haveAccount: "I already have an account",
  unavailable: {
    sentence: "This invite link cannot be used.",
    action: "Ask the person who invited you to send a new invite.",
  },
  checkFailed: {
    sentence: "Kandryn could not check this invite just now.",
    action: "Try again in a moment.",
  },
  loading: "Checking your invite…",
} as const;
