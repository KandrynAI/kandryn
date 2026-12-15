import { useCallback, useEffect, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useClerk } from "@clerk/react";
import {
  acceptTeamInvite,
  ApiError,
  fetchPendingInvites,
  lookupTeamInvite,
  type InviteLookup,
  type PendingInvite,
} from "@/services/api";
import { failureFromBody, type ServerFailure } from "@/lib/runFailures";
import {
  INVITE_RETURN_KEY,
  INVITE_STATE_COPY,
  inviteLookupState,
  inviteTokenFrom,
} from "@/lib/inviteFlow";
import { Logo } from "@/components/Logo";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

const CHECK_FAILED: ServerFailure = {
  sentence: "Kandryn could not check this invite just now.",
  action: "Try again in a moment.",
};

function clearInviteReturn() {
  try {
    sessionStorage.removeItem(INVITE_RETURN_KEY);
  } catch {
    /* storage blocked: nothing to clear */
  }
}

function failureOf(err: unknown): ServerFailure {
  return (err instanceof ApiError ? failureFromBody(err.body) : null) ?? CHECK_FAILED;
}

const roleWord = (role: string) => (role === "admin" ? "an admin" : "a member");

/**
 * The invite page, outside the AppShell. Two ways in:
 * - with `?token=` from the emailed link: names the workspace, checks the
 *   invite against the signed-in account, and accepts it;
 * - without a token (a new teammate with no workspace, sent here because an
 *   invite is waiting for their verified address): lists those invites.
 */
export default function AcceptInvitePage() {
  const token = inviteTokenFrom(useSearch());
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
        {token ? <TokenInvite token={token} /> : <PendingInvites />}
      </div>
    </div>
  );
}

/** Joined: a full page load, so every cached view of the old workspace is dropped. */
function goToDashboard() {
  clearInviteReturn();
  window.location.assign(`${basePath}/dashboard`);
}

function TokenInvite({ token }: { token: string }) {
  const [lookup, setLookup] = useState<InviteLookup | null>(null);
  const [loadError, setLoadError] = useState<ServerFailure | null>(null);
  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState<ServerFailure | null>(null);
  const [alreadyMember, setAlreadyMember] = useState(false);

  const load = useCallback(() => {
    setLookup(null);
    setLoadError(null);
    lookupTeamInvite(token)
      .then(setLookup)
      .catch((err) => setLoadError(failureOf(err)));
  }, [token]);

  useEffect(load, [load]);

  const accept = async () => {
    setAccepting(true);
    setAcceptError(null);
    try {
      await acceptTeamInvite({ token });
      goToDashboard();
    } catch (err) {
      const f = failureOf(err);
      if (err instanceof ApiError && (err.body as { failure?: { code?: string } })?.failure?.code === "invite_already_member") {
        setAlreadyMember(true);
      }
      setAcceptError(f);
      setAccepting(false);
    }
  };

  if (loadError) {
    return (
      <>
        <Heading>This invite cannot be opened</Heading>
        <Notice failure={loadError} />
        <SecondaryButton onClick={load}>Try again</SecondaryButton>
        <SignOutButton />
      </>
    );
  }
  if (!lookup) return <Muted>Checking your invite…</Muted>;

  const state = inviteLookupState(lookup);
  return (
    <>
      <div style={{ fontSize: 13, color: "var(--c-ink-3)" }}>You have been invited to join</div>
      <Heading>{lookup.teamName}</Heading>
      <p style={{ fontSize: 13, color: "var(--c-ink-3)", lineHeight: 1.5, margin: "0 0 20px" }}>
        You will join as {roleWord(lookup.role)}. Once you accept, {lookup.teamName} is the workspace you see.
      </p>
      {state.kind !== "ready" ? (
        <>
          <Notice failure={INVITE_STATE_COPY[state.kind]} />
          <SignOutButton />
        </>
      ) : (
        <>
          {acceptError && <Notice failure={acceptError} />}
          {alreadyMember ? (
            <PrimaryButton onClick={goToDashboard}>Go to your dashboard</PrimaryButton>
          ) : (
            <PrimaryButton onClick={accept} disabled={accepting}>
              {accepting ? "Joining…" : `Join ${lookup.teamName}`}
            </PrimaryButton>
          )}
          <SignOutButton />
        </>
      )}
    </>
  );
}

