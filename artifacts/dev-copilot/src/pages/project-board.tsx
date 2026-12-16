import { useCallback, useEffect, useState } from "react";
import { useParams, Link, useSearch } from "wouter";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { RefreshCw, ExternalLink, Plus, Clock, GitFork, Loader2, Check, X, Files } from "lucide-react";
import { RunPanel } from "@/components/runs/RunPanel";
import { NewItemDialog } from "@/components/workitems/NewItemDialog";
import { BreakdownDialog } from "@/components/workitems/BreakdownDialog";
import { WorkItemPanel } from "@/components/board/WorkItemPanel";
import { RunOrderView } from "@/components/board/RunOrderView";
import { useTopBarActions } from "@/context/TopBarContext";
import { useRightPanel } from "@/context/RightPanelContext";
import { activeRunReason, emptyBoardMessage, projectCaps } from "@/lib/capabilities";
import { hasOverlaps, overlapTooltip } from "@/lib/runOverlap";
import {
  fetchProject,
  fetchProjectWorkItems,
  fetchRuns,
  fetchRepositories,
  syncProject,
  fetchRunOrder,
  ApiError,
  type RunOrderItem,
  type Project,
  type WorkItem,
  type Run,
} from "@/services/api";

/** The card run-state derived from a work item's latest run. */
type CardRunState = "running" | "completed" | "failed" | null;
function cardRunState(run: Run | undefined): CardRunState {
  if (!run) return null;
  if (run.status === "running" || run.status === "queued") return "running";
  if (run.status === "succeeded") return run.securityGate === "blocked" ? "failed" : "completed";
  if (run.status === "failed" || run.status === "canceled") return "failed";
  return null; // scheduled — handled by the separate scheduled badge
}

const COLUMNS: { key: string; label: string; statuses: string[] }[] = [
  { key: "open", label: "Open", statuses: ["open", "blocked"] },
  { key: "in-progress", label: "In progress", statuses: ["in-progress"] },
  { key: "review", label: "Review", statuses: ["review"] },
  { key: "done", label: "Done", statuses: ["done"] },
];

const COL_PARAM_TO_KEY: Record<string, string> = {
  open: "open",
  progress: "in-progress",
  review: "review",
  done: "done",
};

