import { logger } from "../lib/logger.js";
import type { FailureCopy } from "./failureCopy.js";

/** Where new waitlist signups are emailed (internal team notification). */
const NOTIFY_TO = "arvind.kandula@venakaninfo.com";
/** Where website contact / walkthrough submissions are emailed. */
const CONTACT_TO = ["arvind.kandula@venakaninfo.com", "accounts@venakaninfo.com"];
const LINKEDIN_URL = "https://www.linkedin.com/company/venakan/";
const RESEND_ENDPOINT = "https://api.resend.com/emails";

export interface WaitlistEntry {
  email: string;
  name?: string | null;
  company?: string | null;
  role?: string | null;
}

interface ResendPayload {
  to: string[];
  subject: string;
  text: string;
  html?: string;
  reply_to?: string;
}

/**
 * Low-level send via the Resend HTTP API. Throws on a non-OK response so the
 * caller can log it. Returns `false` (no-op) when RESEND_API_KEY isn't set.
 *
 * Env:
 *   RESEND_API_KEY      — Resend API key
 *   WAITLIST_FROM_EMAIL — verified from address, e.g. "Kandryn <hello@kandryn.com>"
 */
async function sendViaResend(payload: ResendPayload): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    logger.warn("RESEND_API_KEY not set — email skipped");
    return false;
  }
  const from = process.env.WAITLIST_FROM_EMAIL || "Kandryn <hello@kandryn.com>";

  const res = await fetch(RESEND_ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, ...payload }),
    // Bound the call so a slow/unreachable Resend can't hold the request open.
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Resend responded ${res.status}: ${body}`);
  }
  return true;
}

/**
 * Send a team invite email with the accept link (0017 multi-tenancy).
 *
 * Returns whether the email was handed to the mail service: false when the
 * service is not configured, and a throw when it refused. The admin is told
 * either way; "Invite sent" is shown only on true. The link is a credential and
 * is never logged here or by the caller.
 */
export async function sendTeamInvite(to: string, teamName: string, inviteUrl: string): Promise<boolean> {
  const text = [
    `You've been invited to join ${teamName} on Kandryn.`,
    "",
    `Accept the invite: ${inviteUrl}`,
    "",
    "This link expires in 7 days.",
  ].join("\n");
  return sendViaResend({
    to: [to],
    subject: `You've been invited to join ${teamName} on Kandryn`,
    text,
  });
}

/** Internal notification to the team about a new signup. */
export async function sendWaitlistNotification(entry: WaitlistEntry): Promise<void> {
  const text = [
    "New Kandryn waitlist signup",
    "",
    `Email:   ${entry.email}`,
    entry.name ? `Name:    ${entry.name}` : null,
    entry.company ? `Company: ${entry.company}` : null,
    entry.role ? `Role:    ${entry.role}` : null,
    "",
    "— kandryn.com",
  ]
    .filter((l) => l !== null)
    .join("\n");

  await sendViaResend({
    to: [NOTIFY_TO],
    reply_to: entry.email,
    subject: `New waitlist signup: ${entry.email}`,
    text,
  });
}

