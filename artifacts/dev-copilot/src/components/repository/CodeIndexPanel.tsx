import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ListTree, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { ApiError, fetchCodeIndex, requestCodeIndexRebuild } from "@/services/api";
import {
  AMBER,
  flagCounts,
  indexLine,
  isSettling,
  referenceLine,
  showsCodeIndex,
  showsRebuild,
  stateLine,
  stateTone,
} from "@/lib/codeIndexView";

/**
 * An M repository's routine index (M-2a): how many routines and packages it
 * holds, the commit it was read from, and the flag counts. Shown only where
 * the server says the repository has one; Rebuild only for an admin, and the
 * server refuses it for anyone else. All wording is in lib/codeIndexView.ts.
 */
export function CodeIndexPanel({ repoId }: { repoId: number }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const { data, isLoading, error } = useQuery({
    queryKey: ["repo", repoId, "code-index"],
    queryFn: () => fetchCodeIndex(repoId),
    refetchInterval: (q) => (isSettling(q.state.data) ? 15_000 : false),
  });

  if (!isLoading && !error && !showsCodeIndex(data)) return null;

  const rebuild = async () => {
    setAsking(true);
    try {
      await requestCodeIndexRebuild(repoId);
      toast({ title: "Rebuild requested", description: "The routine index is rebuilt in the background, usually within a few minutes." });
      qc.invalidateQueries({ queryKey: ["repo", repoId, "code-index"] });
    } catch (err) {
      toast({
        title: "Could not ask for a rebuild",
        description: err instanceof ApiError ? err.message : "Try again.",
        variant: "destructive",
      });
    } finally {
      setAsking(false);
    }
  };

  const line = data ? indexLine(data) : null;
  const state = data ? stateLine(data) : null;
  const reference = data ? referenceLine(data) : null;
  const flags = data ? flagCounts(data) : [];

  return (
    <Card data-testid="code-index-panel">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="flex items-center gap-2 text-base">
          <ListTree className="h-4 w-4" />
          Routine index
        </CardTitle>
        {data && showsRebuild(data) && (
          <Button variant="outline" size="sm" onClick={rebuild} disabled={asking}>
            Rebuild index
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {isLoading ? (
          <div className="text-muted-foreground">Loading…</div>
        ) : error || !data ? (
          <div style={{ color: AMBER }}>
            {error instanceof ApiError ? error.message : "The routine index could not be loaded."}
          </div>
        ) : (
          <>
            {state && (
              <div
                className={stateTone(data) === "muted" ? "flex items-start gap-2 text-muted-foreground" : "flex items-start gap-2"}
                style={stateTone(data) === "amber" ? { color: AMBER } : undefined}
              >
                {data.applicable && data.state === "building" && <Loader2 className="h-4 w-4 animate-spin mt-0.5" />}
                <span>
                  {state}
                  {reference && <span className="text-muted-foreground"> {reference}</span>}
                </span>
              </div>
            )}
            {line && <div data-testid="code-index-line">{line}</div>}
            {flags.length > 0 && (
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                {flags.map((f) => (
                  <span key={f.label}>
                    {f.label}: <span className="text-foreground">{f.count.toLocaleString("en-US")}</span>
                  </span>
                ))}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