export default function ProjectBoard() {
  const params = useParams<{ projectId: string }>();
  const projectId = Number(params.projectId);
  const { toast } = useToast();
  const search = useSearch();
  // ContextPanel deep-links here with ?col=open|progress|review|done to
  // highlight a column.
  const highlightKey = COL_PARAM_TO_KEY[new URLSearchParams(search).get("col") ?? ""] ?? null;

  const [project, setProject] = useState<Project | null>(null);
  const [items, setItems] = useState<WorkItem[] | null>(null);
  // null = unknown/loading; false = project has no repository connected (0020).
  const [hasRepo, setHasRepo] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [epicFilter, setEpicFilter] = useState<number | null>(null);
  const [runPanelItem, setRunPanelItem] = useState<WorkItem | null>(null);
  const [runPanelSchedule, setRunPanelSchedule] = useState(false);
  const [selectedItem, setSelectedItem] = useState<WorkItem | null>(null);
  const [newItemOpen, setNewItemOpen] = useState(false);
  const [breakdownItem, setBreakdownItem] = useState<WorkItem | null>(null);
  // Work item ids that currently have a scheduled (not-yet-run) run.
  const [scheduledItems, setScheduledItems] = useState<Set<number>>(new Set());
  // Latest run per work item id — drives the per-card run progress state.
  const [runByWorkItem, setRunByWorkItem] = useState<Map<number, Run>>(new Map());
  // Unmet blockers per item, for the "Waits on" chip (0038). One call for the
  // whole board rather than a check per row.
  const [waitsOnByItem, setWaitsOnByItem] = useState<Map<number, string[]>>(new Map());
  const [runOrder, setRunOrder] = useState<{ items: RunOrderItem[]; cycleCount: number } | null>(null);
  const [showOrder, setShowOrder] = useState(false);
  const { open: openRightPanel } = useRightPanel();
  // What the server will accept from this viewer (TA-1). A workspace member
  // reads a shared board; only the creator syncs, adds or runs items today.
  const caps = projectCaps(project);

  const loadScheduled = useCallback(() => {
    if (!Number.isFinite(projectId)) return;
    fetchRuns({ projectId, status: "scheduled" })
      .then((rs) => setScheduledItems(new Set(rs.map((r) => r.workItemId))))
      .catch(() => {
        /* badge is best-effort */
      });
  }, [projectId]);

  const loadRunOrder = useCallback(() => {
    if (!Number.isFinite(projectId)) return;
    fetchRunOrder(projectId)
      .then((o) => {
        setRunOrder(o);
        setWaitsOnByItem(new Map(o.items.filter((i) => i.waitsOn.length > 0).map((i) => [i.itemId, i.waitsOn])));
      })
      .catch(() => {
        /* chips are best-effort; the gate is enforced server-side regardless */
      });
  }, [projectId]);

  const load = useCallback(() => {
    if (!Number.isFinite(projectId)) return;
    setLoading(true);
    setError(null);
    Promise.all([fetchProject(projectId), fetchProjectWorkItems(projectId)])
      .then(([p, it]) => {
        setProject(p);
        setItems(it);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load the project."))
      .finally(() => setLoading(false));
    fetchRepositories(projectId)
      .then((rs) => setHasRepo(rs.length > 0))
      .catch(() => setHasRepo(null));
  }, [projectId]);

  useEffect(() => {
    load();
    loadScheduled();
    loadRunOrder();
  }, [load, loadScheduled, loadRunOrder]);

  // Poll every 5s for the latest run per work item, so cards reflect run
  // progress (running / completed / failed) without a manual refresh.
  useEffect(() => {
    if (!Number.isFinite(projectId)) return;
    let cancelled = false;
    const loadRuns = () => {
      fetchRuns({ projectId })
        .then((runs) => {
          if (cancelled) return;
          // Runs come back newest-first; keep the first (latest) per work item.
          const map = new Map<number, Run>();
          for (const r of runs) if (!map.has(r.workItemId)) map.set(r.workItemId, r);
          setRunByWorkItem(map);
        })
        .catch(() => {});
      // The items too, quietly: each carries the run in flight on it and who
      // started it (TA-5), which is what holds Run for everyone else.
      fetchProjectWorkItems(projectId)
        .then((it) => {
          if (!cancelled) setItems(it);
        })
        .catch((err) => {
          // The viewer can no longer read this project (removed from the
          // workspace, or the project deleted): take the board off the screen
          // at once rather than keep showing it (TA-7).
          if (cancelled || !(err instanceof ApiError) || err.status !== 404) return;
          setProject(null);
          setItems(null);
          setRunByWorkItem(new Map());
          setError("Project not found.");
        });
    };
    loadRuns();
    const iv = setInterval(loadRuns, 5000);
    return () => {
      cancelled = true;
      clearInterval(iv);
    };
  }, [projectId]);

  const onSync = useCallback(async () => {
    setSyncing(true);
    try {
      const s = await syncProject(projectId);
      toast({
        title: "Sync complete",
        description: `${s.created} added, ${s.updated} updated, ${s.unchanged} unchanged${s.conflicts ? `, ${s.conflicts} run(s) canceled` : ""}${s.deferred ? `, ${s.deferred} kept as edited during the sync` : ""}.`,
      });
      const it = await fetchProjectWorkItems(projectId);
      setItems(it);
    } catch (err) {
      toast({
        title: "Sync failed",
        description: err instanceof ApiError ? err.message : "Could not sync from the PLM.",
        variant: "destructive",
      });
    } finally {
      setSyncing(false);
    }
  }, [projectId, toast]);

  const openRun = (item: WorkItem, schedule: boolean) => {
    // Prevent double-runs: ignore while a run is already in progress for this item.
    if (cardRunState(runByWorkItem.get(item.id)) === "running") return;
    // Never show the detail panel and the run panel at once.
    setSelectedItem(null);
    setRunPanelSchedule(schedule);
    setRunPanelItem(item);
  };

  // Board actions live in the TopBar (shell). Registered here so their
  // handlers stay wired to this page's state.
  useTopBarActions(
    <>
      <Link href={`/p/${projectId}/runs`} className="bm-ghost">Runs</Link>
      <Link href={`/p/${projectId}/settings?tab=knowledge`} className="bm-ghost">Knowledge</Link>
      {caps.sync && (
        <button className="bm-ghost" onClick={onSync} disabled={syncing}>
          <RefreshCw size={12} className={syncing ? "animate-spin" : ""} />
          {syncing ? "Syncing…" : "Sync"}
        </button>
      )}
      <button className="bm-ghost" onClick={() => setShowOrder((v) => !v)}>
        <GitFork size={12} />{showOrder ? "Board" : "Run order"}
      </button>
      {caps.createWorkItem && (
        <button className="bm-ghost" onClick={() => setNewItemOpen(true)}>
          <Plus size={12} />New item
        </button>
      )}
    </>,
    [projectId, syncing, showOrder, caps.sync, caps.createWorkItem],
  );

  if (loading) {
    return (
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", height: "100%", borderTop: "1px solid var(--c-border)" }}>
        {COLUMNS.map((c) => (
          <div key={c.key} style={{ borderRight: "1px solid var(--c-border)", padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton" style={{ height: 68, border: "1px solid var(--c-border)" }} />
            ))}
          </div>
        ))}
      </div>
    );
  }

  if (error || !project) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
        <p style={{ fontSize: "var(--fs-lg)", color: "var(--c-ink-3)" }}>{error ?? "Project not found."}</p>
        <Link href="/dashboard">
          <Button variant="outline" size="sm">Back to dashboard</Button>
        </Link>
      </div>
    );
  }

  // Bugs live in the BUGS section of the left panel, not the board columns.
  // Test cases are not backlog work either: they are generated against a
  // committed run and read on the work item that owns them, so pushing a suite
  // to the PLM should not bury the board under a hundred new cards.
  const all = (items ?? []).filter((it) => it.itemType !== "bug" && it.itemType !== "test_case");
  const epics = all.filter((it) => it.itemType === "epic");
  const parentOf = new Map(all.map((it) => [it.id, it.parentId]));
  const inEpic = (it: WorkItem, epicId: number): boolean => {
    let cur: number | null | undefined = it.id;
    const seen = new Set<number>();
    while (cur != null && !seen.has(cur)) {
      if (cur === epicId) return true;
      seen.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
    return false;
  };
  const visible = epicFilter == null ? all : all.filter((it) => inEpic(it, epicFilter));

  return (
    <div style={{ display: "flex", height: "100%", flexDirection: "column" }}>
      {/* Connect-repository prompt when the project has no repo bound (0020). */}
      {hasRepo === false && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            padding: "10px 20px",
            borderBottom: "1px solid var(--c-border)",
            background: "var(--c-surface)",
          }}
        >
          <span style={{ fontSize: 13, color: "var(--c-ink-2)" }}>
            No repository is connected to this project yet. Runs need a repository.
          </span>
          <Link href={`/p/${projectId}/repositories`} className="bm-primary" style={{ whiteSpace: "nowrap" }}>
            Connect repository
          </Link>
        </div>
      )}

      {/* Epic filter */}
      {epics.length > 0 && (
        <div style={{ display: "flex", gap: 6, padding: "8px 20px", borderBottom: "1px solid var(--c-border)", overflowX: "auto" }}>
          <FilterPill active={epicFilter == null} onClick={() => setEpicFilter(null)}>All</FilterPill>
          {epics.map((e) => (
            <FilterPill key={e.id} active={epicFilter === e.id} onClick={() => setEpicFilter(e.id)} title={e.title}>
              {e.title.length > 28 ? `${e.title.slice(0, 28)}…` : e.title}
            </FilterPill>
          ))}
        </div>
      )}

      {/* Suggested order, in place of the status board (0038). */}
      {showOrder && runOrder ? (
        <RunOrderView
          items={runOrder.items}
          cycleCount={runOrder.cycleCount}
          onOpen={(itemId) => {
            const found = items?.find((i) => i.id === itemId);
            if (found) setSelectedItem(found);
          }}
        />
      ) : (
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", flex: 1, overflow: "hidden", borderTop: "1px solid var(--c-border)" }}>
        {COLUMNS.map((col, colIdx) => {
          const colItems = visible.filter((it) => col.statuses.includes(it.status));
          const highlighted = col.key === highlightKey;
          return (
            <div key={col.key} style={{ borderRight: "1px solid var(--c-border)", display: "flex", flexDirection: "column", overflow: "hidden", background: highlighted ? "var(--c-blue-bg)" : undefined }}>
              <div style={{ padding: "8px 12px", borderBottom: highlighted ? "1px solid var(--c-blue)" : "1px solid var(--c-border)", display: "flex", alignItems: "center", justifyContent: "space-between", background: highlighted ? "var(--c-blue-bg)" : "var(--c-surface)", flexShrink: 0 }}>
                <span style={{ fontSize: "var(--fs-xs)", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.08em", color: highlighted ? "var(--c-blue)" : "var(--c-ink-4)" }}>{col.label}</span>
                <span style={{ fontSize: "var(--fs-xs)", color: highlighted ? "var(--c-blue)" : "var(--c-ink-4)", fontFamily: "var(--mono)" }}>{colItems.length}</span>
              </div>
              <div style={{ padding: 8, overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
                {colIdx === 0 && all.length === 0 && (
                  <>
                    <p style={{ fontSize: "var(--fs-base)", color: "var(--c-ink-4)", padding: "8px 2px" }}>
                      {emptyBoardMessage(caps)}
                    </p>
                    {/* The one place a first-run reader is offered the guide. Quiet,
                        inline, and only on an empty board: never a modal or a nag. */}
                    <p style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-4)", padding: "0 2px" }}>
                      New to Kandryn?{" "}
                      <Link href="/help" style={{ color: "var(--c-blue)" }}>Read the guide</Link>.
                    </p>
                  </>
                )}
                {colItems.map((it) => (
                  <WorkItemCard
                    key={it.id}
                    item={it}
                    scheduled={scheduledItems.has(it.id)}
                    waitsOn={waitsOnByItem.get(it.id) ?? []}
                    activeRun={runByWorkItem.get(it.id)}
                    canAct={caps.actOnWorkItems}
                    heldReason={activeRunReason(it.activeRun)}
                    canEdit={caps.editWorkItems}
                    onOpen={() => setSelectedItem(it)}
                    onRun={() => openRun(it, false)}
                    onSchedule={() => openRun(it, true)}
                    onBreakdown={() => setBreakdownItem(it)}
                    onViewRun={(runId) => openRightPanel({ type: "run-detail", runId })}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
      )}

      <WorkItemPanel
        item={selectedItem ? (items?.find((i) => i.id === selectedItem.id) ?? selectedItem) : null}
        projectId={projectId}
        onClose={() => setSelectedItem(null)}
        canAct={caps.actOnWorkItems}
        onRun={(it) => openRun(it, false)}
        onSchedule={(it) => openRun(it, true)}
      />

      <RunPanel
        item={runPanelItem}
        open={runPanelItem !== null}
        scheduleDefault={runPanelSchedule}
        onOpenChange={(o) => {
          if (!o) setRunPanelItem(null);
        }}
        onScheduled={loadScheduled}
      />

      <NewItemDialog
        project={project}
        parents={all}
        open={newItemOpen}
        onOpenChange={setNewItemOpen}
        onCreated={load}
      />

      <BreakdownDialog
        project={project}
        parent={breakdownItem}
        open={breakdownItem !== null}
        onOpenChange={(o) => {
          if (!o) setBreakdownItem(null);
        }}
        onCreated={load}
      />
    </div>
  );
}

function FilterPill({
  active,
  onClick,
  title,
  children,
}: {
  active: boolean;
  onClick: () => void;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      style={{
        fontSize: "var(--fs-sm)",
        fontWeight: 500,
        padding: "3px 10px",
        border: `1px solid ${active ? "var(--c-blue)" : "var(--c-border)"}`,
        borderRadius: 3,
        background: active ? "var(--c-blue)" : "transparent",
        color: active ? "#fff" : "var(--c-ink-3)",
        cursor: "pointer",
        whiteSpace: "nowrap",
        flexShrink: 0,
      }}
    >
      {children}
    </button>
  );
}

const linkBtn: React.CSSProperties = {
  fontSize: 11,
  color: "var(--c-blue)",
  background: "none",
  border: "none",
  cursor: "pointer",
  padding: 0,
  flexShrink: 0,
};

function WorkItemCard({
  item,
  scheduled,
  waitsOn,
  activeRun,
  canAct,
  heldReason,
  canEdit,
  onOpen,
  onRun,
  onSchedule,
  onBreakdown,
  onViewRun,
}: {
  item: WorkItem;
  scheduled: boolean;
  /** Keys of unmet blockers; empty when this item is clear to run. */
  waitsOn: string[];
  activeRun: Run | undefined;
  /** Run, schedule and retry: every member of a shared project's workspace (TA-5). */
  canAct: boolean;
  /** "Running now, started by <name>." while a run is in flight on the item (TA-5). */
  heldReason: string | null;
  /** Break down is project work, open to every member (TA-4). */
  canEdit: boolean;
  onOpen: () => void;
  onRun: () => void;
  onSchedule: () => void;
  onBreakdown: () => void;
  onViewRun: (runId: number) => void;
}) {
  // Epics group their children — they aren't run directly, but can be broken down.
  const runnable = item.itemType !== "epic" && canAct;
  const breakable = (item.itemType === "epic" || item.itemType === "story") && canEdit;
  const typeClass = `bm-type bm-type-${item.itemType}`;
  // Buttons stop propagation so they don't also open the detail panel.
  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn();
  };

  const runState = cardRunState(activeRun);
  const securityBlocked = activeRun?.securityGate === "blocked";
  const borderColor =
    runState === "running" ? "#1a56db" : runState === "completed" ? "#1a7f4b" : runState === "failed" ? "var(--c-amber)" : "transparent";

  return (
    <div
      className="bm-board-card"
      onClick={onOpen}
      role="button"
      style={{ borderLeft: `3px solid ${borderColor}`, transition: "border-color 300ms ease" }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 5, marginBottom: 5 }}>
        {item.title?.startsWith("[SECURITY]") && (
          <span title="Aegis security finding" style={{ width: 6, height: 6, borderRadius: 1, background: "var(--c-amber)", flexShrink: 0 }} />
        )}
        <span className={typeClass}>{item.itemType.replace("_", " ")}</span>
        {item.externalId && (
          <span style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-sm)", color: "var(--c-ink-4)" }}>{item.externalId}</span>
        )}
        {/* Only rows with an unmet blocker get a chip; a clear row stays quiet
            (0038). Neutral, not amber — this is information, not a warning. */}
        {waitsOn.length > 0 && (
          <span
            title={`Waits on ${waitsOn.join(", ")}`}
            style={{
              marginLeft: "auto",
              fontSize: "var(--fs-xs)",
              color: "var(--c-ink-4)",
              border: "1px solid var(--c-hairline)",
              borderRadius: 3,
              padding: "0 4px",
              flexShrink: 0,
              whiteSpace: "nowrap",
            }}
          >
            Waits on {waitsOn[0]}
            {waitsOn.length > 1 ? ` +${waitsOn.length - 1}` : ""}
          </span>
        )}
        {/* This item's runs change files another run on the repository also
            changes. Amber, information only; the detail is in the panel. */}
        {hasOverlaps(item.overlaps) && (
          <span
            title={overlapTooltip(item.overlaps, item.moreOverlaps)}
            aria-label={overlapTooltip(item.overlaps, item.moreOverlaps)}
            style={{
              marginLeft: waitsOn.length > 0 ? 0 : "auto",
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              fontSize: "var(--fs-xs)",
              color: "var(--c-amber)",
              border: "1px solid var(--c-amber)",
              background: "var(--c-amber-bg)",
              borderRadius: 3,
              padding: "0 4px",
              flexShrink: 0,
              whiteSpace: "nowrap",
            }}
          >
            <Files size={10} aria-hidden />Shares files
          </span>
        )}
      </div>

      <p style={{ fontSize: "var(--fs-base)", color: "var(--c-ink)", lineHeight: 1.35, textWrap: "pretty", marginBottom: 6 }}>{item.title}</p>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          {item.plmUrl && (
            <a href={item.plmUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} style={{ color: "var(--c-ink-4)", display: "inline-flex" }} title="Open in PLM">
              <ExternalLink size={12} />
            </a>
          )}
          <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-4)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {item.plmStatus ?? item.status}
          </span>
        </div>

        {scheduled ? (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: "var(--fs-xs)", fontWeight: 600, color: "var(--c-amber)", flexShrink: 0 }}>
            <Clock size={10} />Scheduled
          </span>
        ) : runState === "running" ? (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11, color: "#1a56db", flexShrink: 0 }}>
            <Loader2 className="animate-spin" size={10} />Running…
          </span>
        ) : runState === "completed" ? (
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 11, fontWeight: 500, color: "#1a7f4b" }}>
              <Check size={10} strokeWidth={3} />Complete
            </span>
            <button onClick={stop(() => activeRun && onViewRun(activeRun.id))} style={linkBtn}>View →</button>
          </div>
        ) : runState === "failed" ? (
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 11, fontWeight: 500, color: "var(--c-amber)" }}>
              <X size={10} strokeWidth={3} />{securityBlocked ? "Security blocked" : "Failed"}
            </span>
            <button onClick={stop(() => activeRun && onViewRun(activeRun.id))} style={{ ...linkBtn, color: "var(--c-ink-4)" }}>View →</button>
            {runnable && <button onClick={stop(onRun)} style={linkBtn} disabled={heldReason != null} title={heldReason ?? undefined}>Retry</button>}
          </div>
        ) : (
          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
            {breakable && (
              <button className="bm-icon-btn" onClick={stop(onBreakdown)} title="Break down">
                <GitFork size={12} />
              </button>
            )}
            {runnable && (
              <>
                <button className="bm-icon-btn" onClick={stop(onSchedule)} title={heldReason ?? "Schedule run"} disabled={heldReason != null}>
                  <Clock size={12} />
                </button>
                <button className="bm-run" onClick={stop(onRun)} title={heldReason ?? "Run agents"} disabled={heldReason != null}>Run</button>
              </>
            )}
            {item.itemType === "epic" && canAct && (
              <span style={{ fontSize: 11, color: "var(--c-ink-4)", padding: "2px 8px", background: "var(--c-surface)", borderRadius: 4, whiteSpace: "nowrap" }}>
                Break into stories to run
              </span>
            )}
          </div>
        )}
      </div>

      {heldReason && (
        <p role="status" style={{ margin: "6px 0 0", fontSize: "var(--fs-xs)", color: "var(--c-ink-3)" }}>{heldReason}</p>
      )}

      {/* Indeterminate progress bar while a run is in flight. */}
      {runState === "running" && (
        <div style={{ height: 3, background: "#e2e5e9", borderRadius: 2, overflow: "hidden", marginTop: 8 }}>
          <div style={{ height: "100%", width: "40%", background: "#1a56db", borderRadius: 2, animation: "indeterminate 1.5s ease-in-out infinite" }} />
        </div>
      )}
    </div>
  );
}
