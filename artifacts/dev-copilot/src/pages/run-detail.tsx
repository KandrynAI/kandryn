import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { ArrowLeft, ExternalLink, Loader2, RotateCcw, ChevronDown, ChevronRight, FileText, FileCheck, Copy, GitPullRequest, ShieldCheck, ShieldAlert, ShieldX, Check, X, AlertCircle, AlertTriangle, ThumbsUp, Eye, Network, Upload, Zap, Wand2 } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { formatDistanceToNow } from "date-fns";
import { TestStage } from "@/components/tests/TestStage";
import { DiffViewer } from "@/components/diff/DiffViewer";
import { GeneratingProgress } from "@/components/runs/GeneratingProgress";
import RunTimeline from "@/components/runs/RunTimeline";
import { ChangePreviewCard } from "@/components/runs/ChangePreviewCard";
import { NoChangeProposed } from "@/components/runs/NoChangeProposed";
import { declinedNeeded, declineEntries, splitDeclined } from "@/lib/mRunView";
import { PlanPanel } from "@/components/plan/PlanPanel";
import { EditPlanDialog } from "@/components/plan/EditPlanDialog";
import { SecurityOverrideDialog } from "@/components/runs/SecurityOverrideDialog";
import { agentDisplay } from "@/lib/agents";
import { confidenceFigure, failureFromBody, failureLine as serverFailureLine, failureOrMessage, failureSummaryLine, postCommitFailure, scoreReasonsOpenByDefault, splitFailures, type ServerFailure } from "@/lib/runFailures";
import { gridContainerStyle, previewLayout, slotGridStyle } from "@/lib/runPageLayout";
import { previewCardState } from "@/lib/changePreview";
import { anyMockupDrawing, hasUiKind, profileSetupHref } from "@/lib/screenMockup";
import { anyBehaviorPreparing } from "@/lib/behaviorTable";
import { isJiraItem, veriaCoverageNote } from "@/lib/acceptanceCriteria";
import { SecretsCheck } from "@/components/runs/SecretsCheck";
import { canScanAgain, findingsHeader, observationsTitle, orderFindings, originLabel, partialLines, ruleTagLine } from "@/lib/securityScanView";
import type { ScreensProfile } from "@/components/runs/ScreensDetail";
import { busyReason, runCaps, type RunBusy } from "@/lib/capabilities";
import { OverlapNote } from "@/components/runs/OverlapNote";
import { MChangeChecks } from "@/components/runs/MChangeChecks";
import { StandardsChecks } from "@/components/runs/StandardsChecks";
import { PackagesTouched, PackageStray } from "@/components/runs/PackagesTouched";
import { OVERLAP_POLL_MS, changedPath, hasOverlaps, isCommitFileChanged, isCommitHeadMoved, regenerateFiles } from "@/lib/runOverlap";
import { useTeam } from "@/context/TeamContext";
import { useActiveProjectFromResource } from "@/context/ActiveProjectContext";

type AegisIssueType = "bug" | "subtask";
type AegisIssueTypePref = AegisIssueType | "smart";

/** Client mirror of the server's issue-type resolution (preference + severity). */
function resolveAegisIssueType(pref: AegisIssueTypePref, severity: string): AegisIssueType {
  if (pref === "bug") return "bug";
  if (pref === "subtask") return "subtask";
  return severity === "critical" || severity === "high" ? "bug" : "subtask";
}
import {
  fetchRun,
  commitRunSuggestion,
  reRunItem,
  runReview,
  approveRunPlan,
  reviseRunPlan,
  rejectRunPlan,
  runAegisScan,
  runNarratia,
  remediateAegisFinding,
  fetchSecurityOverrides,
  fetchRemediationDraft,
  pushWorkItemToPlm,
  fetchTeamIntegrations,
  fetchUiStyle,
  ApiError,
  type RunDetail,
  type RunStatus,
  type RunSuggestion,
  type ScoreBreakdown,
  type Run,
  type ReviewFinding,
  type AegisFinding,
  type AegisOverrideRow,
  type OverridePolicy,
  type RunbookTarget,
} from "@/services/api";
import { RunPanel } from "@/components/runs/RunPanel";

