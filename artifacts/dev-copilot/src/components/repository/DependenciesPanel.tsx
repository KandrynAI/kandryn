import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Package, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { ApiError, fetchDependencyFindings, requestDependencyRead, type DependencyMatchState } from "@/services/api";
import {
  AMBER,
  MUTED,
  STATE_HINT,
  STATE_LABEL,
  STATE_WORDS,
  directLabel,
  filterFindings,
  fixedLabel,
  formatDay,
  isSettling,
  lifecycleColor,
  lifecycleLine,
  likelihoodLabel,
  nothingFoundLine,
  notCheckedLine,
  olderResultsLine,
  panelState,
  partialLine,
  refreshedLine,
  safeAdvisoryLink,
  severityLabel,
  staleLine,
  stateColor,
  topLine,
  type FindingFilter,
} from "@/lib/dependencyView";

const selectStyle: React.CSSProperties = {
  fontSize: "var(--fs-sm)",
  padding: "5px 8px",
  borderRadius: 4,
  border: "1px solid var(--c-border)",
  background: "transparent",
  color: "var(--c-ink)",
};

/**
 * The repository's Dependencies section (SD-1c): what its packages are, and
 * which of them the local vulnerability data names. Nothing here gates or
 * blocks anything. Advisory text is the data's, untrusted, and is drawn as
 * plain text; links are built by the server from the advisory id. All
 * wording and state logic is in lib/dependencyView.ts.
 */
