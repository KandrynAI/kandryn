import { useEffect, useState } from "react";
import { useParams, useLocation, useSearch, Link } from "wouter";
import KnowledgePanel from "@/components/knowledge/KnowledgePanel";
import UiStylePanel from "@/components/uistyle/UiStylePanel";
import VistaSettingsPanel from "@/components/vista/VistaSettingsPanel";
import { useQuery } from "@tanstack/react-query";
import { showsVistaTab } from "@/lib/vistaSettingsView";
import { JiraCriteriaFieldSection } from "@/components/settings/JiraCriteriaFieldSection";
import {
  fetchProject,
  updateProject,
  deleteProject,
  fetchRepositories,
  fetchVistaSettings,
  moveProjectToWorkspace,
  ApiError,
  type Project,
  type Repository,
} from "@/services/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { ACTIVE_PROJECT_KEY } from "@/lib/activeProject";
import { projectCaps } from "@/lib/capabilities";
import { failureOrMessage } from "@/lib/runFailures";
import { useTeam } from "@/context/TeamContext";
import { missingConnectionNames, moveOffer, PERSONAL_LABEL } from "@/lib/workspaceView";
import { deleteNameMatches, DELETE_IN_FLIGHT_NOTE, DELETE_KEEPS, DELETE_REMOVES } from "@/lib/projectDelete";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const groupLabel = "mb-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";