/** Friendly, branded confirmation to the prospect who just joined. */
export async function sendWaitlistConfirmation(entry: WaitlistEntry): Promise<void> {
  const firstName = (entry.name ?? "").trim().split(/\s+/)[0] || "there";
  const text = [
    `Hi ${firstName},`,
    "",
    "Thanks for joining the Kandryn waitlist — you're on the list! 🎉",
    "",
    "Kandryn is the AI dev team that ships your backlog: it connects to your PLMs and",
    "code repositories, picks up open work autonomously, and hands you the authority to",
    "review and deploy — cutting delivery time on routine work from days to minutes.",
    "",
    "We're launching on 2 July 2026 and will email you the moment early access opens.",
    "",
    `Follow our journey on LinkedIn: ${LINKEDIN_URL}`,
    "",
    "Powered by Venakan Info Solutions",
  ].join("\n");

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#0C1E2E;font-family:Segoe UI,Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0C1E2E;padding:32px 16px;">
      <tr><td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#0E2841;border:1px solid #1A3D58;border-radius:16px;overflow:hidden;">
          <tr><td style="padding:28px 32px 8px;">
            <div style="font-size:18px;font-weight:700;color:#F2F2F2;letter-spacing:-0.01em;">Blue&nbsp;Mantis</div>
          </td></tr>
          <tr><td style="padding:8px 32px 0;">
            <h1 style="margin:0;color:#F2F2F2;font-size:24px;line-height:1.25;">You're on the waitlist 🎉</h1>
            <p style="margin:14px 0 0;color:#B0C4D8;font-size:15px;line-height:1.6;">
              Hi ${escapeHtml(firstName)}, thanks for joining! Blue&nbsp;Mantis is the AI dev team that ships your backlog —
              it connects to your <strong style="color:#F2F2F2;">PLMs and code repositories</strong>, picks up open work
              <strong style="color:#F2F2F2;">autonomously</strong>, and hands you the authority to
              <strong style="color:#F2F2F2;">review&nbsp;&amp;&nbsp;deploy</strong> — turning days of routine work into minutes.
            </p>
          </td></tr>
          <tr><td style="padding:20px 32px 0;">
            <table role="presentation" cellpadding="0" cellspacing="0" style="background:#143552;border-radius:10px;width:100%;">
              <tr><td style="padding:14px 18px;color:#B0C4D8;font-size:14px;">
                🚀 Launching <strong style="color:#02B8A0;">2&nbsp;July&nbsp;2026</strong>. We'll email you the moment early access opens.
              </td></tr>
            </table>
          </td></tr>
          <tr><td style="padding:22px 32px 4px;" align="center">
            <a href="${LINKEDIN_URL}" style="display:inline-block;background:#0A66C2;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:11px 20px;border-radius:10px;">Follow us on LinkedIn</a>
          </td></tr>
          <tr><td style="padding:24px 32px 28px;border-top:1px solid #1A3D58;margin-top:16px;">
            <p style="margin:16px 0 0;color:#607D93;font-size:12px;line-height:1.5;text-align:center;">
              Powered by <strong style="color:#02B8A0;">Venakan Info Solutions</strong><br/>
              You're receiving this because you joined the waitlist at kandryn.com
            </p>
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;

  await sendViaResend({
    to: [entry.email],
    subject: "You're on the Kandryn waitlist 🎉",
    text,
    html,
  });
}

export interface ContactSubmission {
  type: "request-access" | "walkthrough";
  name: string;
  email: string;
  company: string;
  teamSize?: string | null;
  preferredTime?: string | null;
  message?: string | null;
}

/**
 * Notify the team about a website "Request access" or "Book a walkthrough"
 * submission. Sends to both internal recipients; reply-to is the prospect.
 * Returns false when the mail service is not configured: nothing is stored, so
 * an unsent submission is a lost lead and the caller must not report success.
 */
export async function sendContactEmail(sub: ContactSubmission): Promise<boolean> {
  const label = sub.type === "walkthrough" ? "Book a walkthrough" : "Request access";
  const text = [
    `New Kandryn ${label} submission`,
    "",
    `Name:    ${sub.name}`,
    `Email:   ${sub.email}`,
    `Company: ${sub.company}`,
    sub.teamSize ? `Team size:      ${sub.teamSize}` : null,
    sub.preferredTime ? `Preferred time: ${sub.preferredTime}` : null,
    sub.message ? `\nMessage:\n${sub.message}` : null,
    "",
    "— kandryn.com",
  ]
    .filter((l) => l !== null)
    .join("\n");

  return sendViaResend({
    to: CONTACT_TO,
    reply_to: sub.email,
    subject: `${label}: ${sub.company} (${sub.email})`,
    text,
  });
}

const APP_BASE = process.env.APP_BASE_URL || "https://app.kandryn.com";

/** Notify the run owner that a scheduled run finished (§5.5). */
export async function sendRunCompleted(
  to: string,
  d: { itemTitle: string; itemKey?: string | null; runId: number; agentCount: number; topScore?: number | null; prUrl?: string | null },
): Promise<void> {
  const text = [
    "Your scheduled Kandryn run finished.",
    "",
    `Work item: ${d.itemKey ? `${d.itemKey} — ` : ""}${d.itemTitle}`,
    `Agents: ${d.agentCount}${d.topScore != null ? `, top score ${d.topScore}/10` : ""}`,
    d.prUrl ? `Pull request: ${d.prUrl}` : "Suggestions are ready for your review.",
    "",
    `Review the run: ${APP_BASE}/runs/${d.runId}`,
    "",
    "— kandryn.com",
  ].join("\n");
  await sendViaResend({ to: [to], subject: `Run finished: ${d.itemTitle}`, text });
}

/**
 * The body of the run-failed email. Takes the fixed `{ sentence, action }` for
 * the failure (`services/failureCopy.ts`), never the error itself: `runs.error`
 * can hold SQL, a user id or a provider's reply, and email leaves our hands.
 */