export function DependenciesPanel({ repoId }: { repoId: number }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [filter, setFilter] = useState<FindingFilter>({ state: "all", ecosystem: "all" });

  const { data, isLoading, error } = useQuery({
    queryKey: ["repo", repoId, "dependencies", "findings"],
    queryFn: () => fetchDependencyFindings(repoId),
    refetchInterval: (q) => (isSettling(q.state.data) ? 30_000 : false),
  });

  const rows = useMemo(() => (data ? filterFindings(data.findings, filter) : []), [data, filter]);

  const readAgain = async () => {
    setAsking(true);
    try {
      await requestDependencyRead(repoId);
      toast({ title: "Read requested", description: "The dependency files are read again in the background, usually within a few minutes." });
      qc.invalidateQueries({ queryKey: ["repo", repoId, "dependencies"] });
    } catch (err) {
      toast({
        title: "Could not ask for a new read",
        description: err instanceof ApiError ? err.message : "Try again.",
        variant: "destructive",
      });
    } finally {
      setAsking(false);
    }
  };

  const state = data ? panelState(data) : null;
  const inv = data?.inventory;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="flex items-center gap-2 text-base">
          <Package className="h-4 w-4" />
          Dependencies
        </CardTitle>
        {data?.canReadAgain && state !== "reading" && state !== "not_applicable" && (
          <Button variant="outline" size="sm" onClick={readAgain} disabled={asking || inv?.requested}>
            {inv?.requested ? "Read requested" : inv?.status === "none" ? "Read dependencies" : "Read again"}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground leading-relaxed">
          The packages this repository declares, compared with Kandryn&apos;s local copy of public vulnerability data.
          Nothing is blocked and nothing is sent anywhere.
        </p>

        {isLoading ? (
          <div className="text-muted-foreground">Loading…</div>
        ) : error || !data || !state ? (
          <div style={{ color: AMBER }}>
            {error instanceof ApiError ? error.message : "The dependencies could not be loaded."}
          </div>
        ) : (
          <>
            {state !== "matched" && (
              <div className="flex items-start gap-2" style={{ color: state === "read_failed" || state === "match_failed" ? AMBER : undefined }}>
                {(state === "reading" || state === "matching") && <Loader2 className="h-4 w-4 animate-spin mt-0.5" />}
                <span>{state === "not_applicable" ? inv?.notApplicable?.sentence ?? STATE_WORDS[state] : STATE_WORDS[state]}</span>
              </div>
            )}

            {state === "read_failed" && inv?.failure && (
              <div style={{ color: AMBER }}>
                {inv.failure.sentence} {inv.failure.action}
                {inv.snapshotId != null && <span className="text-muted-foreground"> Reference dep-{inv.snapshotId}.</span>}
              </div>
            )}
            {state === "match_failed" && data.matched?.failure && (
              <div style={{ color: AMBER }}>
                {data.matched.failure.sentence} {data.matched.failure.action}
                <span className="text-muted-foreground"> Reference {data.matched.failure.reference}.</span>
              </div>
            )}

            {olderResultsLine(data) && <div style={{ color: AMBER }}>{olderResultsLine(data)}</div>}

            {state === "matched" && (
              <>
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  {topLine(data.totals).map((p) => (
                    <span key={p}>{p}</span>
                  ))}
                </div>
                <div className="text-muted-foreground">
                  {refreshedLine(data.data)}
                  {data.matched && <> · packages read {formatDay(data.matched.readAt)}</>}
                </div>
              </>
            )}

            {data.matched && staleLine(data.data) && <div style={{ color: AMBER }}>{staleLine(data.data)}</div>}
            {data.matched && partialLine(data) && <div style={{ color: AMBER }}>{partialLine(data)}</div>}
            {data.matched && notCheckedLine(data) && (
              <div className="text-muted-foreground">
                {notCheckedLine(data)}
                {data.notCheckedFiles.length > 0 && (
                  <ul className="mt-1 font-mono text-xs">
                    {data.notCheckedFiles.slice(0, 10).map((f) => (
                      <li key={f.path}>Not checked: {f.path}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {state === "matched" && nothingFoundLine(data.totals) && <div>{nothingFoundLine(data.totals)}</div>}

            {state === "matched" && data.lifecycle.length > 0 && (
              <ul className="space-y-0.5">
                {data.lifecycle.map((l) => (
                  <li key={`${l.kind}:${l.name}:${l.version}:${l.source}`} style={{ color: lifecycleColor(l) }}>
                    {lifecycleLine(l)} <span className="text-muted-foreground font-mono text-xs">{l.source}</span>
                  </li>
                ))}
              </ul>
            )}

            {state === "matched" && data.findings.length > 0 && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="text-muted-foreground" htmlFor={`dep-state-${repoId}`}>State</label>
                  <select
                    id={`dep-state-${repoId}`}
                    style={selectStyle}
                    value={filter.state}
                    onChange={(e) => setFilter({ ...filter, state: e.target.value as FindingFilter["state"] })}
                  >
                    <option value="all">All</option>
                    {(Object.keys(STATE_LABEL) as DependencyMatchState[]).map((s) => (
                      <option key={s} value={s}>{STATE_LABEL[s]}</option>
                    ))}
                  </select>
                  <label className="text-muted-foreground" htmlFor={`dep-eco-${repoId}`}>Ecosystem</label>
                  <select
                    id={`dep-eco-${repoId}`}
                    style={selectStyle}
                    value={filter.ecosystem}
                    onChange={(e) => setFilter({ ...filter, ecosystem: e.target.value })}
                  >
                    <option value="all">All</option>
                    {data.ecosystems.filter((e) => e.checked).map((e) => (
                      <option key={e.ecosystem} value={e.ecosystem}>{e.label}</option>
                    ))}
                  </select>
                </div>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Package</TableHead>
                      <TableHead>Version in use</TableHead>
                      <TableHead>State</TableHead>
                      <TableHead>Advisory</TableHead>
                      <TableHead>Severity</TableHead>
                      <TableHead>Fix</TableHead>
                      <TableHead>Direct</TableHead>
                      <TableHead>File</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((f) => {
                      const link = safeAdvisoryLink(f.link);
                      return (
                        <TableRow key={`${f.ecosystem}:${f.package}:${f.version}:${f.file}:${f.advisoryId}`}>
                          <TableCell>
                            <div className="font-mono text-xs break-all">{f.package}</div>
                            <div className="flex flex-wrap gap-1 mt-0.5">
                              {f.malicious && <Badge variant="outline" style={{ color: AMBER, borderColor: AMBER }}>Malicious</Badge>}
                              {f.exploited && <Badge variant="outline" style={{ color: AMBER, borderColor: AMBER }}>Known exploited</Badge>}
                            </div>
                          </TableCell>
                          <TableCell className="font-mono text-xs break-all">{f.version}</TableCell>
                          <TableCell title={STATE_HINT[f.state]} style={{ color: stateColor(f.state) }}>{STATE_LABEL[f.state]}</TableCell>
                          <TableCell>
                            {link ? (
                              <a href={link} target="_blank" rel="noopener noreferrer nofollow" className="font-mono text-xs underline">
                                {f.advisoryId}
                              </a>
                            ) : (
                              <span className="font-mono text-xs">{f.advisoryId}</span>
                            )}
                            {f.summary && <div className="text-muted-foreground text-xs mt-0.5">{f.summary}</div>}
                            {likelihoodLabel(f.epss) && <div className="text-muted-foreground text-xs">{likelihoodLabel(f.epss)}</div>}
                          </TableCell>
                          <TableCell style={{ color: f.severity ? undefined : MUTED }}>{severityLabel(f.severity)}</TableCell>
                          <TableCell className="text-xs">{fixedLabel(f.fixedVersion) ?? <span className="text-muted-foreground">No fix listed</span>}</TableCell>
                          <TableCell className="text-xs">{directLabel(f.direct)}</TableCell>
                          <TableCell className="font-mono text-xs break-all">{f.file}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                {rows.length === 0 && <div className="text-muted-foreground">Nothing matches this filter.</div>}
                {data.findingsNotShown > 0 && (
                  <div className="text-muted-foreground">
                    {data.findingsNotShown.toLocaleString("en-US")} more rows are not shown.
                  </div>
                )}
              </>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