export default function ProjectSettingsPage() {
  const params = useParams();
  const projectId = Number(params.projectId);
  const [, navigate] = useLocation();
  const { toast } = useToast();
  // Same ?tab= pattern as the user Settings page: read once at mount, local
  // state thereafter, URL left alone. `welcome` is the post-create flag and
  // belongs to the Knowledge tab alone.
  const search = useSearch();
  const query = new URLSearchParams(search);
  const tabParam = query.get("tab");
  const [tab, setTab] = useState<"general" | "knowledge" | "ui-style" | "vista">(
    tabParam === "knowledge" ? "knowledge" : tabParam === "ui-style" ? "ui-style" : tabParam === "vista" ? "vista" : "general",
  );
  // The VistA tab (M-2c) exists only where the server says it applies.
  const vista = useQuery({
    queryKey: ["project", projectId, "vista-settings"],
    queryFn: () => fetchVistaSettings(projectId),
    enabled: Number.isFinite(projectId),
  });
  const showVista = showsVistaTab(vista.data);
  const welcome = query.get("welcome") === "1";

  const [project, setProject] = useState<Project | null>(null);
  const [repos, setRepos] = useState<Repository[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [threshold, setThreshold] = useState("");
  const [savingThreshold, setSavingThreshold] = useState(false);
  const [claudePin, setClaudePin] = useState("");
  const [openaiPin, setOpenaiPin] = useState("");
  const [savingModels, setSavingModels] = useState(false);
  const [savingSoD, setSavingSoD] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { team, isAdmin } = useTeam();
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState<{ line: string; missing: string[] } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [typedName, setTypedName] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    fetchProject(projectId)
      .then((p) => {
        setProject(p);
        setName(p.name);
        setThreshold(p.confidenceThreshold);
        setClaudePin(p.pinnedClaudeModel ?? "");
        setOpenaiPin(p.pinnedOpenaiModel ?? "");
      })
      .catch(() => setProject(null))
      .finally(() => setLoading(false));
    // The project's repository, resolved via project_id (0020).
    fetchRepositories(projectId).then(setRepos).catch(() => {});
  }, [projectId]);

  const saveName = async () => {
    if (!name.trim() || name.trim() === project?.name) return;
    setSavingName(true);
    try {
      const updated = await updateProject(projectId, { name: name.trim() });
      setProject(updated);
      setName(updated.name);
      toast({ title: "Project name updated" });
    } catch (err) {
      toast({ title: "Could not update name", description: err instanceof ApiError ? err.message : undefined, variant: "destructive" });
    } finally {
      setSavingName(false);
    }
  };

  const saveThreshold = async () => {
    const n = Number(threshold);
    if (!Number.isFinite(n) || n < 0 || n > 1) {
      toast({ title: "Enter a value between 0 and 1", variant: "destructive" });
      return;
    }
    setSavingThreshold(true);
    try {
      const updated = await updateProject(projectId, { confidenceThreshold: n });
      setProject(updated);
      setThreshold(updated.confidenceThreshold);
      toast({ title: "Confidence threshold updated" });
    } catch (err) {
      toast({ title: "Could not update threshold", description: err instanceof ApiError ? err.message : undefined, variant: "destructive" });
    } finally {
      setSavingThreshold(false);
    }
  };

  const saveSoD = async (value: boolean) => {
    setSavingSoD(true);
    try {
      const updated = await updateProject(projectId, { requireSecondApprover: value });
      setProject(updated);
      toast({ title: value ? "Second approver required" : "Second-approver requirement turned off" });
    } catch (err) {
      toast({ title: "Could not update", description: err instanceof ApiError ? err.message : undefined, variant: "destructive" });
    } finally {
      setSavingSoD(false);
    }
  };

  const saveModels = async () => {
    setSavingModels(true);
    try {
      const updated = await updateProject(projectId, {
        pinnedClaudeModel: claudePin.trim() || null,
        pinnedOpenaiModel: openaiPin.trim() || null,
      });
      setProject(updated);
      setClaudePin(updated.pinnedClaudeModel ?? "");
      setOpenaiPin(updated.pinnedOpenaiModel ?? "");
      toast({ title: "Model pinning updated" });
    } catch (err) {
      toast({ title: "Could not update model pinning", description: err instanceof ApiError ? err.message : undefined, variant: "destructive" });
    } finally {
      setSavingModels(false);
    }
  };

  // Move a personal project into the active workspace (TA-8). The server
  // decides; a refusal shows its sentence and, when connections are missing,
  // which ones, in words.
  const doMove = async (teamId: number) => {
    setMoving(true);
    setMoveError(null);
    try {
      await moveProjectToWorkspace(projectId, teamId);
      setProject(await fetchProject(projectId));
      toast({ title: "Project moved into the workspace" });
    } catch (err) {
      const body = err instanceof ApiError ? err.body : null;
      setMoveError({
        line: failureOrMessage(body, "The project was not moved. Try again."),
        missing: missingConnectionNames((body as { missing?: unknown } | null)?.missing),
      });
    } finally {
      setMoving(false);
    }
  };

  const closeDelete = () => {
    if (deleting) return;
    setConfirmDelete(false);
    setTypedName("");
    setDeleteError(null);
  };

  const doDelete = async () => {
    if (!project || !deleteNameMatches(typedName, project.name)) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteProject(projectId, typedName.trim());
      if (localStorage.getItem(ACTIVE_PROJECT_KEY) === String(projectId)) {
        localStorage.removeItem(ACTIVE_PROJECT_KEY);
      }
      toast({ title: "Project deleted" });
      navigate("/dashboard");
    } catch (err) {
      // The server's sentence and action, never its raw text. The dialog stays
      // open so the reader sees what happened beside what they asked for.
      setDeleteError(
        err instanceof ApiError
          ? failureOrMessage(err.body, err.status === 404 ? "This project no longer exists." : "The project could not be deleted. Try again.")
          : "The project could not be deleted. Try again.",
      );
      setDeleting(false);
    }
  };

  if (loading) {
    return <div className="mx-auto max-w-2xl px-6 py-6 text-sm text-muted-foreground">Loading…</div>;
  }
  // GET /projects/:id is owner-only, so a team member of a team-visible
  // project cannot load the General tab. Knowledge must still open for them:
  // it enforces its own access server-side (owner or team member reads,
  // canAdminister writes), and that rule is unchanged by moving the panel
  // here. Without this, the move would quietly revoke their read access.
  if (!project && tab !== "knowledge" && tab !== "ui-style" && tab !== "vista") {
    return <div className="mx-auto max-w-2xl px-6 py-6 text-sm text-destructive">Project not found.</div>;
  }

  const currentRepo = repos[0];
  // The General tab changes the project, so it is shown only to a viewer the
  // server lets edit it (TA-1). A workspace member reading a shared project
  // lands on Knowledge, which has its own read rule and read-only controls.
  const canEditProject = projectCaps(project).editProject;
  const view =
    tab === "general" && !canEditProject ? "knowledge" : tab === "vista" && !showVista && !vista.isLoading ? "knowledge" : tab;

  const tabBtn = (key: "general" | "knowledge" | "ui-style" | "vista"): React.CSSProperties => ({
    fontSize: 13,
    fontWeight: view === key ? 600 : 500,
    padding: "8px 2px",
    background: "none",
    border: "none",
    borderBottom: view === key ? "2px solid var(--c-blue)" : "2px solid transparent",
    color: view === key ? "var(--c-blue)" : "var(--c-ink-3)",
    cursor: "pointer",
  });

  return (
    <div className={`mx-auto px-6 py-6 ${view === "general" ? "max-w-2xl" : "max-w-3xl"}`}>
      <h1 className="text-lg font-semibold tracking-tight">Project settings</h1>
      {project && <p className="mt-1 text-xs text-muted-foreground">{project.name}</p>}

      <div className="mb-6 mt-4 flex gap-5 border-b" style={{ borderColor: "var(--c-border)" }}>
        {/* General is hidden when the project itself could not be read —
            offering the tab would only lead to "Project not found". */}
        {project && canEditProject && (
          <button style={tabBtn("general")} onClick={() => setTab("general")}>General</button>
        )}
        <button style={tabBtn("knowledge")} onClick={() => setTab("knowledge")}>Knowledge</button>
        <button style={tabBtn("ui-style")} onClick={() => setTab("ui-style")}>UI style</button>
        {showVista && (
          <button style={tabBtn("vista")} onClick={() => setTab("vista")}>VistA</button>
        )}
      </div>

      {view === "knowledge" ? (
        <KnowledgePanel projectId={projectId} welcome={welcome} />
      ) : view === "ui-style" ? (
        <UiStylePanel projectId={projectId} />
      ) : view === "vista" ? (
        <VistaSettingsPanel projectId={projectId} />
      ) : project && canEditProject ? (
      <>
      {/* General */}
      <section className="mb-8">
        <div className={groupLabel}>General</div>
        <div className="flex flex-col gap-4 rounded-md border bg-card p-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-foreground">Project name</label>
            <div className="flex items-center gap-2">
              <Input value={name} onChange={(e) => setName(e.target.value)} className="h-9" />
              <Button
                size="sm"
                className="h-9"
                onClick={saveName}
                disabled={savingName || !name.trim() || name.trim() === project.name}
              >
                {savingName ? "Saving…" : "Save"}
              </Button>
            </div>
          </div>
          <div className="flex gap-10">
            <div>
              <div className="mb-1.5 text-xs font-medium text-foreground">PLM provider</div>
              <span className="inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                {project.plmProvider === "jira" ? "Jira" : "Azure DevOps"}
              </span>
            </div>
            <div>
              <div className="mb-1.5 text-xs font-medium text-foreground">PLM project key</div>
              <span className="font-mono text-sm text-muted-foreground">{project.plmProjectKey ?? "—"}</span>
            </div>
          </div>
        </div>
      </section>

      {project.plmProvider === "jira" && <JiraCriteriaFieldSection project={project} onSaved={setProject} />}

      {/* Confidence gate */}
      <section className="mb-8">
        <div className={groupLabel}>Confidence gate</div>
        <div className="flex flex-col gap-3 rounded-md border bg-card p-4">
          <label className="block text-xs font-medium text-foreground">Confidence threshold</label>
          <div className="flex items-center gap-2">
            <Input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
              className="h-9 w-28"
            />
            <Button
              size="sm"
              className="h-9"
              onClick={saveThreshold}
              disabled={savingThreshold || threshold === project.confidenceThreshold}
            >
              {savingThreshold ? "Saving…" : "Save"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Before generating code, Kandryn scores its confidence in the change plan (0–1). Plans scoring
            below this value pause for your review instead of generating automatically. Set 0 to never pause,
            1 to always pause. Default 0.6 — an uncalibrated starting point.
          </p>
        </div>
      </section>

      <section className="mb-8">
        <div className={groupLabel}>Segregation of duties</div>
        <div className="flex flex-col gap-3 rounded-md border bg-card p-4">
          <label className="flex items-start gap-2.5" style={{ cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={project.requireSecondApprover}
              disabled={savingSoD}
              onChange={(e) => saveSoD(e.target.checked)}
              style={{ marginTop: 3 }}
            />
            <span>
              <span className="text-xs font-medium text-foreground">Require a second approver</span>
              <span className="block text-[11px] text-muted-foreground leading-relaxed">
                When a run's plan is paused for confidence review, the person who triggered the run cannot approve it —
                a different team admin must. Rejecting is always allowed. Default off.
              </span>
            </span>
          </label>
        </div>
      </section>

      <section className="mb-8">
        <div className={groupLabel}>Model pinning</div>
        <div className="flex flex-col gap-3 rounded-md border bg-card p-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-foreground">Raptia model</label>
            <Input
              value={claudePin}
              onChange={(e) => setClaudePin(e.target.value)}
              placeholder="Default"
              className="h-9 w-72"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-foreground">Fovea model</label>
            <Input
              value={openaiPin}
              onChange={(e) => setOpenaiPin(e.target.value)}
              placeholder="Default"
              className="h-9 w-72"
            />
          </div>
          <div>
            <Button
              size="sm"
              className="h-9"
              onClick={saveModels}
              disabled={savingModels || (claudePin === (project.pinnedClaudeModel ?? "") && openaiPin === (project.pinnedOpenaiModel ?? ""))}
            >
              {savingModels ? "Saving…" : "Save"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Pin generation to a specific model version per provider, for reproducibility and governance. Leave
            a field blank to use the current default. The exact model that generated each change is recorded on
            the run's explanation report.
          </p>
        </div>
      </section>

      <section className="mb-8">
        <div className={groupLabel}>Governance</div>
        <div className="flex flex-col gap-3 rounded-md border bg-card p-4">
          <p className="text-xs text-muted-foreground leading-relaxed">
            A read-only summary of this project's human-in-the-loop and safety controls — the confidence gate,
            scheduled-run pausing, the security scan gate, and the coherence gate — compiled from current settings.
            Shareable with a security team as a single governance-policy view.
          </p>
          <Link href={`/p/${projectId}/governance`} className="text-xs font-medium text-primary hover:underline">
            View governance policy →
          </Link>
        </div>
      </section>

      {/* Repository */}
      <section className="mb-8">
        <div className={groupLabel}>Repository</div>
        <div className="flex flex-col gap-4 rounded-md border bg-card p-4">
          <div>
            <div className="mb-1.5 text-xs font-medium text-foreground">Connected repository</div>
            <span className="font-mono text-sm text-muted-foreground">
              {currentRepo ? currentRepo.name : "None connected"}
            </span>
          </div>
          <Link
            href={`/p/${projectId}/repositories`}
            className="text-xs font-medium text-primary hover:underline w-fit"
          >
            {currentRepo ? "Manage repository →" : "Connect a repository →"}
          </Link>
        </div>
      </section>

      {/* Personal project: move it into the workspace (TA-8) */}
      {(() => {
        const offer = moveOffer(project, team, isAdmin);
        if (offer.kind === "none") return null;
        return (
          <section className="mb-8" data-testid="move-to-workspace">
            <div className={groupLabel}>Workspace</div>
            <div className="flex flex-col gap-3 rounded-md border bg-card p-4">
              <div className="text-sm">
                <span className="font-medium">{PERSONAL_LABEL} project.</span>{" "}
                <span className="text-muted-foreground">
                  Only you can open it, and its runs use your own connections.
                </span>
              </div>
              {offer.kind === "no_workspace" && (
                <div className="text-sm text-muted-foreground">Join or create a workspace to share this project.</div>
              )}
              {offer.kind === "not_admin" && (
                <div className="text-sm text-muted-foreground">
                  Only an admin of {offer.workspace} can move a project into it.
                </div>
              )}
              {offer.kind === "offer" && (
                <>
                  <div className="text-sm text-muted-foreground">
                    Move it into {offer.workspace} and every member can open it. From then on it follows the
                    workspace&apos;s rules and its runs use the workspace&apos;s connections, never yours. The
                    workspace must already have agent model keys, the tracker this project uses and access to its
                    repository.
                  </div>
                  {moveError && (
                    <div className="text-sm" style={{ color: "var(--c-amber)" }} role="alert">
                      {moveError.line}
                      {moveError.missing.length > 0 && (
                        <ul className="mt-1 list-disc pl-5">
                          {moveError.missing.map((m) => (
                            <li key={m}>{m}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                  <div>
                    <Button size="sm" className="h-9" disabled={moving} onClick={() => void doMove(offer.teamId)}>
                      {moving ? "Moving…" : `Move into ${offer.workspace}`}
                    </Button>
                  </div>
                </>
              )}
            </div>
          </section>
        );
      })()}

      {/* Danger zone */}
      <section>
        <div className="mb-3 text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--accent-amber)" }}>
          Danger zone
        </div>
        <div
          className="flex items-center justify-between gap-4 rounded-md border p-4"
          style={{ borderColor: "color-mix(in srgb, var(--accent-amber) 30%, transparent)" }}
        >
          <div className="text-sm text-muted-foreground">
            Delete this project from Kandryn. Audit records and override decisions are kept, and nothing in your
            repository or tracker is changed.
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-9 shrink-0"
            style={{ borderColor: "color-mix(in srgb, var(--accent-amber) 40%, transparent)" }}
            onClick={() => setConfirmDelete(true)}
          >
            Delete project
          </Button>
        </div>
        <Dialog open={confirmDelete} onOpenChange={(open) => (open ? setConfirmDelete(true) : closeDelete())}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete {project?.name}?</DialogTitle>
              <DialogDescription>This cannot be undone.</DialogDescription>
            </DialogHeader>
            <div className="space-y-3 text-sm">
              <div>
                <div className="mb-1 font-medium">Removed from Kandryn</div>
                <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                  {DELETE_REMOVES.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
              <div>
                <div className="mb-1 font-medium">Kept</div>
                <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                  {DELETE_KEEPS.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
              <p className="text-muted-foreground">{DELETE_IN_FLIGHT_NOTE}</p>
              <label className="block">
                <span className="mb-1 block font-medium">Type the project's name to confirm</span>
                <Input
                  value={typedName}
                  onChange={(e) => setTypedName(e.target.value)}
                  placeholder={project?.name}
                  autoComplete="off"
                  disabled={deleting}
                  aria-label="Project name"
                />
              </label>
              {deleteError && (
                <div
                  role="alert"
                  className="rounded-md border px-3 py-2"
                  style={{
                    borderColor: "color-mix(in srgb, var(--accent-amber) 40%, transparent)",
                    background: "var(--c-amber-bg)",
                  }}
                >
                  {deleteError}
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={closeDelete} disabled={deleting}>
                Cancel
              </Button>
              <Button onClick={doDelete} disabled={deleting || !project || !deleteNameMatches(typedName, project.name)}>
                {deleting ? "Deleting…" : "Delete project"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </section>
      </>
      ) : null}
    </div>
  );
}
