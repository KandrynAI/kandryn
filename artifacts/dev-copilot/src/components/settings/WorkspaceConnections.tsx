import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  ApiError,
  fetchWorkspaceConnections,
  moveConnectionToWorkspace,
  type WorkspaceConnection,
} from "@/services/api";
import { failureOrMessage } from "@/lib/runFailures";
import { connectionView, missingCount, moveConfirmText } from "@/lib/workspaceConnections";

const TONE: Record<string, React.CSSProperties> = {
  ok: { color: "var(--c-green)", background: "var(--c-green-bg)", borderColor: "var(--c-green)" },
  missing: { color: "var(--c-amber)", background: "var(--c-amber-bg)", borderColor: "var(--c-amber)" },
  quiet: { color: "var(--c-ink-4)", background: "var(--c-surface)", borderColor: "var(--c-border)" },
};

/**
 * Which connections this workspace has and which it is missing (TA-3). For
 * admins only: the server refuses anyone else. A shared project uses these
 * and nothing else, so a missing one here is work that will be refused.
 *
 * "Move to workspace" copies the admin's own saved connection into the
 * workspace on the server. The value never comes to this page.
 */
export function WorkspaceConnections({ teamId, refreshKey }: { teamId: number; refreshKey: number }) {
  const { toast } = useToast();
  const [list, setList] = useState<WorkspaceConnection[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [confirming, setConfirming] = useState<WorkspaceConnection | null>(null);
  const [moving, setMoving] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setLoadError(false);
    fetchWorkspaceConnections(teamId)
      .then((r) => { if (live) setList(r.connections); })
      .catch(() => { if (live) setLoadError(true); });
    return () => { live = false; };
  }, [teamId, refreshKey]);

  const move = async (c: WorkspaceConnection) => {
    setMoving(c.connection);
    try {
      const r = await moveConnectionToWorkspace(teamId, c.connection);
      setList(r.connections);
      toast({ title: `${c.label} moved to the workspace` });
    } catch (err) {
      toast({
        title: "Could not move it",
        description: err instanceof ApiError ? failureOrMessage(err.body, err.message) : undefined,
        variant: "destructive",
      });
    } finally {
      setMoving(null);
    }
  };

  const missing = list ? missingCount(list) : 0;

  return (
    <div style={{ marginBottom: 24 }} data-testid="workspace-connections">
      <div
        style={{
          fontSize: "var(--fs-xs)",
          color: "var(--c-ink-4)",
          textTransform: "uppercase",
          letterSpacing: "0.08em",
          fontWeight: 600,
          marginBottom: 10,
        }}
      >
        Connections{" "}
        <span style={{ textTransform: "none", letterSpacing: 0, fontWeight: 400 }}>
          · Every project shared with this workspace uses these, and nothing else
        </span>
      </div>
      <div className="rounded-md border bg-card p-4">
        {loadError ? (
          <div className="rounded-md border px-3.5 py-2.5 text-[13px]" style={TONE.missing}>
            Could not load the workspace connections. Try reloading the page.
          </div>
        ) : !list ? (
          <div className="h-24 rounded-md" style={{ background: "var(--c-raised)", animation: "dc-pulse 1.5s ease-in-out infinite" }} aria-busy="true" aria-label="Loading" />
        ) : (
          <>
            <p className="mb-3 text-[13px]" style={{ color: missing > 0 ? "var(--c-amber)" : "var(--c-ink-3)" }}>
              {missing === 0
                ? "Nothing a project needs is missing."
                : missing === 1
                  ? "1 connection a project needs is missing."
                  : `${missing} connections a project needs are missing.`}
            </p>
            <ul className="flex flex-col">
              {list.map((c) => {
                const v = connectionView(c);
                return (
                  <li
                    key={c.connection}
                    className="flex items-start justify-between gap-3 py-2.5"
                    style={{ borderTop: "1px solid var(--c-border)" }}
                  >
                    <div>
                      <div className="text-[13px] font-medium text-foreground">{c.label}</div>
                      <div className="text-[12px] text-muted-foreground">{v.detail}</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {v.offerMove && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8"
                          disabled={moving !== null}
                          onClick={() => setConfirming(c)}
                        >
                          {moving === c.connection && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          Move to workspace
                        </Button>
                      )}
                      <span className="rounded-full border px-2 py-0.5 text-[11px] font-medium" style={TONE[v.tone]}>
                        {v.status}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>

      <AlertDialog open={confirming != null} onOpenChange={(open) => { if (!open) setConfirming(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Move to workspace</AlertDialogTitle>
            <AlertDialogDescription>{confirming ? moveConfirmText(confirming) : ""}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const c = confirming;
                setConfirming(null);
                if (c) void move(c);
              }}
            >
              Move to workspace
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