/** Extract "123" from a PR URL (GitHub /pull/123 or ADO /pullrequest/123). */
function prNumber(url: string | null): string | null {
  if (!url) return null;
  const m = url.match(/\/(?:pull|pullrequest)\/(\d+)/i);
  return m ? m[1] : null;
}
/** "owner/repo" from a GitHub PR URL, else "PR". */
function repoLabel(url: string | null): string {
  if (!url) return "PR";
  const m = url.match(/github\.com\/([^/]+\/[^/]+)\/pull\//i);
  return m ? m[1] : "PR";
}

const DIMENSIONS: { key: keyof Pick<ScoreBreakdown, "correctness" | "readability" | "minimalDiff" | "conventions" | "acCoverage" | "coherence">; label: string }[] = [
  { key: "correctness", label: "Correctness" },
  { key: "coherence", label: "Coherence" },
  { key: "conventions", label: "Conventions" },
  { key: "acCoverage", label: "AC coverage" },
  { key: "readability", label: "Readability" },
  { key: "minimalDiff", label: "Diff proportionality" },
];

const VERDICT_STYLE: Record<string, { bg: string; fg: string }> = {
  strong: { bg: "var(--c-green-bg)", fg: "var(--c-green)" },
  adequate: { bg: "var(--c-amber-bg)", fg: "var(--c-amber)" },
  weak: { bg: "var(--c-amber-bg)", fg: "var(--c-amber)" },
};

const RERUNNABLE = new Set<RunStatus>(["failed", "canceled"]);

const STATUS_LABEL: Record<RunStatus, string> = {
  scheduled: "scheduled",
  queued: "queued",
  running: "running",
  awaiting_review: "needs review",
  succeeded: "succeeded",
  failed: "failed",
  canceled: "canceled",
};

/**
 * The info-strip value for the project context a run carried (0040). Reads the
 * manifest, which holds counts and identifiers only — the pack text is never
 * sent to the client.
 */
function contextCellValue(manifest: Run["contextManifest"]): string {
  const sections = manifest?.sections ?? [];
  const parents = sections.find((s) => s.kind === "parent_chain")?.included ?? 0;
  const refs = sections.find((s) => s.kind === "reference_material")?.included ?? 0;
  // A version-1 manifest has no uiStyle field at all, which reads as absent.
  const style = manifest?.uiStyle;
  if (parents === 0 && refs === 0 && !style) return "None";

  const parts: string[] = [];
  if (parents > 0) parts.push(`${parents} ${parents === 1 ? "parent item" : "parent items"}`);
  if (refs > 0) parts.push(`${refs} ${refs === 1 ? "document" : "documents"}`);
  if (style) parts.push(`UI style r${style.revision}`);
  const trimmed = sections.some((s) => s.truncated);
  return `${parts.join(" · ")}${trimmed ? " · trimmed" : ""}`;
}

const IN_PROGRESS: RunStatus[] = ["scheduled", "queued", "running"];
// How often to re-read the run while something is happening. Only runs while the
// tab is visible (see the polling effect).
const POLL_MS = 3000;

export default function RunDetailPage() {
  const params = useParams<{ runId: string }>();
  const runId = Number(params.runId);
  const { toast } = useToast();
  const [, navigate] = useLocation();

  const [data, setData] = useState<RunDetail | null>(null);
  // Drive the sidebar's active project from the run being viewed, not from
  // whatever was last active (this route has no /p/:id URL segment).
  useActiveProjectFromResource(data?.run.projectId ?? null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [committingId, setCommittingId] = useState<number | null>(null);
  // A commit refused because a file it edits changed after the run read it:
  // the server's sentence and action, and the file it stopped on.
  const [staleError, setStaleError] = useState<{ sentence: string; action: string; path: string | null } | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [editPlanOpen, setEditPlanOpen] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [approving, setApproving] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  // Why the last Veria or runbook attempt failed, as the server worded it.
  // Held for this page view only: the run row stores the status, not the cause.
  const [reviewFailure, setReviewFailure] = useState<ServerFailure | null>(null);
  const [runbookFailure, setRunbookFailure] = useState<ServerFailure | null>(null);
  // Remediation re-run: draft an editable prompt from the Veria review, then
  // open the run panel pre-filled with it.
  const [drafting, setDrafting] = useState(false);
  const [remediateOpen, setRemediateOpen] = useState(false);
  const [remediateDraft, setRemediateDraft] = useState("");
  const [aegisLoading, setAegisLoading] = useState(false);
  const [narratiaLoading, setNarratiaLoading] = useState(false);
  const [runbookTarget, setRunbookTarget] = useState<RunbookTarget>("markdown");
  // The suggestion the diff viewer is showing, so the change-preview card
  // follows the same selection (PV-1). The viewer owns the selection.
  const [previewSug, setPreviewSug] = useState<RunSuggestion | null>(null);
  // Only a workspace admin is offered the link to set up the UI style profile.
  const { isAdmin } = useTeam();
  // The project's UI style profile, read only once a suggestion with a ui kind
  // is shown: the mockup frame takes its tokens from it.
  const [screensProfile, setScreensProfile] = useState<ScreensProfile | null>(null);
  // B2: whether the profile request has finished, so "no UI style profile"
  // is never said while the answer is still on its way.
  const [profileLoaded, setProfileLoaded] = useState(false);
  const needsProfile = hasUiKind(previewSug);
  const profileProjectId = data?.run.projectId ?? null;
  useEffect(() => {
    if (!needsProfile || profileProjectId == null) return;
    let live = true;
    setProfileLoaded(false);
    fetchUiStyle(profileProjectId)
      .then((p) => {
        if (live) {
          setScreensProfile({ status: p.status, stale: p.stale === true, enabled: p.enabled !== false, tokens: p.tokens ?? null });
          setProfileLoaded(true);
        }
      })
      .catch(() => {
        // No profile is a normal state: the frame falls back to system colours.
        if (live) {
          setScreensProfile(null);
          setProfileLoaded(true);
        }
      });
    return () => {
      live = false;
    };
  }, [needsProfile, profileProjectId]);
  // The page's own width, which decides whether the card gets a right-hand
  // column. Measured rather than read from the window, because the rail and
  // the project panel take a share of it.
  const [pageWidth, setPageWidth] = useState<number | null>(null);
  const pageObserver = useRef<ResizeObserver | null>(null);
  const pageRef = useCallback((el: HTMLDivElement | null) => {
    pageObserver.current?.disconnect();
    pageObserver.current = null;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => setPageWidth(entries[0]?.contentRect.width ?? null));
    ro.observe(el);
    pageObserver.current = ro;
  }, []);

  const load = useCallback(
    async (silent = false) => {
      if (!Number.isFinite(runId)) return;
      if (!silent) setLoading(true);
      try {
        const d = await fetchRun(runId);
        setData(d);
        setError(null);
      } catch (err) {
        // A background poll failure must not replace a good view with an error
        // screen (`if (error || !data)` short-circuits the whole page). Keep the
        // last-good data and let the next poll retry.
        //
        // A 404 is different: the viewer can no longer read this run (removed
        // from the workspace, project deleted). Drop what is on screen at once
        // rather than keep showing it (TA-7).
        if (err instanceof ApiError && err.status === 404) {
          setData(null);
          setError("Run not found.");
        } else if (!silent) setError(err instanceof ApiError ? err.message : "Could not load the run.");
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [runId],
  );

  useEffect(() => {
    load();
  }, [load]);

  // A page that is not polling still re-reads when its tab comes back, so a
  // run the viewer has lost access to does not stay on screen (TA-7).
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) load(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  // Poll while the run is in progress, or while Veria is reviewing, so the
  // page updates live without a manual refresh.
  useEffect(() => {
    if (!data) return;
    const active =
      IN_PROGRESS.includes(data.run.status) ||
      // A just-approved plan can still read as awaiting_review for a moment: the
      // approve endpoint returns 202 and executeRun transitions the run from a
      // background task. Poll through that window too. Deliberately not added to
      // IN_PROGRESS — that constant also picks the render branch and drives the
      // completion toast, and awaiting_review belongs in neither.
      data.run.status === "awaiting_review" ||
      data.run.reviewStatus === "running" ||
      data.run.securityScanStatus === "running" ||
      data.run.runbookStatus === "running" ||
      anyMockupDrawing(data.suggestions) ||
      anyBehaviorPreparing(data.suggestions) ||
      // Someone else is doing something on this run (TA-5): keep reading until
      // it finishes, so the held button comes back on its own.
      othersBusy(data.busy);
    // Other runs on this repository change the same files: re-read slowly so
    // the note updates when one of them commits, finishes or ends.
    const watchOverlaps = hasOverlaps(data.overlaps);
    if (!active && !watchOverlaps) return;
    const pollMs = active ? POLL_MS : OVERLAP_POLL_MS;
    // Interval, not a one-shot timeout: a single failed poll leaves `data`
    // unchanged, so this effect does not re-run — a timeout would never be
    // rescheduled and polling would silently die, freezing the page on a stale
    // in-progress state. An interval keeps ticking through transient errors and
    // stops via cleanup once a successful poll flips the run out of progress.
    // Don't poll a backgrounded tab — but re-read once the moment it comes back,
    // so returning to the tab shows current state rather than waiting a tick.
    let id: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (id === null) id = setInterval(() => load(true), pollMs);
    };
    const stop = () => {
      if (id !== null) {
        clearInterval(id);
        id = null;
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        load(true);
        start();
      }
    };
    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [data, load]);

  // In-app completion notification: when a run we're watching (e.g. a background
  // remediation run started while this page is open) transitions out of an
  // in-progress state, toast the outcome.
  const prevStatus = useRef<RunStatus | null>(null);
  useEffect(() => {
    if (!data) return;
    const s = data.run.status;
    const was = prevStatus.current;
    if (was && IN_PROGRESS.includes(was) && !IN_PROGRESS.includes(s)) {
      if (s === "succeeded") {
        toast({ title: `Run #${data.run.id} complete`, description: "The run finished successfully." });
      } else if (s === "failed") {
        toast({ title: `Run #${data.run.id} failed`, description: data.run.error ?? undefined, variant: "destructive" });
      } else if (s === "canceled") {
        toast({ title: `Run #${data.run.id} canceled` });
      }
    }
    prevStatus.current = s;
  }, [data, toast]);

  const onReRun = async () => {
    if (!data) return;
    setRerunning(true);
    try {
      const nr = await reRunItem(data.run.workItemId);
      toast({ title: "Run started" });
      navigate(`/runs/${nr.id}`);
    } catch (err) {
      setRerunning(false);
      toast({
        title: "Could not start run",
        description: err instanceof ApiError ? err.message : "Something went wrong.",
        variant: "destructive",
      });
    }
  };

  // Draft a remediation prompt from this run's Veria review, then open the run
  // panel pre-filled with it (developer edits before running).
  const onRemediate = async () => {
    if (!data || drafting) return;
    setDrafting(true);
    try {
      const { draft } = await fetchRemediationDraft(data.run.id);
      setRemediateDraft(draft);
      setRemediateOpen(true);
    } catch (err) {
      toast({
        title: "Could not draft a remediation prompt",
        description: err instanceof ApiError ? failureOrMessage(err.body, err.message) : "Something went wrong.",
        variant: "destructive",
      });
    } finally {
      setDrafting(false);
    }
  };

  const onPromoteToPlm = async () => {
    if (!data) return;
    try {
      const linked = await pushWorkItemToPlm(data.run.workItemId);
      toast({
        title: "Pushed to PLM",
        description: linked.externalId ? `Created ${linked.externalId}. You can now push test cases.` : undefined,
      });
      await load(true);
    } catch (err) {
      toast({
        title: "Could not push item to PLM",
        description: err instanceof ApiError ? err.message : "Something went wrong.",
        variant: "destructive",
      });
    }
  };

  const onCommit = async (s: RunSuggestion, override?: boolean) => {
    setCommittingId(s.id);
    setStaleError(null);
    try {
      const res = await commitRunSuggestion(runId, s.id, undefined, override);
      toast({ title: "Committed & PR opened", description: res.prUrl });
      await load(true);
    } catch (err) {
      // The commit path returns 409 for three cases: a file it edits changed
      // since the run read it, the suggestion couldn't be applied, or another
      // commit already landed. A changed file gets its own amber banner with
      // Regenerate, worded by the server (failureCopy); nothing was written.
      if (err instanceof ApiError && err.status === 409 && isCommitFileChanged(err.body)) {
        const f = failureFromBody(err.body);
        if (f) setStaleError({ sentence: f.sentence, action: f.action, path: changedPath(err.body) });
        toast({ title: "Not committed", description: f?.sentence });
      } else if (err instanceof ApiError && err.status === 409 && isCommitHeadMoved(err.body)) {
        // Nothing was written; the same change can be committed again now.
        const f = failureFromBody(err.body);
        toast({ title: "Not committed", description: f ? `${f.sentence} ${f.action}` : undefined });
      } else if (err instanceof ApiError && err.status === 409 && err.message.startsWith("This suggestion failed the coherence check")) {
        toast({ title: "Coherence check failed", description: err.message, variant: "destructive" });
      } else if (err instanceof ApiError && err.status === 409) {
        toast({ title: "Already committed — showing committed state." });
        await load(true);
      } else {
        toast({
          title: "Commit failed",
          description: err instanceof ApiError ? err.message : "Could not commit this suggestion.",
          variant: "destructive",
        });
      }
    } finally {
      setCommittingId(null);
    }
  };

  // Regenerate after a refused commit: the same plan as a new revision, so the
  // agents build the change again against the latest code.
  const onRegenerate = async () => {
    const files = regenerateFiles(data?.plan);
    if (!files) return;
    setRegenerating(true);
    try {
      await reviseRunPlan(runId, files);
      setStaleError(null);
      toast({ title: "Regenerating", description: "The agents are building the change again against the latest code." });
      await load(true);
    } catch (err) {
      toast({ title: "Could not regenerate", description: err instanceof ApiError ? failureOrMessage(err.body, err.message) : "Something went wrong." });
    } finally {
      setRegenerating(false);
    }
  };

  const onApprovePlan = async () => {
    setApproving(true);
    try {
      // The server starts the run in the approving request; this returns once
      // the run shows the decision, or the request answers.
      const outcome = await approveRunPlan(runId);
      toast({ title: outcome === "pending" ? "Approval sent." : "Plan approved — generating." });
      await load(true); // run flips to running → polling resumes
    } catch (err) {
      toast({
        title: "Could not approve",
        description: err instanceof ApiError ? err.message : "Something went wrong.",
        variant: "destructive",
      });
    } finally {
      setApproving(false);
    }
  };

  const onRejectPlan = async () => {
    if (!window.confirm("Reject this plan? The run ends with no code generated.")) return;
    setRejecting(true);
    try {
      await rejectRunPlan(runId);
      toast({ title: "Plan rejected — run canceled." });
      await load(true);
    } catch (err) {
      toast({
        title: "Could not reject",
        description: err instanceof ApiError ? err.message : "Something went wrong.",
        variant: "destructive",
      });
    } finally {
      setRejecting(false);
    }
  };

  const onReview = async () => {
    setReviewing(true);
    setReviewFailure(null);
    try {
      const res = await runReview(runId);
      toast({ title: res.review ? "Veria review complete." : "Veria is running — check back in a moment." });
      await load(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        toast({ title: "Commit a suggestion before running Veria.", variant: "destructive" });
      } else if (err instanceof ApiError && err.status === 424) {
        toast({ title: "Add your Agent A credentials in Settings to run Veria.", variant: "destructive" });
      } else {
        // Say what the server said. This branch used to replace every cause
        // with one sentence, so a truncated review, a provider refusal and a
        // malformed reply were indistinguishable on screen and run #46 took a
        // screenshot to diagnose. TestStage already passes the message through.
        // A provider failure arrives as a fixed sentence and action, which also
        // stay beside Retry once the toast has gone.
        const failure = err instanceof ApiError ? failureFromBody(err.body) : null;
        setReviewFailure(failure);
        toast({
          title: "Veria could not complete",
          description: failure ? serverFailureLine(failure) : err instanceof ApiError ? err.message : "Something went wrong.",
          variant: "destructive",
        });
      }
    } finally {
      setReviewing(false);
    }
  };

  const onAegis = async (again = false) => {
    setAegisLoading(true);
    try {
      await runAegisScan(runId, again);
      toast({ title: "Aegis scan complete." });
      await load(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 202) {
        toast({ title: "Aegis is already scanning." });
      } else if (err instanceof ApiError && err.status === 409 && again) {
        // The server's own copy: an overridden gate, or one a finding blocks, is not scanned again.
        toast({ title: failureOrMessage(err.body, err.message), variant: "destructive" });
      } else if (err instanceof ApiError && err.status === 409) {
        toast({ title: "Commit a suggestion before running Aegis.", variant: "destructive" });
      } else if (err instanceof ApiError && err.status === 424) {
        // A 424 that carries failure copy (the security models are out of the
        // key's reach) says so; a plain no-key 424 keeps its own wording.
        toast({ title: failureOrMessage(err.body, "Add your Agent A credentials in Settings to run Aegis."), variant: "destructive" });
      } else {
        toast({ title: "Aegis scan failed. Try again.", variant: "destructive" });
      }
    } finally {
      setAegisLoading(false);
    }
  };

  const onNarratia = async (target: RunbookTarget) => {
    setNarratiaLoading(true);
    setRunbookFailure(null);
    try {
      await runNarratia(runId, target);
      toast({ title: "Runbook generated." });
      await load(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 202) {
        toast({ title: "Narratia is already generating." });
      } else if (err instanceof ApiError && err.status === 409) {
        toast({ title: "Commit a suggestion before running Narratia.", variant: "destructive" });
      } else if (err instanceof ApiError && err.status === 424) {
        toast({ title: "Add your Agent A credentials in Settings to run Narratia.", variant: "destructive" });
      } else {
        const failure = err instanceof ApiError ? failureFromBody(err.body) : null;
        setRunbookFailure(failure);
        toast({
          title: failure ? "Narratia could not generate the runbook" : "Generation failed. Try again.",
          description: failure ? serverFailureLine(failure) : undefined,
          variant: "destructive",
        });
      }
    } finally {
      setNarratiaLoading(false);
    }
  };

  if (loading) {
    return (
      <div style={{ padding: 20, display: "flex", flexDirection: "column", gap: 12, maxWidth: 720 }}>
        <div className="skeleton" style={{ height: 56 }} />
        <div className="skeleton" style={{ height: 160 }} />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
        <p style={{ fontSize: "var(--fs-lg)", color: "var(--c-ink-3)" }}>{error ?? "Run not found."}</p>
        <Link href="/dashboard">
          <Button variant="outline" size="sm">Back to dashboard</Button>
        </Link>
      </div>
    );
  }

  const { run, suggestions } = data;
  const plan = data.plan ?? null;
  // What the server accepts from this viewer on this run (TA-1). A workspace
  // member reads the run, its suggestions and previews, and is offered no
  // button the server would refuse.
  const caps = runCaps(data);
  // What another person is doing on this run right now (TA-5), from the
  // server. A held action's button waits with the holder's name beside it.
  const heldBy = (a: Parameters<typeof busyReason>[1]) => busyReason(data.busy, a);
  const commitHeld = heldBy("commit") ?? heldBy("regenerate");
  const canReRun = caps.rerun;
  // "Re-run with fixes" drafts from this run (owner) and starts a run on its item.
  const canRemediate = caps.act && caps.rerun;
  // Test cases can only be pushed when the work item is linked to a Jira/ADO
  // story (has an externalId + a PLM source). Mirrors the server guard in
  // routes/tests.ts so the Push button is disabled instead of hitting a 422.
  const wi = data.workItem;
  const canPushToPlm = Boolean(wi?.externalId) && (wi?.source === "jira" || wi?.source === "azure-devops");
  // A committed run has no dedicated status here — it's signalled by
  // committedSuggestionId (the run stays "succeeded").
  const committedId = run.committedSuggestionId ?? null;
  const isCommitted = committedId !== null;
  const committedSug = suggestions.find((s) => s.id === committedId) ?? null;
  // M-3c: a decline (no routine change proposed) is a result with no files;
  // it is shown in its own panel, never as a candidate with a Commit button.
  const { declined, changes } = splitDeclined(suggestions);
  const declinePanel =
    declined.length > 0 ? <NoChangeProposed entries={declineEntries(declined)} noChange={data.mRun?.noChange} runbook={run.runbook} /> : null;
  const ordered = [...changes].sort((a, b) => (a.id === committedId ? -1 : b.id === committedId ? 1 : 0));
  // The card renders only for a selected suggestion with something to show,
  // and the right column exists only when the card does (Part A).
  const hasCard = previewSug != null && previewCardState(previewSug).kind !== "hidden";
  const layout = previewLayout(pageWidth, hasCard);
  const inProgress = IN_PROGRESS.includes(run.status);
  const planReady = plan != null && plan.status !== "failed" && plan.files.length > 0;
  const planNode = (mode: "full" | "summary") =>
    planReady ? <PlanPanel plan={plan!} mode={mode} onEdit={() => setEditPlanOpen(true)} editable={!isCommitted && caps.act && !commitHeld} /> : null;
  const planFailedNode =
    plan != null && plan.status === "failed" ? (
      <div style={{ border: "1px solid var(--c-amber)", background: "var(--c-amber-bg)", borderRadius: 6, padding: "10px 14px", marginBottom: 16 }}>
        <div style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--c-ink)" }}>Planning did not produce a plan</div>
        <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", marginTop: 4, lineHeight: 1.5 }}>
          {plan.error || "The change was generated without a plan."}{caps.act || canReRun ? " You can build one by hand or re-run." : ""}
        </div>
        {(caps.act || canReRun) && (
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            {caps.act && <button className="bm-ghost" onClick={() => setEditPlanOpen(true)}><FileText size={12} />Edit plan</button>}
            {canReRun && (
              <button className="bm-ghost" onClick={onReRun} disabled={rerunning}>
                {rerunning ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}Re-run
              </button>
            )}
          </div>
        )}
      </div>
    ) : null;
  // Confidence gate (Phase 4): the plan is parked below the project threshold.
  const awaitingReview = run.status === "awaiting_review" || plan?.status === "awaiting_review";
  const awaitingReviewNode =
    awaitingReview && plan ? (
      <div style={{ border: "1px solid var(--c-amber)", background: "var(--c-amber-bg)", borderRadius: 6, padding: "14px 16px", marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <AlertTriangle size={16} style={{ color: "var(--c-amber)" }} />
          <span style={{ fontSize: "var(--fs-base)", fontWeight: 700, color: "var(--c-ink)" }}>This plan needs review before generating code</span>
        </div>
        <p style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", margin: "8px 0 0", lineHeight: 1.5 }}>
          {plan.confidenceReason ?? "Low confidence in the retrieved file set for this change."}
          {/* M-3e: an M run shows the plain sentence only, never a raw score. */}
          {plan.confidenceScore != null && !data.mRun && (
            <span style={{ color: "var(--c-ink-4)", marginLeft: 6, fontFamily: "var(--mono)", fontSize: "var(--fs-xs)" }}>
              confidence {Math.round(plan.confidenceScore * 100)}%
            </span>
          )}
        </p>
        <div style={{ marginTop: 12 }}>{planNode("full")}</div>
        <PackagesTouched packages={data.mRun?.packages} />
        <div style={{ marginTop: 12 }}><OverlapNote overlaps={data.overlaps} /></div>
        {caps.decidePlan ? (
          <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
            {caps.decidePlan && (
              <button className="bm-primary" onClick={onApprovePlan} disabled={approving || rejecting}>
                {approving ? <Loader2 size={12} className="animate-spin" /> : <ThumbsUp size={12} />}Approve &amp; generate
              </button>
            )}
            {/* Editing a parked plan decides it (TA-5), so it follows the approval rule. */}
            {caps.decidePlan && (
              <button className="bm-ghost" onClick={() => setEditPlanOpen(true)} disabled={approving || rejecting}>
                <FileText size={12} />Edit plan
              </button>
            )}
            {caps.decidePlan && (
              <button className="bm-ghost" onClick={onRejectPlan} disabled={approving || rejecting} style={{ color: "var(--c-amber)" }}>
                {rejecting ? <Loader2 size={12} className="animate-spin" /> : <X size={12} />}Reject
              </button>
            )}
          </div>
        ) : (
          <p style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-4)", margin: "12px 0 0" }}>Waiting for someone who may approve this plan to decide.</p>
        )}
      </div>
    ) : null;
  const infoCells: [string, string][] = [
    ["Status", STATUS_LABEL[run.status]],
    ["Trigger", run.trigger === "scheduled" ? "Scheduled" : "Manual"],
    ["Auto-commit", run.autoCommit ? "On" : "Off"],
    ["When", run.scheduledAt ? new Date(run.scheduledAt).toLocaleString() : run.startedAt ? new Date(run.startedAt).toLocaleString() : "—"],
    ["Stack", run.stackDesc || "Not detected"],
    ["Context", contextCellValue(run.contextManifest)],
  ];

  // A run asks both models in parallel; if one throws, the other still answers
  // and the run looks normal while running on half the candidates. Say so —
  // that difference is what turns one bad reply into a failed run.
  // Ranking's failure is stored beside the agents' but is not an agent: it
  // marks the changes "Not scored" instead of getting a Failed tab.
  const { agentFailures, rankFailure } = splitFailures(run.agentFailures);
  // One line naming who failed; the reason is on that agent's tab (B3).
  const failureLine = failureSummaryLine(
    agentFailures.map((f) => f.agent),
    suggestions.filter((s) => s.applyFailure != null).map((s) => s.agent),
  );

  return (
    <div ref={pageRef} style={{ display: "flex", flexDirection: "column" }}>
      {/* Back link */}
      <div style={{ padding: "10px 20px 0", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Link href={`/p/${run.projectId}/runs`} className="bm-ghost" style={{ border: "none", padding: "2px 0", color: "var(--c-ink-3)" }}>
          <ArrowLeft size={12} />Runs
        </Link>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {run.usedGraphContext && (
            <span
              title="This run used the Graphify knowledge graph for precise, low-token file context."
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                fontSize: "var(--fs-xs)",
                fontWeight: 600,
                color: "var(--c-blue)",
                background: "var(--c-blue-bg, rgba(25,195,154,0.10))",
                border: "1px solid var(--c-blue)",
                borderRadius: 999,
                padding: "2px 9px",
              }}
            >
              <Network size={12} />Graph context
            </span>
          )}
          {(run.status === "succeeded" || run.commitHash) && (
            <button className="bm-ghost" onClick={() => navigate(`/runs/${runId}/report`)} title="View report">
              <FileText size={14} />View report
            </button>
          )}
        </div>
      </div>

      {/* Info strip */}
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${infoCells.length}, 1fr)`, borderTop: "1px solid var(--c-border)", borderBottom: "1px solid var(--c-border)", marginTop: 10 }}>
        {infoCells.map(([label, value], i) => (
          <div key={label} style={{ padding: "12px 20px", borderRight: i < infoCells.length - 1 ? "1px solid var(--c-border)" : "none" }}>
            <div style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-4)", textTransform: "uppercase", letterSpacing: "0.07em", fontWeight: 600 }}>{label}</div>
            <div style={{ fontSize: "var(--fs-base)", color: "var(--c-ink)", fontWeight: 500, marginTop: 3 }}>{value}</div>
          </div>
        ))}
      </div>

      {/* The head (notes and Activity), the suggestions, then the Change
          preview, then the rest: the reading order in both layouts. On a wide
          page the card moves to a sticky right-hand column whose top is level
          with the head (lib/runPageLayout.ts). The grid container is always
          rendered, so the Activity feed is never remounted when the card
          first appears. */}
      <div style={gridContainerStyle(layout) ?? undefined}>
      <div style={slotGridStyle("head", layout) ?? undefined}>
      <div style={{ padding: "20px 20px 0", maxWidth: 760 }}>
        {RERUNNABLE.has(run.status) && canReRun && (
          <button
            onClick={onReRun}
            disabled={rerunning}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: "var(--fs-base)",
              fontWeight: 600,
              padding: "6px 14px",
              borderRadius: 3,
              background: "var(--c-blue)",
              color: "#fff",
              border: "none",
              cursor: rerunning ? "default" : "pointer",
              opacity: rerunning ? 0.7 : 1,
              marginBottom: 16,
            }}
            title="Re-run this item"
          >
            {rerunning ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
            {rerunning ? "Starting…" : "Re-run this item"}
          </button>
        )}
        {run.reviewStatus === "done" && run.review && canRemediate && (
          <button
            onClick={onRemediate}
            disabled={drafting}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: "var(--fs-base)",
              fontWeight: 600,
              padding: "6px 14px",
              borderRadius: 3,
              background: "transparent",
              color: "var(--c-blue)",
              border: "1px solid var(--c-blue)",
              cursor: drafting ? "default" : "pointer",
              opacity: drafting ? 0.7 : 1,
              marginLeft: RERUNNABLE.has(run.status) && canReRun ? 8 : 0,
              marginBottom: 16,
            }}
            title="Draft a fix prompt from the review, then re-run"
          >
            {drafting ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} />}
            {drafting ? "Drafting…" : "Re-run with fixes"}
          </button>
        )}
        {run.refinePrompt && (
          <div style={{ marginBottom: 16, fontSize: "var(--fs-base)", color: "var(--c-ink-2)" }}>
            <span style={{ fontWeight: 600, color: "var(--c-ink)" }}>Refinement: </span>{run.refinePrompt}
          </div>
        )}

        {/* M-3a: one neutral line on every M run. */}
        {data.mRun && (
          <p data-testid="m-early-access" style={{ marginBottom: 16, fontSize: "var(--fs-sm)", color: "var(--c-ink-2)" }}>
            {data.mRun.earlyAccess}
          </p>
        )}

        {/* M-1: the agents generated without seeing any file from the
            repository. Recorded, not failed; the words are failureCopy's. */}
        {run.noRepositoryFiles && (
          <div data-testid="no-repository-files" style={{ marginBottom: 16, border: "1px solid var(--c-amber)", background: "var(--c-amber-bg)", color: "var(--c-amber)", padding: "12px 14px", borderRadius: 4, fontSize: "var(--fs-base)" }}>
            {run.noRepositoryFiles.sentence}
            <div style={{ marginTop: 4, fontSize: "var(--fs-sm)", color: "var(--c-ink-2)" }}>{run.noRepositoryFiles.action}</div>
          </div>
        )}

        {/* The server replaces the raw error with a fixed sentence and an
            action (B6), so no SQL, provider text or id can reach this box. */}
        {run.error && (
          <div style={{ marginBottom: 16, border: "1px solid var(--c-amber)", background: "var(--c-amber-bg)", color: "var(--c-amber)", padding: "12px 14px", borderRadius: 4, fontSize: "var(--fs-base)" }}>
            {run.failure?.sentence ?? run.error}
            {run.failure?.action && (
              <div style={{ marginTop: 4, fontSize: "var(--fs-sm)", color: "var(--c-ink-2)" }}>{run.failure.action}</div>
            )}
          </div>
        )}

        {failureLine && (
          <div
            style={{
              marginBottom: 16,
              border: "1px solid var(--c-amber)",
              background: "var(--c-amber-bg)",
              padding: "8px 14px",
              borderRadius: 4,
              fontSize: "var(--fs-sm)",
              color: "var(--c-ink-2)",
            }}
          >
            {failureLine}
          </div>
        )}

        {isCommitted && run.prUrl && committedSug && (
          <div style={{ marginBottom: 14, border: "1px solid var(--c-green)", background: "var(--c-green-bg)", padding: "10px 14px", borderRadius: 4, display: "flex", alignItems: "center", gap: 10, animation: "bmrise 0.3s ease-out both" }}>
            <GitPullRequest size={14} style={{ color: "var(--c-green)", flexShrink: 0 }} />
            <span style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--c-green)" }}>
              PR opened — {agentDisplay(committedSug.agent).name} committed to task/{run.workItemId}
            </span>
            <a
              onClick={() => run.prUrl && window.open(run.prUrl, "_blank")}
              style={{ marginLeft: "auto", fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", color: "var(--c-green)", cursor: "pointer", textDecoration: "underline" }}
            >
              {repoLabel(run.prUrl)}{prNumber(run.prUrl) ? ` #${prNumber(run.prUrl)}` : ""} →
            </a>
          </div>
        )}

        {/* The live timeline (0044). Shown for every run that has actually
            started — a scheduled one has nothing to show yet — and in the same
            place whether it is running or finished, because a replay of a
            finished run is the same feed read from stored events. */}
        {run.status !== "scheduled" && (
          <div style={{ marginBottom: 16 }}>
            <div
              style={{
                fontSize: "var(--fs-xs)",
                color: "var(--c-ink-4)",
                textTransform: "uppercase",
                letterSpacing: "0.07em",
                fontWeight: 600,
                marginBottom: 6,
              }}
            >
              Activity
            </div>
            <RunTimeline runId={run.id} initialStatus={run.status} />
          </div>
        )}
      </div>
      </div>

      <div style={slotGridStyle("suggestions", layout) ?? undefined}>
      <div style={{ padding: "0 20px 20px", maxWidth: 760 }}>
        {awaitingReview ? (
          awaitingReviewNode
        ) : inProgress ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {run.status !== "scheduled" && planNode("full")}
            {run.status !== "scheduled" && planReady && <PackagesTouched packages={data.mRun?.packages} />}
            {run.status !== "scheduled" && planReady && <OverlapNote overlaps={data.overlaps} />}
            {run.status !== "scheduled" && planFailedNode}
            {run.status === "scheduled" ? (
              <div style={{ border: "1px solid var(--c-border)", borderRadius: 6, background: "var(--c-surface)", padding: "14px 16px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "var(--fs-base)", fontWeight: 600, color: "var(--c-ink)" }}>
                  <Loader2 size={14} className="animate-spin" style={{ color: "var(--c-blue)" }} />
                  {run.triggerContext === "remediation" ? "Remediation queued" : "Run scheduled"}
                </div>
                <p style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-3)", marginTop: 6, lineHeight: 1.5 }}>
                  {run.triggerContext === "remediation"
                    ? "This fix runs automatically in the background and starts within a few minutes. This page updates live — you'll be notified here the moment it completes. You can also track it in the left panel under Runs → Running / Completed."
                    : "This run is scheduled and hasn't started yet. It will start automatically at its scheduled time."}
                </p>
              </div>
            ) : (
                <GeneratingProgress
                  plannedPaths={planReady ? plan!.files.map((f) => f.filePath) : []}
                  startedAt={run.startedAt}
                  stackDesc={run.stackDesc}
                  usedGraph={run.usedGraphContext}
                />
            )}
          </div>
        ) : changes.length === 0 ? (
          <div>
            {planNode("summary") ?? planFailedNode}
            <PackagesTouched packages={data.mRun?.packages} />
            {declinePanel}
            {agentFailures.length > 0 ? (
              <DiffViewer
                suggestions={[]}
                failures={agentFailures}
                committedId={committedId}
                committingId={committingId}
                onCommit={onCommit}
                onReRun={canReRun ? onReRun : undefined}
                rerunning={rerunning}
                prUrl={run.prUrl}
                readOnly={!caps.act}
              />
            ) : declinePanel ? null : (
              <p style={{ fontSize: "var(--fs-base)", color: "var(--c-ink-4)" }}>No suggestions were produced for this run.</p>
            )}
          </div>
        ) : (
          <div>
            {planNode("summary")}
            <PackagesTouched packages={data.mRun?.packages} />
            {declinePanel}
            <ConfidenceStrip suggestions={changes} />
            {/* Again before commit: who else changes these files (never a gate). */}
            <OverlapNote overlaps={data.overlaps} />
            <HeldNote text={commitHeld} />
            <DiffViewer
              suggestions={ordered}
              committedId={committedId}
              committingId={committingId ?? (commitHeld ? -1 : null)}
              staleMessage={staleError ? staleError.sentence : null}
              staleAction={staleError?.action ?? null}
              stalePath={staleError?.path ?? null}
              onRegenerate={caps.act && !commitHeld && regenerateFiles(plan) ? onRegenerate : undefined}
              regenerating={regenerating}
              onCommit={onCommit}
              onReRun={canReRun ? onReRun : undefined}
              rerunning={rerunning}
              prUrl={run.prUrl}
              onReview={caps.act ? onReview : undefined}
              reviewing={reviewing}
              reviewHeld={heldBy("review") != null}
              readOnly={!caps.act}
              renderScoreAnalysis={(s) =>
                s.scoreBreakdown ? (
                  <ScoreAnalysis key={s.id} breakdown={s.scoreBreakdown} defaultOpen={scoreReasonsOpenByDefault(s.score)} />
                ) : null
              }
              plannedPaths={planReady ? plan!.files.map((f) => f.filePath) : undefined}
              onSelect={setPreviewSug}
              failures={agentFailures}
              rankFailure={rankFailure}
              noChange={Boolean(data.mRun?.noChange)}
            />
            {/* M-3a: what a person must still do for the change on screen. */}
            {/* M-3d: the candidate on screen changed a package the plan did not name. */}
            <PackageStray strays={(previewSug ?? ordered[0])?.mStrays} copy={data.mRun?.packageStray} />
            <MChangeChecks view={(previewSug ?? ordered[0])?.mView} shownElsewhere={declinedNeeded(declined)} />
            {/* M-4: Kandryn's text checks on the same candidate. Advice only. */}
            <StandardsChecks view={(previewSug ?? ordered[0])?.mView?.standards} />
          </div>
        )}
      </div>
      </div>

      {hasCard && (
        <div style={slotGridStyle("changePreview", layout) ?? { padding: "0 20px 8px", maxWidth: 760 }}>
          <ChangePreviewCard
            suggestion={previewSug}
            pinHeader={layout.twoColumn}
            screens={{
              runId: run.id,
              isOwner: caps.act,
              profile: screensProfile,
              onChanged: () => load(true),
              setupHref: isAdmin ? profileSetupHref(run.projectId) : null,
              hasAcceptanceCriteria: data.workItem?.hasAcceptanceCriteria ?? null,
              jiraItem: isJiraItem(data.workItem?.source),
              profileLoaded,
              committed: isCommitted,
              mUnavailable: data.mRun?.previewUnavailable?.sentence ?? null,
            }}
          />
        </div>
      )}

      <div style={slotGridStyle("rest", layout) ?? undefined}>

      {isCommitted && committedSug && committedSug.scoreBreakdown && (
        <div style={{ padding: "0 20px 8px", maxWidth: 760 }}>
          <ExplanationSection
            committed={committedSug}
            alternative={
              suggestions
                .filter((s) => s.id !== committedId && s.scoreBreakdown)
                .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0] ?? null
            }
            confidenceScore={plan?.confidenceScore ?? null}
            approvedBy={run.approvedByName ?? null}
            approvedAt={run.approvedAt}
          />
        </div>
      )}

      {isCommitted && run.reviewStatus && (
        <div style={{ padding: "0 20px 8px", maxWidth: 760 }}>
          <HeldNote text={heldBy("review")} />
          <VeriaReview run={run} hasCriteria={data.workItem?.hasAcceptanceCriteria ?? null} onReview={caps.act ? onReview : undefined} reviewing={reviewing} held={heldBy("review") != null} onRemediate={canRemediate ? onRemediate : undefined} drafting={drafting} failure={postCommitFailure(run.agentFailures, "veria", reviewFailure)} />
        </div>
      )}

      {isCommitted && (
        <div style={{ padding: "0 20px 8px", maxWidth: 760 }}>
          <HeldNote text={heldBy("security")} />
          <SecretsCheck runId={runId} committedSuggestionId={run.committedSuggestionId ?? null} />
          <AegisSection run={run} runId={runId} onScan={onAegis} scanning={aegisLoading} held={heldBy("security") != null} navigate={navigate} onChanged={() => load(true)} canAct={caps.act} />
        </div>
      )}

      {isCommitted && (
        <div style={{ padding: "0 20px 8px", maxWidth: 760 }}>
          <HeldNote text={heldBy("runbook")} />
          <NarratiaSection run={run} onGenerate={onNarratia} loading={narratiaLoading} held={heldBy("runbook") != null} target={runbookTarget} setTarget={setRunbookTarget} failure={postCommitFailure(run.agentFailures, "narratia", runbookFailure)} canAct={caps.act} />
        </div>
      )}

      {run.status === "succeeded" && run.commitHash && (
        <div style={{ padding: "0 20px 24px", maxWidth: 760 }}>
          <TestStage
            workItemId={run.workItemId}
            canPushToPlm={canPushToPlm}
            onPushItemToPlm={onPromoteToPlm}
            canAct={caps.act && caps.rerun}
            heldBy={heldBy("tests")}
            initial={committedSug ? { testCases: committedSug.testCases ?? [], testScript: committedSug.testScript ?? null } : null}
          />
        </div>
      )}
      </div>
      </div>

      {plan && (
        <EditPlanDialog
          runId={runId}
          plan={plan}
          open={editPlanOpen}
          onOpenChange={setEditPlanOpen}
          onSaved={() => load(true)}
        />
      )}

      {/* Remediation re-run: opened by "Re-run with fixes" / "Remediate review
          comments", pre-filled with the drafted (editable) prompt and linked to
          this run. */}
      <RunPanel
        item={{ id: run.workItemId, title: wi?.externalId ?? "this work item" }}
        open={remediateOpen}
        onOpenChange={setRemediateOpen}
        initialPrompt={remediateDraft}
        parentRunId={run.id}
        triggerContext="remediation"
      />
    </div>
  );
}