export function runFailedText(d: { itemTitle: string; runId: number; failure: FailureCopy }): string {
  return [
    "Your scheduled Kandryn run did not complete.",
    "",
    `Work item: ${d.itemTitle}`,
    `Reason: ${d.failure.sentence}`,
    `What to do: ${d.failure.action}`,
    "",
    `Details: ${APP_BASE}/runs/${d.runId}`,
    "",
    "— kandryn.com",
  ].join("\n");
}

/** Notify the run owner that a scheduled run failed (§5.5). */
export async function sendRunFailed(
  to: string,
  d: { itemTitle: string; runId: number; failure: FailureCopy },
): Promise<void> {
  await sendViaResend({ to: [to], subject: `Run failed: ${d.itemTitle}`, text: runFailedText(d) });
}

/**
 * Notify the run owner that a scheduled run PARKED for review (Phase 4): its
 * plan scored below the confidence threshold, so generation did not start and
 * it waits for a human decision (no auto-approval, no retry).
 */
export async function sendRunParked(
  to: string,
  d: { itemTitle: string; itemKey?: string | null; runId: number; reason: string; confidencePct?: number | null },
): Promise<void> {
  const text = [
    "Your scheduled Kandryn run paused for review before generating code.",
    "",
    `Work item: ${d.itemKey ? `${d.itemKey} — ` : ""}${d.itemTitle}`,
    d.confidencePct != null ? `Plan confidence: ${d.confidencePct}% (below your project threshold)` : "Plan confidence is below your project threshold.",
    `Why: ${d.reason}`,
    "",
    "No code was generated. It will wait for your decision — approve, edit, or reject:",
    `${APP_BASE}/runs/${d.runId}`,
    "",
    "— kandryn.com",
  ].join("\n");
  await sendViaResend({ to: [to], subject: `Run needs review: ${d.itemTitle}`, text });
}

/**
 * A scheduled run was held because its run-order check found something the
 * scheduling user never saw. Unlike a parked run there is nothing to approve
 * in place: the blocker has to be dealt with, or the run started again.
 */
export async function sendRunHeld(
  to: string,
  d: { itemTitle: string; itemKey?: string | null; runId: number; newFindings: string[] },
): Promise<void> {
  const text = [
    "Your scheduled Kandryn run was held before it started.",
    "",
    `Work item: ${d.itemKey ? `${d.itemKey} — ` : ""}${d.itemTitle}`,
    "",
    "Since you scheduled it, the run order changed. These are new:",
    ...d.newFindings.map((f) => `  • ${f}`),
    "",
    "No code was generated and nothing was committed. Review the run, clear the",
    "blocker or start it again once the order is right:",
    `${APP_BASE}/runs/${d.runId}`,
    "",
    "— kandryn.com",
  ].join("\n");
  await sendViaResend({ to: [to], subject: `Run held: ${d.itemTitle}`, text });
}

/**
 * A scheduled run held at dispatch for a reason that is not the run order:
 * another run on the item was in progress, or the person who scheduled it has
 * left the project's workspace. The wording is failureCopy's, never raw text.
 */
export async function sendScheduledRunHeld(
  to: string[],
  d: { itemTitle: string; itemKey?: string | null; runId: number; failure: FailureCopy; forAdmins: boolean },
): Promise<void> {
  if (to.length === 0) return;
  const text = [
    d.forAdmins ? "A scheduled Kandryn run in your workspace was held before it started." : "Your scheduled Kandryn run was held before it started.",
    "",
    `Work item: ${d.itemKey ? `${d.itemKey} — ` : ""}${d.itemTitle}`,
    "",
    d.failure.sentence,
    d.failure.action,
    "",
    "No code was generated and nothing was committed:",
    `${APP_BASE}/runs/${d.runId}`,
    "",
    "— kandryn.com",
  ].join("\n");
  await sendViaResend({ to, subject: `Run held: ${d.itemTitle}`, text });
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

let alertAddressWarned = false;

/**
 * The internal model-check alert (0055), to the platform operator at
 * PLATFORM_ALERT_EMAIL. Model ids appear in it on purpose: it never goes to a
 * customer. With the address unset it logs a warning once per instance and
 * sends nothing. Returns whether it was handed to the mail service.
 */
export async function sendPlatformAlert(subject: string, text: string): Promise<boolean> {
  const to = process.env.PLATFORM_ALERT_EMAIL?.trim();
  if (!to) {
    if (!alertAddressWarned) {
      logger.warn("PLATFORM_ALERT_EMAIL not set: model check alerts are logged only");
      alertAddressWarned = true;
    }
    return false;
  }
  return sendViaResend({ to: [to], subject, text });
}
