import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import {
  acceptTeamInvite,
  bootstrapTeam,
  createTeamInvite,
  fetchPendingInvites,
  ApiError,
  type PendingInvite,
  type TeamInfo,
} from "@/services/api";
import { useToast } from "@/hooks/use-toast";
import { Logo } from "@/components/Logo";
import { InviteList } from "@/pages/AcceptInvitePage";
import { failureFromBody, failureOrMessage } from "@/lib/runFailures";
import { inviteSendToast } from "@/lib/inviteFlow";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

/** First-run workspace onboarding (rendered outside the AppShell). */
export default function TeamSetupPage() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [team, setTeam] = useState<TeamInfo | null>(null);

  // Step 2 (optional invite)
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "member">("member");
  const [inviting, setInviting] = useState(false);

  // An invited teammate who arrives here must see the invite before the
  // create-workspace form. Null while loading or when it could not be read:
  // the form still works, and creating a workspace stays possible.
  const [pending, setPending] = useState<PendingInvite[] | null>(null);
  const [joining, setJoining] = useState<number | null>(null);
  useEffect(() => {
    fetchPendingInvites()
      .then((r) => setPending(r.invites))
      .catch(() => setPending([]));
  }, []);

  const join = async (invite: PendingInvite) => {
    setJoining(invite.id);
    try {
      await acceptTeamInvite({ inviteId: invite.id });
      // A full load, so nothing cached from before the join survives.
      window.location.assign(`${basePath}/dashboard`);
    } catch (err) {
      const f = err instanceof ApiError ? failureFromBody(err.body) : null;
      toast({
        title: f?.sentence ?? "Could not join the workspace",
        description: f?.action ?? "Try again in a moment.",
        variant: "destructive",
      });
      setJoining(null);
      fetchPendingInvites()
        .then((r) => setPending(r.invites))
        .catch(() => setPending([]));
    }
  };

  const create = async () => {
    setCreating(true);
    try {
      const res = await bootstrapTeam(name.trim() || undefined);
      setTeam(res.team);
    } catch (err) {
      toast({
        title: "Could not create workspace",
        description: err instanceof ApiError ? err.message : "Try again.",
        variant: "destructive",
      });
    } finally {
      setCreating(false);
    }
  };

  const invite = async () => {
    if (!team || !email.trim()) return;
    setInviting(true);
    try {
      const result = await createTeamInvite(team.id, email.trim(), role);
      const t = inviteSendToast(email.trim(), result, false);
      toast({ title: t.title, description: t.description });
      // When the email did not go out, stay: the admin needs the invite list to copy the link.
      navigate(result.emailSent ? "/dashboard" : "/settings?tab=workspace");
    } catch (err) {
      toast({
        title: "Could not send invite",
        description: err instanceof ApiError ? failureOrMessage(err.body, err.message) : "Try again.",
        variant: "destructive",
      });
    } finally {
      setInviting(false);
    }
  };

  const inputStyle: React.CSSProperties = { width: "100%", padding: "10px 12px", fontSize: 14, border: "1px solid #d4dbe5", background: "#fff", color: "#161b24" };
  const primaryBtn: React.CSSProperties = { width: "100%", background: "#1a4fd6", color: "#fff", border: "none", padding: "12px 16px", fontSize: 14, fontWeight: 700, cursor: "pointer" };

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", background: "#eceff4", padding: 24, fontFamily: "'Archivo', system-ui, sans-serif" }}>
      <Logo context="signin" height={28} style={{ marginBottom: 20 }} />
      <div style={{ width: "100%", maxWidth: 440, background: "#fff", border: "2px solid color-mix(in srgb, #161b24 38%, transparent)", padding: 28 }}>
        {!team && pending && pending.length > 0 && (
          <div style={{ marginBottom: 24, paddingBottom: 20, borderBottom: "1px solid #d4dbe5" }}>
            <h1 style={{ fontSize: 20, fontWeight: 800, color: "#161b24", margin: 0 }}>
              {pending.length === 1 ? "You have an invite" : "You have invites"}
            </h1>
            <p style={{ fontSize: 13, color: "#3c4553", lineHeight: 1.5, margin: "8px 0 14px" }}>
              These workspaces invited the email address on your account. Join one, or create your own below.
            </p>
            <InviteList invites={pending} joining={joining} onJoin={join} />
          </div>
        )}
        {!team && pending === null ? (
          <div style={{ fontSize: 13, color: "#3c4553" }}>Loading…</div>
        ) : !team ? (
          <>
            <h1 style={{ fontSize: 20, fontWeight: 800, color: "#161b24", margin: 0 }}>Create your workspace</h1>
            <p style={{ fontSize: 13, color: "#3c4553", lineHeight: 1.5, margin: "8px 0 18px" }}>Give your team a name. You can invite members next.</p>
            <label style={{ fontSize: 12, fontWeight: 600, color: "#161b24", display: "block", marginBottom: 6 }}>Workspace name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Engineering" style={{ ...inputStyle, marginBottom: 16 }} />
            <button onClick={create} disabled={creating} style={{ ...primaryBtn, opacity: creating ? 0.7 : 1 }}>
              {creating ? "Creating…" : "Create workspace"}
            </button>
          </>
        ) : (
          <>
            <h1 style={{ fontSize: 20, fontWeight: 800, color: "#161b24", margin: 0 }}>Invite your first teammate</h1>
            <p style={{ fontSize: 13, color: "#3c4553", lineHeight: 1.5, margin: "8px 0 18px" }}>
              <strong>{team.name}</strong> is ready. Invite someone now, or skip and do it later.
            </p>
            <label style={{ fontSize: 12, fontWeight: 600, color: "#161b24", display: "block", marginBottom: 6 }}>Email</label>
            <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teammate@company.com" style={{ ...inputStyle, marginBottom: 12 }} />
            <label style={{ fontSize: 12, fontWeight: 600, color: "#161b24", display: "block", marginBottom: 6 }}>Role</label>
            <select value={role} onChange={(e) => setRole(e.target.value as "admin" | "member")} style={{ ...inputStyle, marginBottom: 16 }}>
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
            <button onClick={invite} disabled={inviting || !email.trim()} style={{ ...primaryBtn, opacity: inviting || !email.trim() ? 0.7 : 1 }}>
              {inviting ? "Sending…" : "Send invite"}
            </button>
            <button onClick={() => navigate("/dashboard")} style={{ width: "100%", background: "transparent", color: "#1a4fd6", border: "none", padding: "12px 16px", fontSize: 13, fontWeight: 600, cursor: "pointer", marginTop: 8 }}>
              Skip for now
            </button>
          </>
        )}
      </div>
    </div>
  );
}