const FINDING_ICON = {
  strength: ThumbsUp,
  gap: AlertCircle,
  risk: AlertTriangle,
} as const;
const FINDING_COLOR = {
  strength: "var(--c-green)",
  gap: "var(--c-amber)",
  risk: "var(--c-amber)",
} as const;
const SEVERITY_STYLE: Record<string, { bg: string; fg: string }> = {
  high: { bg: "var(--c-amber-bg)", fg: "var(--c-amber)" },
  medium: { bg: "var(--c-amber-bg)", fg: "var(--c-amber)" },
  low: { bg: "var(--c-raised)", fg: "var(--c-ink-4)" },
};

// Minimal Markdown → HTML for the runbook preview (no external library).
// Handles ## / ### headings, **bold**, `inline code`, ```code blocks```, and
// -/1. list items. Escapes HTML in text and code.
function mdToHtml(md: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const blocks: string[] = [];
  const src = md.replace(/```(\w+)?\n([\s\S]*?)```/g, (_m, _lang, code) => {
    blocks.push(`<pre><code>${esc(code)}</code></pre>`);
    return `\u0000BLOCK${blocks.length - 1}\u0000`;
  });
  const out: string[] = [];
  let inList = false;
  const closeList = () => { if (inList) { out.push("</ul>"); inList = false; } };
  for (const raw of src.split("\n")) {
    const bm = raw.match(/^\u0000BLOCK(\d+)\u0000$/);
    if (bm) { closeList(); out.push(blocks[Number(bm[1])]); continue; }
    const inline = esc(raw.trimEnd())
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
    if (/^## /.test(raw)) { closeList(); out.push(`<h2>${inline.replace(/^## /, "")}</h2>`); }
    else if (/^### /.test(raw)) { closeList(); out.push(`<h3>${inline.replace(/^### /, "")}</h3>`); }
    else if (/^\s*[-*] /.test(raw)) { if (!inList) { out.push("<ul>"); inList = true; } out.push(`<li>${inline.replace(/^\s*[-*] /, "")}</li>`); }
    else if (/^\s*\d+\. /.test(raw)) { if (!inList) { out.push("<ul>"); inList = true; } out.push(`<li>${inline.replace(/^\s*\d+\.\s/, "")}</li>`); }
    else if (raw.trim() === "") { closeList(); }
    else { closeList(); out.push(`<p>${inline}</p>`); }
  }
  closeList();
  return out.join("\n");
}

function NarratiaSection({
  run,
  onGenerate,
  loading,
  target,
  setTarget,
  failure,
  canAct,
  held,
}: {
  run: Run;
  onGenerate: (t: RunbookTarget) => void;
  loading: boolean;
  /** Someone else holds the runbook: a still, disabled button under their HeldNote, never a spinner. */
  held: boolean;
  target: RunbookTarget;
  setTarget: (t: RunbookTarget) => void;
  failure: ServerFailure | null;
  /** Generating spends the run owner's key; a member reads the result only (TA-1). */
  canAct: boolean;
}) {
  const [showRunbook, setShowRunbook] = useState(false);
  const { toast } = useToast();
  const status = run.runbookStatus;

  const header = (
    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
      <FileText size={16} style={{ color: "#0F6E56" }} />
      <span style={{ fontSize: "var(--fs-lg)", fontWeight: 600 }}>Narratia · Runbook</span>
    </div>
  );

  const card = (children: React.ReactNode) => (
    <div style={{ border: "1px solid var(--c-border)", borderRadius: 4, background: "var(--c-bg)", padding: "10px 14px" }}>
      <style>{`
        .nar-md h2 { font-size: 14px; font-weight: 600; margin-top: 16px; border-bottom: 1px solid var(--c-border); padding-bottom: 3px; }
        .nar-md h3 { font-size: 13px; font-weight: 600; margin-top: 12px; }
        .nar-md p { font-size: 13px; line-height: 1.55; color: var(--c-ink-2); margin: 6px 0; }
        .nar-md li { font-size: 13px; line-height: 1.55; color: var(--c-ink-2); margin-left: 16px; }
        .nar-md pre { background: var(--c-raised); padding: 8px; border-radius: 3px; overflow-x: auto; }
        .nar-md code { font-family: var(--mono); font-size: 11px; }
      `}</style>
      {header}
      {children}
    </div>
  );

  if (status === "running") {
    if (held) {
      return card(
        <button className="bm-primary" disabled><FileText size={12} />Generate runbook</button>,
      );
    }
    return card(
      <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
        <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#0F6E56", animation: "bmblink 1.4s infinite" }} />
        <span style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-3)" }}>Narratia generating runbook…</span>
      </span>,
    );
  }

  if (status === "failed") {
    return card(
      <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
        <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-amber)" }}>Narratia could not generate the runbook.</span>
        {failure && <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-2)" }}>{serverFailureLine(failure)}</span>}
        {canAct && (
          <button className="bm-ghost" onClick={() => onGenerate(target)} disabled={loading || held}>
            {loading ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}Retry
          </button>
        )}
      </span>,
    );
  }

  if (status === "done" && run.runbook) {
    const doneTarget = run.runbookTarget ?? target;
    return card(
      <>
        <div style={{ background: "var(--c-blue-bg)", border: "1px solid var(--c-blue)", padding: "10px 14px", borderRadius: 4, marginBottom: 12, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <FileCheck size={14} style={{ color: "var(--c-blue)" }} />
          <span style={{ fontSize: 13, fontWeight: 600, color: "var(--c-blue)" }}>Runbook generated</span>
          {run.runbookUrl && (
            <button onClick={() => run.runbookUrl && window.open(run.runbookUrl, "_blank")} style={{ marginLeft: "auto", background: "none", border: "none", color: "var(--c-blue)", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
              View in {doneTarget} <ExternalLink size={11} />
            </button>
          )}
        </div>

        <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
          <button className="bm-ghost" onClick={() => setShowRunbook((s) => !s)}>
            {showRunbook ? <ChevronDown size={12} /> : <ChevronRight size={12} />}{showRunbook ? "Hide runbook" : "Show runbook"}
          </button>
          <button
            className="bm-ghost"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(run.runbook ?? "");
                toast({ title: "Runbook copied" });
              } catch {
                toast({ title: "Copy failed", variant: "destructive" });
              }
            }}
          >
            <Copy size={12} />Copy runbook
          </button>
          {canAct && (
            <button className="bm-ghost" onClick={() => onGenerate(doneTarget as RunbookTarget)} disabled={loading || held}>
              {loading ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}Regenerate
            </button>
          )}
        </div>

        {showRunbook && (
          <div className="nar-md" style={{ borderTop: "1px solid var(--c-border)", paddingTop: 8 }} dangerouslySetInnerHTML={{ __html: mdToHtml(run.runbook) }} />
        )}
      </>,
    );
  }

  // Idle — target selector + generate.
  if (!canAct) {
    return card(<span style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-4)" }}>No runbook has been generated for this run.</span>);
  }
  const TARGETS: { key: RunbookTarget; label: string }[] = [
    { key: "markdown", label: "Markdown (PR)" },
    { key: "confluence", label: "Confluence" },
    { key: "notion", label: "Notion" },
  ];
  return card(
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      <div style={{ display: "flex", gap: 6 }}>
        {TARGETS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTarget(t.key)}
            style={{
              fontSize: "var(--fs-sm)",
              fontWeight: 500,
              padding: "3px 10px",
              borderRadius: 3,
              cursor: "pointer",
              border: `1px solid ${target === t.key ? "var(--c-blue)" : "var(--c-border)"}`,
              background: target === t.key ? "var(--c-blue)" : "transparent",
              color: target === t.key ? "#fff" : "var(--c-ink-3)",
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <button className="bm-primary" onClick={() => onGenerate(target)} disabled={loading || held}>
        {loading ? <><Loader2 size={12} className="animate-spin" />Narratia generating…</> : <><FileText size={12} />Generate runbook</>}
      </button>
    </div>,
  );
}

const SEV_BADGE: Record<string, { bg: string; fg: string }> = {
  critical: { bg: "var(--c-amber)", fg: "var(--c-bg)" },
  high: { bg: "var(--c-amber-bg)", fg: "var(--c-amber)" },
  medium: { bg: "#fbbf24", fg: "#78350f" },
  low: { bg: "#d4d4d4", fg: "#171717" },
  info: { bg: "#e5e5e5", fg: "#404040" },
};

type FindingLocalState = { pushed?: boolean; runId?: number; status?: string };

// The origin tag says it in words; the colour only reinforces it. A finding
// with no usable location counts as new, and is a caution, so amber.
const ORIGIN_COLOR: Record<"introduced" | "existing" | "unknown", string> = {
  introduced: "var(--c-blue)",
  existing: "var(--c-ink-4)",
  unknown: "var(--c-amber)",
};

function AegisFindingRow({
  f, last, selectable, selected, onToggle, remediating, state, defaultIssueType, onPush, onRemediate, navigate, canAct,
}: {
  f: AegisFinding;
  last: boolean;
  selectable: boolean;
  selected: boolean;
  onToggle: (v: boolean) => void;
  remediating: boolean;
  state?: FindingLocalState;
  defaultIssueType: AegisIssueType;
  onPush: (issueType: AegisIssueType) => void;
  onRemediate: () => void;
  navigate: (to: string) => void;
  /** Push and Remediate are the run owner's (TA-1); a member sees the outcome only. */
  canAct: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [showPushPicker, setShowPushPicker] = useState(false);
  const [pushIssueType, setPushIssueType] = useState<AegisIssueType>(defaultIssueType);
  const sev = SEV_BADGE[f.severity] ?? SEV_BADGE.info;
  const isInfo = f.severity === "info";
  const pushed = Boolean(state?.pushed || f.pushedToBoard || f.plmTicketKey);
  const runId = state?.runId ?? f.remediationRunId;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "20px 60px 48px 1fr 150px", gap: 10, padding: "10px 0", borderBottom: last ? "none" : "1px solid var(--c-border)" }}>
      <span style={{ alignSelf: "start", paddingTop: 2 }}>
        {!isInfo && canAct && <Checkbox checked={selected} onCheckedChange={(v) => onToggle(v === true)} disabled={!selectable} />}
      </span>
      <span style={{ alignSelf: "start", fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em", padding: "2px 6px", borderRadius: 3, background: sev.bg, color: sev.fg, textAlign: "center" }}>{f.severity}</span>
      <span style={{ alignSelf: "start", fontFamily: "var(--mono)", fontSize: 12, color: "var(--c-ink-4)" }}>{(f.owasp || "").split(":")[0] || "—"}</span>
      <div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: "var(--c-ink)" }}>{f.title}</span>
          {originLabel(f.origin) && (
            <span style={{ fontSize: 11, padding: "1px 6px", borderRadius: 3, border: "1px solid currentColor", color: ORIGIN_COLOR[f.origin ?? "introduced"] }}>
              {originLabel(f.origin)}
            </span>
          )}
        </div>
        {ruleTagLine(f) && (
          <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--c-ink-4)", marginTop: 2 }}>{ruleTagLine(f)}</div>
        )}
        <div style={{ fontSize: 12, color: "var(--c-ink-3)", lineHeight: 1.5, marginTop: 3 }}>{f.detail}</div>
        {(f.filePath || f.lineRef) && (
          <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--c-ink-4)", marginTop: 4 }} title={f.filePath}>
            📍 {f.filePath ? (f.filePath.split("/").pop() ?? f.filePath) : ""}{f.lineRef ? `:${f.lineRef.replace(/^L/, "")}` : ""}
          </div>
        )}
        <button className="bm-ghost" onClick={() => setOpen((o) => !o)} style={{ border: "none", padding: "4px 0", color: "var(--c-ink-3)", fontSize: 12 }}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}Remediation
        </button>
        {open && (
          <div style={{ fontSize: 12, color: "var(--c-ink-2)", lineHeight: 1.5, borderLeft: "2px solid var(--c-blue)", paddingLeft: 8, marginTop: 2 }}>{f.remediation || "—"}</div>
        )}
        <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
          {pushed && f.plmTicketKey && (
            <button onClick={() => f.plmTicketUrl && window.open(f.plmTicketUrl, "_blank")} style={{ fontSize: "var(--fs-xs)", background: "var(--c-green-bg)", color: "var(--c-green)", border: "1px solid var(--c-green)", padding: "2px 8px", borderRadius: 3, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 3 }}>
              ✓ {f.plmTicketKey} <ExternalLink size={10} />
            </button>
          )}
          {runId && (
            <button onClick={() => navigate(`/runs/${runId}`)} style={{ fontSize: "var(--fs-xs)", background: "var(--c-blue-bg)", color: "var(--c-blue)", border: "1px solid var(--c-blue)", padding: "2px 8px", borderRadius: 3, cursor: "pointer" }}>
              ▶ Run #{runId}
            </button>
          )}
        </div>
      </div>
      {!isInfo && !canAct && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {pushed && <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-green)", textAlign: "center" }}>Pushed ✓</span>}
          {runId != null && (
            <button className="bm-ghost" onClick={() => navigate(`/runs/${runId}`)} style={{ justifyContent: "center" }}>View fix →</button>
          )}
        </div>
      )}
      {!isInfo && canAct && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {pushed ? (
            <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-green)", textAlign: "center" }}>Pushed ✓</span>
          ) : showPushPicker ? (
            <div style={{ border: "1px solid var(--c-border)", borderRadius: 4, background: "var(--c-surface)", padding: 8, display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ fontSize: 11, color: "var(--c-ink-3)", fontWeight: 600 }}>Create as:</div>
              {(["bug", "subtask"] as const).map((t) => (
                <label key={t} style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 12, color: "var(--c-ink)", cursor: "pointer" }}>
                  <input type="radio" name={`push-${f.id}`} checked={pushIssueType === t} onChange={() => setPushIssueType(t)} />
                  {t === "bug" ? "Bug" : "Sub-task"}
                </label>
              ))}
              <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                <button
                  onClick={() => { setShowPushPicker(false); onPush(pushIssueType); }}
                  disabled={remediating}
                  style={{ background: "var(--c-blue)", color: "#fff", border: "none", fontSize: 11, fontWeight: 600, padding: "3px 10px", borderRadius: 3, cursor: "pointer" }}
                >
                  Push
                </button>
                <button onClick={() => setShowPushPicker(false)} style={{ background: "none", border: "1px solid var(--c-border)", fontSize: 11, padding: "3px 10px", borderRadius: 3, cursor: "pointer", color: "var(--c-ink-3)" }}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button className="bm-ghost" onClick={() => { setPushIssueType(defaultIssueType); setShowPushPicker(true); }} disabled={remediating} style={{ justifyContent: "center" }}>
              {remediating ? <Loader2 size={11} className="animate-spin" /> : <Upload size={11} />}{remediating ? "Pushing…" : "Push to PLM"}
            </button>
          )}
          {runId ? (
            <button className="bm-ghost" onClick={() => navigate(`/runs/${runId}`)} style={{ justifyContent: "center" }}>View fix →</button>
          ) : (
            <button
              onClick={onRemediate}
              disabled={remediating}
              style={{ background: "var(--c-blue)", color: "#fff", border: "none", fontSize: 11, fontWeight: 700, padding: "4px 10px", borderRadius: 3, cursor: remediating ? "default" : "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 4, opacity: remediating ? 0.7 : 1 }}
            >
              {remediating ? <><Loader2 size={11} className="animate-spin" />Starting…</> : <><Zap size={11} />Remediate Now</>}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function AegisSection({ run, runId, onScan, scanning, held, navigate, onChanged, canAct }: {
  run: Run;
  /** Scan, push and remediate are the run owner's (TA-1). The override keeps its own policy. */
  canAct: boolean;
  runId: number;
  onScan: (again?: boolean) => void;
  scanning: boolean;
  /** Someone else holds the scan: a still, disabled button under their HeldNote, never a spinner. */
  held: boolean;
  navigate: (to: string) => void;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const { team } = useTeam();
  const [issueTypePref, setIssueTypePref] = useState<AegisIssueTypePref>("smart");
  useEffect(() => {
    if (!team) return;
    fetchTeamIntegrations(team.id)
      .then((rows) => {
        const v = rows.find((r) => r.key === "AEGIS_JIRA_ISSUE_TYPE")?.value;
        if (v === "bug" || v === "subtask" || v === "smart") setIssueTypePref(v);
      })
      .catch(() => {});
  }, [team]);
  const status = run.securityScanStatus;
  const scan = run.securityScan;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [remediatingId, setRemediatingId] = useState<string | null>(null);
  const [bulkPushing, setBulkPushing] = useState(false);
  const [findingStates, setFindingStates] = useState<Record<string, FindingLocalState>>({});
  const [overrides, setOverrides] = useState<AegisOverrideRow[]>([]);
  const [policy, setPolicy] = useState<OverridePolicy | null>(null);
  const [overrideOpen, setOverrideOpen] = useState(false);

  // Whether an override exists, and whether this viewer may add one, both come
  // from the server — the client never re-derives the segregation-of-duties rule.
  const loadOverrides = useCallback(() => {
    if (status !== "done") return;
    fetchSecurityOverrides(runId)
      .then((r) => {
        setOverrides(r.overrides);
        setPolicy(r.policy);
      })
      .catch(() => {});
  }, [runId, status]);
  useEffect(loadOverrides, [loadOverrides]);

  // New findings first, then any from before findings were placed, then those
  // already in the file (SEC-1). Informational notes arrive as observations.
  const findings = orderFindings(scan?.findings ?? []);
  const observations = scan?.observations ?? [];
  const selectableIds = findings
    .filter((f) => canAct && f.severity !== "info" && !(f.pushedToBoard || f.plmTicketKey || findingStates[f.id]?.pushed))
    .map((f) => f.id);
  const allSelected = selectableIds.length > 0 && selected.size === selectableIds.length;
  const someSelected = selected.size > 0 && !allSelected;

  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(selectableIds));
  const toggle = (id: string, v: boolean) =>
    setSelected((prev) => {
      const n = new Set(prev);
      if (v) n.add(id);
      else n.delete(id);
      return n;
    });

  const remediate = async (id: string, action: "push" | "remediate-now", issueType?: AegisIssueType) => {
    setRemediatingId(id);
    try {
      const res = await remediateAegisFinding(runId, id, action, issueType);
      setFindingStates((prev) => ({
        ...prev,
        [id]: { pushed: true, runId: res.newRunId ?? prev[id]?.runId, status: action === "remediate-now" ? "running" : undefined },
      }));
      setSelected((prev) => {
        const n = new Set(prev);
        n.delete(id);
        return n;
      });
      if (action === "remediate-now" && res.newRunId) {
        toast({ title: `${res.ticketKey} created`, description: `Remediation run #${res.newRunId} queued — starts in a few minutes. Opening…` });
        setTimeout(() => navigate(`/runs/${res.newRunId}`), 1200);
      } else {
        toast({ title: `${res.ticketKey} created`, description: "Appearing on the board." });
        onChanged();
      }
    } catch (err) {
      toast({ title: "Remediation failed", description: err instanceof ApiError ? err.message : "Try again.", variant: "destructive" });
    } finally {
      setRemediatingId(null);
    }
  };

  const onRemediateNow = (f: AegisFinding) => {
    if (window.confirm(`This will create a tracker ticket for "${f.title}" and immediately start a new run to fix it.\n\nContinue?`)) {
      // Remediate Now is always a standalone Bug — a sub-task would not make sense.
      void remediate(f.id, "remediate-now", "bug");
    }
  };

  const pushSelected = async () => {
    const ids = [...selected];
    setBulkPushing(true);
    for (const id of ids) {
      try {
        const finding = findings.find((f) => f.id === id);
        const issueType = finding ? resolveAegisIssueType(issueTypePref, finding.severity) : undefined;
        await remediateAegisFinding(runId, id, "push", issueType);
        setFindingStates((prev) => ({ ...prev, [id]: { ...prev[id], pushed: true } }));
      } catch {
        /* continue with the rest */
      }
    }
    setSelected(new Set());
    setBulkPushing(false);
    toast({ title: `Pushed ${ids.length} finding${ids.length === 1 ? "" : "s"} to the tracker` });
    onChanged();
  };

  const header = (right?: React.ReactNode) => (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: status === "done" && scan ? 12 : 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <ShieldAlert size={16} style={{ color: "var(--c-amber)" }} />
        <span style={{ fontSize: "var(--fs-lg)", fontWeight: 600 }}>Aegis · Security</span>
      </div>
      {right}
    </div>
  );

  // Idle — offer the scan.
  if (!status) {
    return (
      <div style={{ border: "1px solid var(--c-border)", borderRadius: 4, background: "var(--c-bg)", padding: "10px 14px" }}>
        {header(
          canAct ? (
            <button className="bm-ghost" onClick={() => onScan()} disabled={scanning || held}>
              {scanning ? <><Loader2 size={12} className="animate-spin" />Scanning…</> : <><ShieldAlert size={14} />Run Aegis security scan</>}
            </button>
          ) : (
            <span style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-4)" }}>Not scanned yet.</span>
          ),
        )}
      </div>
    );
  }

  if (status === "running") {
    return (
      <div style={{ border: "1px solid var(--c-border)", borderRadius: 4, background: "var(--c-bg)", padding: "10px 14px" }}>
        {header(
          held ? (
            <button className="bm-ghost" disabled><ShieldAlert size={14} />Run Aegis security scan</button>
          ) : (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--c-amber)", animation: "bmblink 1.4s infinite" }} />
            <span style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-3)" }}>Aegis scanning for vulnerabilities…</span>
          </span>
          ),
        )}
      </div>
    );
  }

  if (status === "failed") {
    return (
      <div style={{ border: "1px solid var(--c-border)", borderRadius: 4, background: "var(--c-bg)", padding: "10px 14px" }}>
        {header(
          <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-amber)" }}>Aegis scan failed.</span>
            {canAct && (
              <button className="bm-ghost" onClick={() => onScan()} disabled={scanning || held}>
                {scanning ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}Retry
              </button>
            )}
          </span>,
        )}
      </div>
    );
  }

  if (status !== "done" || !scan) return null;

  const blocked = scan.gateDecision === "blocked";
  const unscanned = scan.unscannedFiles ?? [];
  const filesTotal = scan.filesTotal ?? scan.filesScanned ?? undefined;
  const coverage = filesTotal != null ? `${scan.filesScanned ?? 0}/${filesTotal} file(s) scanned` : null;
  const partial = partialLines(scan);
  return (
    <div style={{ border: "1px solid var(--c-border)", borderRadius: 4, background: "var(--c-bg)", padding: "10px 14px" }}>
      {header(
        canAct && canScanAgain(run) ? (
          <button className="bm-ghost" onClick={() => onScan(true)} disabled={scanning || held}>
            {scanning ? <><Loader2 size={12} className="animate-spin" />Scanning…</> : <><RotateCcw size={12} />Scan again</>}
          </button>
        ) : undefined,
      )}

      {blocked ? (
        <div style={{ background: "var(--c-amber-bg)", border: "2px solid var(--c-amber)", padding: "12px 16px", borderRadius: 4, marginBottom: 14, animation: "bmrise 0.3s ease-out both" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <ShieldX size={16} style={{ color: "var(--c-amber)" }} />
            <span style={{ fontSize: 15, fontWeight: 700, color: "var(--c-amber)" }}>Security gate blocked</span>
          </div>
          <div style={{ fontSize: 13, color: "var(--c-amber)", marginTop: 4 }}>{scan.gateReason}</div>
          <div style={{ fontSize: 12, fontFamily: "var(--mono)", color: "var(--c-amber)", marginTop: 6 }}>
            {scan.criticalCount} critical · {scan.highCount} high{coverage ? ` · ${coverage}` : ""} · resolve to unblock PR
          </div>
          {unscanned.length > 0 && (
            <div style={{ fontSize: 12, color: "var(--c-amber)", marginTop: 8, borderTop: "1px solid var(--c-amber)", paddingTop: 6 }}>
              <strong>Could not scan {unscanned.length} file(s)</strong> — an unscanned file is not a clean file, so the gate fails closed.{canAct && canScanAgain(run) ? " Use Scan again to retry:" : ""}
              <div style={{ fontFamily: "var(--mono)", fontSize: 11, marginTop: 3 }}>{unscanned.join(", ")}</div>
            </div>
          )}
          {/* The gate decision stays blocked — that is what Aegis found. An
              override sits on top of it, visible to everyone who opens the run. */}
          {overrides.map((o) => (
            <OverrideRecord key={o.id} o={o} />
          ))}
        </div>
      ) : (
        <div style={{ background: "var(--c-green-bg)", border: "1px solid var(--c-green)", padding: "10px 14px", borderRadius: 4, marginBottom: 14, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <ShieldCheck size={14} style={{ color: "var(--c-green)" }} />
          <span style={{ fontSize: 13, color: "var(--c-green)" }}>{scan.gateReason}</span>
          {coverage && <span style={{ fontSize: 12, fontFamily: "var(--mono)", color: "var(--c-green)", marginLeft: "auto" }}>{coverage}</span>}
        </div>
      )}

      {/* Provenance for this decision. Shown on every scan, not just the
          fallback: a gate that blocks a merge is evidence, and evidence needs a
          provenance line. The AGENT is named, never the model id behind it: one
          model id serves Raptia, Veria, Aegis and Narratia alike, so it
          identifies nothing a reader can act on. The id stays in the stored
          column and in the logs. The fallback carries its reason either way, so
          a scan that did not run on the usual model is never silent. */}
      {scan.model && (
        <div style={{ fontSize: 12, color: "var(--c-ink-4)", marginTop: -6, marginBottom: 14 }}>
          Scanned by Aegis
          {scan.modelFallbackReason && (
            <span style={{ color: "var(--c-amber)" }}> — {scan.modelFallbackReason}</span>
          )}
        </div>
      )}

      {/* A partly scanned file counts as scanned for the gate; what was left
          out is said here, in amber, with its lines (SEC-1). */}
      {partial.map((line) => (
        <div key={line} style={{ fontSize: 12, color: "var(--c-amber)", marginTop: -6, marginBottom: 10 }}>{line}</div>
      ))}

      {findings.length > 0 && (
        <>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, paddingBottom: 10, borderBottom: "1px solid var(--c-border)", marginBottom: 8 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: selectableIds.length ? "pointer" : "default" }}>
              {canAct && (
                <Checkbox
                  checked={allSelected ? true : someSelected ? "indeterminate" : false}
                  onCheckedChange={toggleAll}
                  disabled={selectableIds.length === 0}
                />
              )}
              <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-4)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                Aegis findings · {findingsHeader(findings)}
              </span>
            </label>
            {selected.size > 0 && (
              <button className="bm-ghost" onClick={pushSelected} disabled={bulkPushing}>
                {bulkPushing ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
                {bulkPushing ? "Pushing…" : `Push ${selected.size} selected`}
              </button>
            )}
          </div>
          {findings.map((f, i) => (
            <AegisFindingRow
              key={f.id}
              f={f}
              last={i === findings.length - 1}
              selectable={selectableIds.includes(f.id)}
              selected={selected.has(f.id)}
              onToggle={(v) => toggle(f.id, v)}
              remediating={remediatingId === f.id || bulkPushing}
              state={findingStates[f.id]}
              defaultIssueType={resolveAegisIssueType(issueTypePref, f.severity)}
              onPush={(issueType) => remediate(f.id, "push", issueType)}
              onRemediate={() => onRemediateNow(f)}
              navigate={navigate}
              canAct={canAct}
            />
          ))}
        </>
      )}

      {observations.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary style={{ cursor: "pointer", fontSize: "var(--fs-xs)", color: "var(--c-ink-4)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
            {observationsTitle(observations.length)}
          </summary>
          {observations.map((o, i) => (
            <div key={`${o.filePath}-${i}`} style={{ padding: "8px 0", borderBottom: i === observations.length - 1 ? "none" : "1px solid var(--c-border)" }}>
              <div style={{ fontSize: 13, color: "var(--c-ink-2)" }}>{o.title}</div>
              {o.detail && <div style={{ fontSize: 12, color: "var(--c-ink-3)", lineHeight: 1.5, marginTop: 3 }}>{o.detail}</div>}
              <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--c-ink-4)", marginTop: 4 }} title={o.filePath}>
                {o.filePath.split("/").pop() ?? o.filePath}
              </div>
            </div>
          ))}
        </details>
      )}

      {/* Deliberately the last thing in the section, below every finding and
          well away from Commit. Overriding is the option of last resort and it
          should read as one, not as the button nearest your cursor. */}
      {blocked && overrides.length === 0 && policy && (
        <div style={{ marginTop: 16, paddingTop: 12, borderTop: "1px solid var(--c-border)" }}>
          <div style={{ fontSize: "var(--fs-xs)", textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--c-ink-4)" }}>
            Last resort
          </div>
          <p style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-3)", lineHeight: 1.55, margin: "6px 0 10px" }}>
            If this block is a false positive or a risk your team has accepted, an admin can clear the gate. The
            findings stay on the record, and the override is logged with a reason and visible to your team's admins.
          </p>
          {policy.canOverride ? (
            <button
              onClick={() => setOverrideOpen(true)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontSize: "var(--fs-sm)",
                fontWeight: 600,
                padding: "5px 12px",
                borderRadius: 3,
                background: "transparent",
                color: "var(--c-amber)",
                border: "1px solid var(--c-amber)",
                cursor: "pointer",
              }}
            >
              <ShieldX size={13} />
              Override security gate…
            </button>
          ) : (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-4)", lineHeight: 1.5 }}>{policy.blockedReason}</div>
          )}
        </div>
      )}

      {policy && (
        <SecurityOverrideDialog
          runId={runId}
          scan={scan}
          policy={policy}
          open={overrideOpen}
          onOpenChange={setOverrideOpen}
          onDone={() => {
            loadOverrides();
            onChanged();
          }}
        />
      )}
    </div>
  );
}