function PendingInvites() {
  const [, navigate] = useLocation();
  const [invites, setInvites] = useState<PendingInvite[] | null>(null);
  const [loadError, setLoadError] = useState<ServerFailure | null>(null);
  const [joining, setJoining] = useState<number | null>(null);
  const [acceptError, setAcceptError] = useState<ServerFailure | null>(null);

  const load = useCallback(() => {
    setInvites(null);
    setLoadError(null);
    fetchPendingInvites()
      .then((r) => setInvites(r.invites))
      .catch((err) => setLoadError(failureOf(err)));
  }, []);

  useEffect(load, [load]);

  const join = async (invite: PendingInvite) => {
    setJoining(invite.id);
    setAcceptError(null);
    try {
      await acceptTeamInvite({ inviteId: invite.id });
      goToDashboard();
    } catch (err) {
      setAcceptError(failureOf(err));
      setJoining(null);
      load();
    }
  };

  if (loadError) {
    return (
      <>
        <Heading>Your invites</Heading>
        <Notice failure={loadError} />
        <SecondaryButton onClick={load}>Try again</SecondaryButton>
      </>
    );
  }
  if (!invites) return <Muted>Looking for invites to your email address…</Muted>;

  if (invites.length === 0) {
    return (
      <>
        <Heading>No invites waiting</Heading>
        <p style={{ fontSize: 13, color: "var(--c-ink-3)", lineHeight: 1.5, margin: "0 0 20px" }}>
          There are no open invites for the email address on your account. If you expected one, ask the person who
          invited you to resend it, or open the link in the invite email.
        </p>
        <PrimaryButton onClick={() => navigate("/setup")}>Create a workspace instead</PrimaryButton>
        <SignOutButton />
      </>
    );
  }

  return (
    <>
      <Heading>{invites.length === 1 ? "You have an invite" : "You have invites"}</Heading>
      <p style={{ fontSize: 13, color: "var(--c-ink-3)", lineHeight: 1.5, margin: "0 0 16px" }}>
        These workspaces invited the email address on your account.
      </p>
      {acceptError && <Notice failure={acceptError} />}
      <InviteList invites={invites} joining={joining} onJoin={join} />
      <button
        onClick={() => navigate("/setup")}
        style={{ ...linkButton, marginTop: 12 }}
      >
        Create a separate workspace instead
      </button>
    </>
  );
}

/** One row per pending invite, with a Join button. Shared with the create-workspace page. */
export function InviteList({
  invites,
  joining,
  onJoin,
}: {
  invites: PendingInvite[];
  joining: number | null;
  onJoin: (invite: PendingInvite) => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {invites.map((inv) => (
        <div
          key={inv.id}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            border: "1px solid var(--c-border)",
            padding: "10px 12px",
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: "var(--c-ink)" }}>{inv.teamName}</div>
            <div style={{ fontSize: 12, color: "var(--c-ink-3)" }}>
              As {roleWord(inv.role)} · expires {new Date(inv.expiresAt).toLocaleDateString()}
            </div>
          </div>
          <button
            onClick={() => onJoin(inv)}
            disabled={joining != null}
            style={{ ...primaryButton, width: "auto", padding: "8px 14px", opacity: joining != null ? 0.7 : 1 }}
          >
            {joining === inv.id ? "Joining…" : "Join"}
          </button>
        </div>
      ))}
    </div>
  );
}

const primaryButton: React.CSSProperties = {
  width: "100%",
  background: "var(--c-blue)",
  color: "#fff",
  border: "none",
  padding: "12px 16px",
  fontSize: 14,
  fontWeight: 700,
  cursor: "pointer",
};

const linkButton: React.CSSProperties = {
  width: "100%",
  background: "transparent",
  color: "var(--c-blue)",
  border: "none",
  padding: "10px 16px",
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
};

function Heading({ children }: { children: React.ReactNode }) {
  return (
    <h1 style={{ fontSize: 22, fontWeight: 800, color: "var(--c-ink)", margin: "4px 0 8px", letterSpacing: "-0.01em" }}>
      {children}
    </h1>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 13, color: "var(--c-ink-3)" }}>{children}</div>;
}

/** A refusal or failure, in the server's words. Amber: a caution, never red. */
function Notice({ failure }: { failure: ServerFailure }) {
  return (
    <div
      role="status"
      style={{
        fontSize: 13,
        lineHeight: 1.5,
        color: "var(--c-amber)",
        background: "var(--c-amber-bg)",
        border: "1px solid var(--c-border)",
        padding: "8px 12px",
        marginBottom: 16,
      }}
    >
      {failure.sentence} {failure.action}
    </div>
  );
}

function PrimaryButton({ children, onClick, disabled }: { children: React.ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button onClick={onClick} disabled={disabled} style={{ ...primaryButton, opacity: disabled ? 0.7 : 1, cursor: disabled ? "default" : "pointer" }}>
      {children}
    </button>
  );
}

function SecondaryButton({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button onClick={onClick} style={{ ...primaryButton, background: "var(--c-bg)", color: "var(--c-blue)", border: "1px solid var(--c-border)" }}>
      {children}
    </button>
  );
}

function SignOutButton() {
  const { signOut } = useClerk();
  const [, navigate] = useLocation();
  return (
    <button
      // The invite return is kept, so signing in with the invited address lands back here.
      onClick={() => signOut(() => navigate("/sign-in"))}
      style={{ ...linkButton, marginTop: 8 }}
    >
      Sign in with a different account
    </button>
  );
}
