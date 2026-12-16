import { useCallback, useEffect, useState } from "react";
import { useSearch } from "wouter";
import { previewTeamInvite } from "@/services/api";
import {
  INVITE_LANDING_COPY,
  inviteLandingLinks,
  inviteLandingState,
  inviteTokenFrom,
  type InviteLandingState,
} from "@/lib/inviteFlow";
import { Logo } from "@/components/Logo";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

/**
 * Where an invite link lands for someone who is not signed in. Needs no
 * sign-in: it shows the workspace name of an open invite (and nothing else),
 * then two equal ways on, each of which returns to the accept page. A link
 * that is unknown, used or expired shows one plain message and nothing about
 * a workspace. Accepting itself is unchanged: the accept page, signed in, with
 * the verified-email check. The logic lives in lib/inviteFlow.ts.
 */
export default function InviteLandingPage() {
  const token = inviteTokenFrom(useSearch()) ?? "";
  const [result, setResult] = useState<{ status: number; teamName?: string } | null>(null);

  const load = useCallback(() => {
    setResult(null);
    previewTeamInvite(token)
      .then(setResult)
      // A network failure is a failure to check, not a dead link.
      .catch(() => setResult({ status: 0 }));
  }, [token]);

  useEffect(load, [load]);

  const state = inviteLandingState(result);
  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        background: "var(--c-surface)",
        padding: 24,
        fontFamily: "var(--font-sans)",
      }}
    >
      <Logo context="signin" height={28} style={{ marginBottom: 20 }} />
      <div
        style={{
          width: "100%",
          maxWidth: 440,
          background: "var(--c-bg)",
          border: "1px solid var(--c-border)",
          padding: 28,
        }}
      >
        <Body state={state} token={token} onRetry={load} />
      </div>
    </div>
  );
}

function Body({ state, token, onRetry }: { state: InviteLandingState; token: string; onRetry: () => void }) {
  if (state.kind === "loading") {
    return <div style={{ fontSize: 13, color: "var(--c-ink-3)" }} role="status">{INVITE_LANDING_COPY.loading}</div>;
  }
  if (state.kind === "unavailable") {
    return (
      <>
        <Heading>{INVITE_LANDING_COPY.unavailable.sentence}</Heading>
        <p style={paragraph}>{INVITE_LANDING_COPY.unavailable.action}</p>
      </>
    );
  }
  if (state.kind === "error") {
    return (
      <>
        <Heading>{INVITE_LANDING_COPY.checkFailed.sentence}</Heading>
        <p style={paragraph}>{INVITE_LANDING_COPY.checkFailed.action}</p>
        <button onClick={onRetry} style={{ ...button, background: "var(--c-bg)", color: "var(--c-blue)", border: "1px solid var(--c-border)" }}>
          Try again
        </button>
      </>
    );
  }
  const links = inviteLandingLinks(token, basePath);
  return (
    <>
      <Heading>{INVITE_LANDING_COPY.invited(state.teamName)}</Heading>
      <p style={paragraph}>{INVITE_LANDING_COPY.intro}</p>
      {/* Two equal choices: same size, same weight, neither hidden in a footer. */}
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <a href={links.signUp} style={button}>{INVITE_LANDING_COPY.createAccount}</a>
        <a href={links.signIn} style={button}>{INVITE_LANDING_COPY.haveAccount}</a>
      </div>
    </>
  );
}

const paragraph: React.CSSProperties = { fontSize: 13, color: "var(--c-ink-3)", lineHeight: 1.5, margin: "0 0 20px" };

const button: React.CSSProperties = {
  display: "block",
  boxSizing: "border-box",
  width: "100%",
  textAlign: "center",
  textDecoration: "none",
  background: "var(--c-blue)",
  color: "#fff",
  border: "1px solid var(--c-blue)",
  padding: "12px 16px",
  fontSize: 14,
  fontWeight: 700,
  cursor: "pointer",
};

function Heading({ children }: { children: React.ReactNode }) {
  return (
    <h1 style={{ fontSize: 22, fontWeight: 800, color: "var(--c-ink)", margin: "4px 0 8px", letterSpacing: "-0.01em" }}>
      {children}
    </h1>
  );
}