/**
 * An override that already happened. Reads as a record, not an alert: the block
 * above it is the alert, this says who cleared it and on what grounds.
 */
function OverrideRecord({ o }: { o: AegisOverrideRow }) {
  return (
    <div style={{ marginTop: 10, borderTop: "1px solid var(--c-amber)", paddingTop: 8 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: "var(--c-amber)" }}>
        Security gate overridden by {o.overriddenByName} on{" "}
        {new Date(o.createdAt).toLocaleString()}
      </div>
      <div style={{ fontSize: 13, color: "var(--c-amber)", marginTop: 3, lineHeight: 1.5 }}>“{o.reason}”</div>
      {o.sameActor && (
        <div style={{ fontSize: 12, color: "var(--c-amber)", marginTop: 5 }}>
          Self-override — the same person triggered this run and cleared its gate.
        </div>
      )}
      {!o.statusReposted && (
        <div style={{ fontSize: 12, color: "var(--c-amber)", marginTop: 5 }}>
          The security check on the pull request could not be updated (non-GitHub repository, or no GitHub token), so
          branch protection may still block the merge.
        </div>
      )}
    </div>
  );
}

// onReview and onRemediate are absent for a viewer the server would refuse (TA-1).
function VeriaReview({ run, hasCriteria, onReview, reviewing, held, onRemediate, drafting, failure }: { run: Run; hasCriteria: boolean | null; onReview?: () => void; reviewing: boolean; /** Someone else holds the review: a still, disabled button under their HeldNote, never a spinner. */ held: boolean; onRemediate?: () => void; drafting: boolean; failure: ServerFailure | null }) {
  if (run.reviewStatus === "running") {
    if (held) {
      return (
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 0" }}>
          <button className="bm-ghost" disabled><ShieldCheck size={12} />Run Veria</button>
        </div>
      );
    }
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 0" }}>
        <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--c-amber)", animation: "bmblink 1.4s infinite" }} />
        <span style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-3)" }}>Veria reviewing committed code…</span>
      </div>
    );
  }

  if (run.reviewStatus === "failed") {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 0" }}>
        <AlertCircle size={13} style={{ color: "var(--c-amber)" }} />
        <span style={{ fontSize: "var(--fs-sm)", color: "var(--c-amber)" }}>Veria could not complete the review.</span>
        {failure && <span style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)" }}>{serverFailureLine(failure)}</span>}
        {onReview && (
          <button className="bm-ghost" style={{ marginLeft: "auto" }} onClick={onReview} disabled={reviewing || held}>
            {reviewing ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}Retry
          </button>
        )}
      </div>
    );
  }

  const review = run.review;
  if (run.reviewStatus !== "done" || !review) return null;

  const { covered, missed, partial } = review.acCoverage;
  // Green only when there were criteria and every reported one is covered (0057).
  const coverageNote = veriaCoverageNote({ hasCriteria, covered: covered.length, partial: partial.length, missed: missed.length });

  return (
    <div style={{ animation: "bmrise 0.3s ease-out both" }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 0", borderBottom: "1px solid var(--c-border)" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontFamily: "var(--mono)", fontSize: "var(--fs-sm)", color: "var(--c-ink-3)", fontWeight: 700 }}>
          <ShieldCheck size={12} style={{ color: "var(--c-amber)" }} />Veria
        </span>
        <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-4)" }}>
          Reviewed {formatDistanceToNow(new Date(review.generatedAt), { addSuffix: true })}
        </span>
      </div>

      {/* Summary */}
      <p style={{ borderLeft: "3px solid var(--c-amber)", paddingLeft: 10, margin: "10px 0", fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", lineHeight: 1.6 }}>
        {review.summary}
      </p>

      {/* AC coverage */}
      <div style={{ fontSize: "var(--fs-xs)", textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--c-ink-4)", fontWeight: 600, marginBottom: 8 }}>Acceptance criteria</div>
      {coverageNote && (
        <div style={{ fontSize: "var(--fs-xs)", color: coverageNote.tone === "green" ? "var(--c-green)" : "var(--c-ink-4)", marginBottom: 6 }}>{coverageNote.text}</div>
      )}
      {hasCriteria !== false && (
        <>
          {covered.map((c, i) => <CoverageRow key={`c${i}`} icon={Check} color="var(--c-green)" text={c} />)}
          {partial.map((c, i) => <CoverageRow key={`p${i}`} icon={AlertCircle} color="var(--c-amber)" text={c} />)}
          {missed.map((c, i) => <CoverageRow key={`m${i}`} icon={X} color="var(--c-amber)" text={c} />)}
        </>
      )}

      {/* Findings */}
      {review.findings.length > 0 && (
        <>
          <div style={{ fontSize: "var(--fs-xs)", textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--c-ink-4)", fontWeight: 600, margin: "14px 0 6px" }}>Findings</div>
          {review.findings.map((f, i) => <FindingRow key={i} f={f} />)}
        </>
      )}

      {/* Reviewer note */}
      {review.reviewerNote && (
        <div style={{ marginTop: 12, background: "var(--c-amber-bg)", borderLeft: "3px solid var(--c-amber)", padding: "8px 12px", display: "flex", gap: 7, alignItems: "flex-start" }}>
          <Eye size={12} style={{ color: "var(--c-amber)", flexShrink: 0, marginTop: 1 }} />
          <span style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)" }}>
            <span style={{ fontWeight: 600, color: "var(--c-ink)" }}>Focus: </span>{review.reviewerNote}
          </span>
        </div>
      )}

      {/* Remediate — draft an editable fix prompt from these findings, then re-run. */}
      {onRemediate && (
      <div style={{ marginTop: 14, display: "flex", justifyContent: "flex-end" }}>
        <button
          onClick={onRemediate}
          disabled={drafting}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            fontSize: "var(--fs-sm)",
            fontWeight: 600,
            padding: "6px 12px",
            borderRadius: 3,
            background: "transparent",
            color: "var(--c-blue)",
            border: "1px solid var(--c-blue)",
            cursor: drafting ? "default" : "pointer",
            opacity: drafting ? 0.7 : 1,
          }}
          title="Draft a fix prompt from these findings, then re-run"
        >
          {drafting ? <Loader2 size={12} className="animate-spin" /> : <Wand2 size={12} />}
          {drafting ? "Drafting…" : "Remediate review comments"}
        </button>
      </div>
      )}
    </div>
  );
}

function CoverageRow({ icon: Icon, color, text }: { icon: typeof Check; color: string; text: string }) {
  return (
    <div style={{ display: "flex", gap: 6, padding: "4px 0", alignItems: "flex-start" }}>
      <Icon size={11} style={{ color, flexShrink: 0, marginTop: 2 }} />
      <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-2)" }}>{text}</span>
    </div>
  );
}

function FindingRow({ f }: { f: ReviewFinding }) {
  const Icon = FINDING_ICON[f.type];
  const color = FINDING_COLOR[f.type];
  const sev = f.severity ? SEVERITY_STYLE[f.severity] : null;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "14px 56px 1fr", gap: 8, padding: "7px 0", borderBottom: "1px solid var(--c-border)" }}>
      <Icon size={12} style={{ color, marginTop: 2 }} />
      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        <span style={{ fontSize: "var(--fs-xs)", textTransform: "uppercase", fontWeight: 700, color }}>{f.type}</span>
        {sev && f.type !== "strength" && (
          <span style={{ fontSize: "var(--fs-xs)", padding: "1px 4px", borderRadius: 2, background: sev.bg, color: sev.fg, alignSelf: "flex-start" }}>{f.severity}</span>
        )}
      </div>
      <div>
        <div style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--c-ink)", marginBottom: 2 }}>{f.title}</div>
        <div style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-3)", lineHeight: 1.5 }}>{f.detail}</div>
        <div style={{ display: "flex", gap: 8, marginTop: 2, flexWrap: "wrap" }}>
          {f.filePath && <span style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", color: "var(--c-ink-4)" }} title={f.filePath}>📄 {f.filePath.split("/").pop()}</span>}
          {f.acRef && <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-4)", fontStyle: "italic" }}>{f.acRef}</span>}
        </div>
      </div>
    </div>
  );
}

// ── Explanation report (governance artifact) ────────────────────────────────
// Renders, in plain language, WHY the committed AI change was accepted — from
// data Synthesia + the Phase 3 coherence checker already stored on the
// suggestion. Deterministic (no AI call). Written as prose, not a debug panel.
function verdictLabel(v: "strong" | "adequate" | "weak"): string {
  return v === "strong" ? "Strong" : v === "adequate" ? "Adequate" : "Needs work";
}
function verdictColor(v: "strong" | "adequate" | "weak"): string {
  return v === "strong" ? "var(--c-green)" : v === "adequate" ? "var(--c-ink-2)" : "var(--c-amber)";
}

/** Plain-language coherence line. C#-aware: the Phase 3 checker only runs on C#,
 *  so a 'passed' on a non-C# change is an auto-pass, NOT a clean bill of health —
 *  say so rather than overstating. Cross-file checks need ≥2 C# files. */
function coherenceExplanation(sug: RunSuggestion): { color: string; text: string } {
  const findings = sug.coherenceFindings ?? [];
  const csFiles = sug.files.filter((f) => f.filePath?.endsWith(".cs"));
  if (sug.coherenceStatus === "failed") {
    const errs = findings.filter((f) => f.severity === "error").map((f) => f.message);
    return { color: "var(--c-amber)", text: `Did not pass structural coherence checks — ${errs.join("; ") || "cross-file inconsistencies were detected"}.` };
  }
  if (sug.coherenceStatus === "warnings") {
    const warns = findings.filter((f) => f.severity === "warning").map((f) => f.message);
    return { color: "var(--c-amber)", text: `Passed with warnings — ${warns.join("; ") || "minor cross-file notes"}.` };
  }
  if (sug.coherenceStatus === "passed") {
    if (csFiles.length >= 2) return { color: "var(--c-green)", text: "Passed — no cross-file coherence issues detected across the C# changes." };
    if (csFiles.length === 1) return { color: "var(--c-ink-4)", text: "Single-file C# change — no cross-file coherence to check." };
    return { color: "var(--c-ink-4)", text: "Not applicable — structural coherence checks currently run on C# changes only." };
  }
  return { color: "var(--c-ink-4)", text: "Not evaluated for this change." };
}

/** The dimensions (weighted) where the committed suggestion beat the alternative,
 *  top two — the reason it was recommended over the other agent. */
function decidingDimensions(committed: RunSuggestion, alternative: RunSuggestion | null): string[] {
  const b = committed.scoreBreakdown;
  const a = alternative?.scoreBreakdown;
  if (!b || !a) return [];
  return DIMENSIONS.map(({ key, label }) => {
    const cb = b[key];
    const ab = a[key];
    if (!cb || !ab) return null;
    return { label, margin: (cb.score - ab.score) * cb.weight };
  })
    .filter((x): x is { label: string; margin: number } => x != null && x.margin > 0)
    .sort((x, y) => y.margin - x.margin)
    .slice(0, 2)
    .map((m) => m.label.toLowerCase());
}

function ExplanationSection({
  committed,
  alternative,
  confidenceScore,
  approvedBy,
  approvedAt,
}: {
  committed: RunSuggestion;
  alternative: RunSuggestion | null;
  confidenceScore: number | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
}) {
  const b = committed.scoreBreakdown;
  if (!b) return null;
  const agentName = agentDisplay(committed.agent).name;
  const altName = alternative ? agentDisplay(alternative.agent).name : null;
  const deciding = decidingDimensions(committed, alternative);
  const coh = coherenceExplanation(committed);

  const leadClause =
    altName && deciding.length > 0
      ? `, ahead of ${altName} on ${deciding.join(" and ")}`
      : altName
        ? `, chosen over ${altName}`
        : "";

  return (
    <div style={{ animation: "bmrise 0.3s ease-out both" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 0", borderBottom: "1px solid var(--c-border)" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontFamily: "var(--mono)", fontSize: "var(--fs-sm)", color: "var(--c-ink-3)", fontWeight: 700 }}>
          <FileCheck size={12} style={{ color: "var(--c-blue)" }} />Why this change was accepted
        </span>
      </div>

      <p style={{ fontSize: "var(--fs-base)", color: "var(--c-ink-2)", lineHeight: 1.55, margin: "12px 0 0" }}>
        {agentName} produced the recommended implementation
        {committed.score != null ? `, scoring ${committed.score}/10 overall` : ""}
        {leadClause}.{b.overallNarrative ? ` ${b.overallNarrative}` : ""}
      </p>

      <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
        {DIMENSIONS.map(({ key, label }) => {
          const d = b[key];
          if (!d) return null;
          return (
            <div key={key} style={{ display: "flex", gap: 10, fontSize: "var(--fs-sm)", lineHeight: 1.45 }}>
              <span style={{ minWidth: 132, flexShrink: 0, color: "var(--c-ink)", fontWeight: 600 }}>{label}</span>
              <span style={{ minWidth: 80, flexShrink: 0, color: verdictColor(d.verdict), fontWeight: 600 }}>{verdictLabel(d.verdict)}</span>
              <span style={{ color: "var(--c-ink-3)" }}>{d.reason}</span>
            </div>
          );
        })}
      </div>

      <div style={{ marginTop: 12, fontSize: "var(--fs-sm)", lineHeight: 1.45 }}>
        <span style={{ color: "var(--c-ink)", fontWeight: 600 }}>Cross-file coherence: </span>
        <span style={{ color: coh.color }}>{coh.text}</span>
      </div>

      {confidenceScore != null && (
        <div style={{ marginTop: 8, fontSize: "var(--fs-sm)", color: "var(--c-ink-3)", lineHeight: 1.45 }}>
          <span style={{ color: "var(--c-ink)", fontWeight: 600 }}>Plan confidence: </span>
          {Math.round(confidenceScore * 100)}% — the pre-generation confidence in the retrieved file set for this change.
        </div>
      )}

      {/* The agent, not the model id it ran on. Still gated on `model` so a
          suggestion that recorded no provenance states none, as before. */}
      {committed.model && (
        <div style={{ marginTop: 8, fontSize: "var(--fs-sm)", color: "var(--c-ink-3)", lineHeight: 1.45 }}>
          <span style={{ color: "var(--c-ink)", fontWeight: 600 }}>Generated by: </span>
          {agentName}
        </div>
      )}

      {approvedBy && (
        <div style={{ marginTop: 8, fontSize: "var(--fs-sm)", color: "var(--c-ink-3)", lineHeight: 1.45 }}>
          <span style={{ color: "var(--c-ink)", fontWeight: 600 }}>Human approval: </span>
          this plan was gated for review and approved by {approvedBy}
          {approvedAt ? ` on ${new Date(approvedAt).toLocaleString()}` : ""}.
        </div>
      )}
    </div>
  );
}

function ScoreAnalysis({ breakdown, defaultOpen = false }: { breakdown: ScoreBreakdown; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div style={{ borderTop: "1px solid var(--c-border)" }}>
      <button
        onClick={() => setOpen((o) => !o)}
        className="bm-ghost"
        style={{ border: "none", margin: "8px 14px", padding: "2px 0", color: "var(--c-ink-3)" }}
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}Score analysis
      </button>

      {open && (
        <div style={{ borderTop: "1px solid var(--c-border)", padding: "12px 16px" }}>
          {breakdown.overallNarrative && (
            <p style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", lineHeight: 1.6, borderLeft: "3px solid var(--c-blue)", background: "var(--c-blue-bg)", padding: "10px 12px", marginBottom: 12 }}>
              {breakdown.overallNarrative}
            </p>
          )}

          {DIMENSIONS.filter(({ key }) => breakdown[key]).map(({ key, label }, i, shown) => {
            const d = breakdown[key]!;
            const vs = VERDICT_STYLE[d.verdict] ?? VERDICT_STYLE.adequate;
            return (
              <div key={key} style={{ display: "grid", gridTemplateColumns: "120px 1fr 48px 80px", gap: 10, alignItems: "center", padding: "6px 0", borderBottom: i < shown.length - 1 ? "1px solid var(--c-border)" : "none" }}>
                <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-3)", textTransform: "uppercase", letterSpacing: "0.05em" }}>{label}</span>
                <span style={{ height: 4, background: "var(--c-raised)", display: "block", borderRadius: 2 }}>
                  <span className="score-fill" style={{ display: "block", height: 4, background: "var(--c-blue)", width: `${Math.max(0, Math.min(100, d.score))}%`, borderRadius: 2 }} />
                </span>
                <span style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", color: "var(--c-ink-2)", fontWeight: 600 }}>{Math.round(d.score)}</span>
                <span style={{ justifySelf: "start", fontSize: "var(--fs-xs)", fontWeight: 700, textTransform: "uppercase", padding: "2px 6px", borderRadius: 3, background: vs.bg, color: vs.fg }}>{d.verdict}</span>
              </div>
            );
          })}

          {(breakdown.ambiguityHandling || breakdown.surgicalPrecision) && (
            <div style={{ borderTop: "1px dashed var(--c-border)", marginTop: 10, paddingTop: 10 }}>
              <div style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--c-ink-4)", marginBottom: 8 }}>Behaviour signals</div>
              {([
                ["Ambiguity handling", breakdown.ambiguityHandling],
                ["Surgical precision", breakdown.surgicalPrecision],
              ] as const)
                .filter(([, d]) => d)
                .map(([label, d]) => (
                  <div key={label} style={{ display: "grid", gridTemplateColumns: "140px 1fr", gap: 10, alignItems: "start", padding: "5px 0" }}>
                    <span style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--c-ink-4)" }}>{label}</span>
                    <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-2)", lineHeight: 1.5 }}>{d!.reason || "—"}</span>
                  </div>
                ))}
            </div>
          )}

          <p style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-4)", marginTop: 10 }}>
            Weights: Correctness 30% · Coherence 15% · Conventions 15% · AC coverage 15% · Readability 15% · Diff proportionality 10%
          </p>
        </div>
      )}
    </div>
  );
}

function ConfidenceStrip({ suggestions }: { suggestions: RunSuggestion[] }) {
  const recommended = suggestions.find((s) => s.recommendation === "Recommended") ?? suggestions[0];
  const b = recommended?.scoreBreakdown;
  if (!b) return null;
  const colour = b.confidence >= 80 ? "var(--c-green)" : b.confidence >= 60 ? "var(--c-amber)" : "var(--c-ink-3)";
  // M-3e: the candidates made the same change and it was scored once, so
  // there is no confidence figure to show.
  const same = confidenceFigure(b);
  if (same.kind === "same") {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 16, background: "var(--c-surface)", border: "1px solid var(--c-border)", padding: "10px 16px" }}>
        <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-4)", textTransform: "uppercase", letterSpacing: "0.07em", fontWeight: 600 }}>Synthesis</span>
        <span style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)" }}>{same.text}</span>
      </div>
    );
  }
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 16, background: "var(--c-surface)", border: "1px solid var(--c-border)", padding: "10px 16px" }}>
      <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-4)", textTransform: "uppercase", letterSpacing: "0.07em", fontWeight: 600 }}>Synthesis confidence</span>
      <span style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-xl)", fontWeight: 600, color: colour }}>{Math.round(b.confidence)}%</span>
      {b.confidenceReason && (
        <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-3)", maxWidth: 300, textWrap: "pretty" }}>{b.confidenceReason}</span>
      )}
    </div>
  );
}

/** True when someone other than the viewer holds an action on the run (TA-5). */
function othersBusy(busy: RunBusy | null | undefined): boolean {
  return Object.values(busy ?? {}).some((b) => b != null && !b.byMe);
}

/** "<name> is doing this now.", in amber, above the section it holds (TA-5). */
function HeldNote({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p role="status" style={{ margin: "0 0 8px", fontSize: "var(--fs-sm)", color: "var(--c-amber)" }}>
      {text}
    </p>
  );
}
