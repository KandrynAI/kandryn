import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Plus,
  Pencil,
  Minus,
  Copy,
  Check,
  GitCommit,
  Loader2,
  ExternalLink,
  ShieldCheck,
  AlertTriangle,
  WrapText,
  RotateCcw,
} from "lucide-react";
import { agentDisplay } from "@/lib/agents";
import { NO_CHANGE_HEADING, candidateTabWords, mCommitRefusal } from "@/lib/mRunView";
import { langForPath, tokenizeLines, type ThemedToken } from "@/lib/shiki";
import type { AgentFailureView, FailureCopy, RunSuggestion, SuggestionFile, DiffHunk, DiffLine } from "@/services/api";
import {
  FAILED_TAB_WORD,
  NOT_APPLIED_TAB_WORD,
  ONLY_CANDIDATE_LABEL,
  ONLY_CANDIDATE_NOTE,
  NOT_SCORED_NOTE,
  candidateBadge,
  changeSummary,
  isUnscored,
  notAppliedView,
  pathMovedNote,
  scoreLabel,
  SHOW_ATTEMPTED_EDIT,
} from "@/lib/runFailures";

/* ------------------------------------------------------------------ helpers */

/** A suggestion is committable only when every file applied cleanly. */
function isValid(s: RunSuggestion): boolean {
  return s.files.length > 0 && s.files.every((f) => f.applyStatus === "applied");
}

const OP_ICON = { create: Plus, edit: Pencil, delete: Minus } as const;

function baseName(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

/** Small coherence status pill on an agent tab (Phase 3). Null when passed/absent. */
function coherenceTabBadge(s: RunSuggestion): ReactNode {
  const status = s.coherenceStatus;
  if (!status || status === "passed") return null;
  const failed = status === "failed";
  const n = s.coherenceFindings?.length ?? 0;
  return (
    <span
      title={failed ? "Failed the cross-file coherence check" : "Cross-file coherence warnings"}
      style={{
        fontSize: 10,
        fontWeight: 700,
        letterSpacing: "0.04em",
        padding: "1px 5px",
        borderRadius: 2,
        background: "var(--c-amber-bg)",
        color: "var(--c-amber)",
      }}
    >
      COHERENCE{n ? ` ${n}` : ""}
    </span>
  );
}

/** Inline list of a suggestion's coherence findings (Phase 3), shown for failed/warnings. */
function CoherenceFindings({ s }: { s: RunSuggestion }): ReactNode {
  const findings = s.coherenceFindings ?? [];
  if (findings.length === 0 || s.coherenceStatus === "passed" || !s.coherenceStatus) return null;
  const failed = s.coherenceStatus === "failed";
  const accent = "var(--c-amber)";
  const bg = "var(--c-amber-bg)";
  return (
    <div style={{ marginTop: 10, border: `1px solid ${accent}`, background: bg, borderRadius: 6, padding: "10px 14px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <AlertTriangle size={14} style={{ color: accent }} />
        <span style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: accent }}>
          {failed ? "Coherence check failed — review before committing" : "Coherence warnings"}
        </span>
      </div>
      <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 6 }}>
        {findings.map((f, i) => (
          <li key={i} style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-2)", lineHeight: 1.5 }}>
            <span style={{ fontFamily: "var(--mono)", fontWeight: 700, color: "var(--c-amber)", marginRight: 6 }}>
              {f.severity}
            </span>
            {f.message}
            <span style={{ color: "var(--c-ink-4)", marginLeft: 6, fontFamily: "var(--mono)" }}>
              {baseName(f.filePath)}
              {f.line ? `:${f.line}` : ""}
              {f.relatedFilePath ? ` ↔ ${baseName(f.relatedFilePath)}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Reconstruct one side of the file from the full-context diff (line N ⇒ index N-1). */
function reconstruct(hunks: DiffHunk[], side: "old" | "new"): string {
  const arr: string[] = [];
  for (const h of hunks) {
    for (const l of h.lines) {
      const n = side === "old" ? l.oldNumber : l.newNumber;
      if (n != null) arr[n - 1] = l.content;
    }
  }
  for (let i = 0; i < arr.length; i++) if (arr[i] == null) arr[i] = "";
  return arr.join("\n");
}

type Seg = { text: string; color?: string; hl: boolean };

/**
 * Split a line into render segments carrying both a syntax colour (from Shiki
 * tokens) and an intraline-changed flag. Boundaries are the union of token ends
 * and intraline range edges, so the two overlays compose without conflict.
 */
function buildSegments(text: string, tokens: ThemedToken[] | null, intraline?: Array<[number, number]>): Seg[] {
  if (!text) return [{ text: "", hl: false }];

  // Colour spans, expressed as cumulative end offsets.
  const spans: Array<{ end: number; color?: string }> = [];
  if (tokens && tokens.length) {
    let pos = 0;
    for (const t of tokens) {
      pos += t.content.length;
      spans.push({ end: pos, color: t.color });
    }
    if (spans[spans.length - 1].end < text.length) spans.push({ end: text.length });
  } else {
    spans.push({ end: text.length });
  }

  const bounds = new Set<number>([0, text.length]);
  for (const s of spans) if (s.end <= text.length) bounds.add(s.end);
  if (intraline) for (const [a, b] of intraline) { bounds.add(Math.min(a, text.length)); bounds.add(Math.min(b, text.length)); }
  const cuts = [...bounds].sort((x, y) => x - y);

  const colorAt = (a: number) => {
    for (const s of spans) if (a < s.end) return s.color;
    return undefined;
  };
  const hlAt = (a: number, b: number) => intraline?.some(([s, e]) => a >= s && b <= e) ?? false;

  const segs: Seg[] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const a = cuts[i];
    const b = cuts[i + 1];
    if (a >= b) continue;
    segs.push({ text: text.slice(a, b), color: colorAt(a), hl: hlAt(a, b) });
  }
  return segs.length ? segs : [{ text, hl: false }];
}

type Row =
  | { kind: "line"; line: DiffLine; idx: number }
  | { kind: "expand"; id: number; count: number };

const CONTEXT = 3;

/** Collapse runs of unchanged context (keeping CONTEXT lines around each change). */
function buildRows(lines: DiffLine[], expanded: Set<number>): Row[] {
  const keep = new Array(lines.length).fill(false);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].type === "context") continue;
    for (let j = Math.max(0, i - CONTEXT); j <= Math.min(lines.length - 1, i + CONTEXT); j++) keep[j] = true;
  }

  const rows: Row[] = [];
  let i = 0;
  while (i < lines.length) {
    if (keep[i]) {
      rows.push({ kind: "line", line: lines[i], idx: i });
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && !keep[j]) j++;
    if (expanded.has(i)) {
      for (let k = i; k < j; k++) rows.push({ kind: "line", line: lines[k], idx: k });
    } else {
      rows.push({ kind: "expand", id: i, count: j - i });
    }
    i = j;
  }
  return rows;
}

/* --------------------------------------------------------------- style block */

const DIFF_CSS = `
.bmd-pane { background: var(--c-diff-surface); color: var(--c-diff-fg); border: 1px solid var(--c-diff-border); border-radius: 6px; overflow: hidden; }
.bmd-scroll { overflow-x: auto; }
/* Thin, visible scrollbar on the file-tab strip so overflowing tabs (e.g. 7+
   files) are discoverable and reachable, not silently clipped. */
.bmd-tabs::-webkit-scrollbar { height: 6px; }
.bmd-tabs::-webkit-scrollbar-thumb { background: var(--c-border); border-radius: 3px; }
.bmd-tabs::-webkit-scrollbar-track { background: transparent; }
.bmd-lines { min-width: max-content; font-family: var(--mono); font-size: 12px; line-height: 20px; }
.bmd-lines.wrap { min-width: 0; }
.bmd-row { display: flex; align-items: flex-start; }
.bmd-row.add { background: var(--c-diff-add-bg); box-shadow: inset 2px 0 var(--c-diff-add-border); }
.bmd-row.del { background: var(--c-diff-del-bg); box-shadow: inset 2px 0 var(--c-diff-del-border); }
.bmd-gutter { flex: 0 0 auto; width: 42px; padding: 0 6px; text-align: right; color: var(--c-diff-gutter-fg); user-select: none; white-space: nowrap; }
.bmd-mark { flex: 0 0 auto; width: 16px; text-align: center; user-select: none; color: var(--c-diff-gutter-fg); }
.bmd-content { flex: 0 0 auto; white-space: pre; padding-right: 16px; }
.bmd-lines.wrap .bmd-content { flex: 1 1 auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.bmd-hl-add { background: var(--c-diff-add-bg-strong); border-radius: 2px; }
.bmd-hl-del { background: var(--c-diff-del-bg-strong); border-radius: 2px; }
.bmd-expand { display: flex; align-items: center; gap: 6px; padding: 2px 10px; background: var(--c-diff-expand-bg); color: var(--c-diff-expand-fg); cursor: pointer; user-select: none; font-family: var(--mono); font-size: 11px; border: none; width: 100%; text-align: left; }
.bmd-expand:hover { text-decoration: underline; }
.bmd-tab:focus-visible, .bmd-root:focus-visible { outline: 2px solid var(--c-blue); outline-offset: 1px; }
`;

/* -------------------------------------------------------------- diff surface */

function UnifiedDiff({
  file,
  suggestionKey,
  wrap,
  containerRef,
}: {
  file: SuggestionFile;
  suggestionKey: string;
  wrap: boolean;
  containerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const [tokens, setTokens] = useState<{ old: ThemedToken[][] | null; neu: ThemedToken[][] | null }>({ old: null, neu: null });
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  const hunks = file.diff ?? [];
  const lines = useMemo(() => hunks.flatMap((h) => h.lines), [hunks]);

  useEffect(() => {
    setExpanded(new Set());
  }, [suggestionKey, file.seq]);

  useEffect(() => {
    let cancelled = false;
    setTokens({ old: null, neu: null });
    const lang = langForPath(file.filePath);
    if (!lang || hunks.length === 0) return;
    const oldText = reconstruct(hunks, "old");
    const newText = reconstruct(hunks, "new");
    Promise.all([
      oldText ? tokenizeLines(oldText, lang) : Promise.resolve(null),
      newText ? tokenizeLines(newText, lang) : Promise.resolve(null),
    ]).then(([old, neu]) => {
      if (!cancelled) setTokens({ old, neu });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggestionKey, file.seq]);

  if (file.op === "delete") {
    return (
      <div className="bmd-pane" style={{ padding: "14px 16px", fontFamily: "var(--mono)", fontSize: 12, color: "var(--c-diff-fg)" }}>
        This file is deleted.
      </div>
    );
  }
  if (hunks.length === 0) {
    return (
      <div className="bmd-pane" style={{ padding: "14px 16px", fontFamily: "var(--mono)", fontSize: 12, color: "var(--c-diff-gutter-fg)" }}>
        No diff available for this file.
      </div>
    );
  }

  const rows = buildRows(lines, expanded);

  return (
    <div className="bmd-pane">
      <div className="bmd-scroll" ref={containerRef}>
        <div className={wrap ? "bmd-lines wrap" : "bmd-lines"}>
          {rows.map((row) => {
            if (row.kind === "expand") {
              return (
                <button key={`e${row.id}`} className="bmd-expand" onClick={() => setExpanded((prev) => new Set(prev).add(row.id))}>
                  ⋯ Expand {row.count} unchanged line{row.count === 1 ? "" : "s"} ⋯
                </button>
              );
            }
            const l = row.line;
            const lt = l.type === "del" ? tokens.old?.[(l.oldNumber ?? 0) - 1] : tokens.neu?.[(l.newNumber ?? 0) - 1];
            const segs = buildSegments(l.content, lt ?? null, l.intraline);
            const hlClass = l.type === "add" ? "bmd-hl-add" : "bmd-hl-del";
            const marker = l.type === "add" ? "+" : l.type === "del" ? "−" : " ";
            return (
              <div key={row.idx} data-idx={row.idx} className={`bmd-row ${l.type}`}>
                <span className="bmd-gutter">{l.oldNumber ?? ""}</span>
                <span className="bmd-gutter">{l.newNumber ?? ""}</span>
                <span className="bmd-mark">{marker}</span>
                <span className="bmd-content">
                  {segs.map((s, i) =>
                    s.hl ? (
                      <span key={i} className={hlClass} style={{ color: s.color }}>
                        {s.text}
                      </span>
                    ) : (
                      <span key={i} style={{ color: s.color }}>
                        {s.text}
                      </span>
                    ),
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ failure notice */

/** The server's fixed sentence and action, in the place a diff would be. Amber: a caution, not an alarm. */
function FailureNotice({ failure, onReRun, rerunning }: { failure: FailureCopy & { reason?: string }; onReRun?: () => void; rerunning?: boolean }) {
  return (
    <div
      role="status"
      style={{ margin: "10px 0", border: "1px solid var(--c-amber)", background: "var(--c-amber-bg)", borderRadius: 6, padding: "12px 14px" }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <AlertTriangle size={14} style={{ color: "var(--c-amber)", flexShrink: 0 }} />
        <span style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--c-ink)" }}>{failure.sentence}</span>
      </div>
      {failure.reason && (
        <p data-testid="failure-reason" style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-3)", lineHeight: 1.5, margin: "6px 0 0 22px" }}>{failure.reason}</p>
      )}
      <p style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", lineHeight: 1.5, margin: "6px 0 0 22px" }}>{failure.action}</p>
      {onReRun && (
        <button className="bm-ghost" onClick={onReRun} disabled={rerunning} style={{ margin: "8px 0 0 22px" }}>
          {rerunning ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}Re-run this item
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------- invalid panel */

function InvalidFile({ file }: { file: SuggestionFile }) {
  // Amber, not red: a change that did not apply is a caution about this
  // candidate, never a failure of the run. The reason's sentence and action
  // come from the server (0058); the agent's own edit text is behind a
  // control, closed, so it does not read as Kandryn's explanation.
  const view = notAppliedView(file);
  return (
    <div style={{ border: "1px solid var(--c-amber)", background: "var(--c-amber-bg)", borderRadius: 6, padding: "12px 14px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <AlertTriangle size={14} style={{ color: "var(--c-amber)" }} />
        <span style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--c-ink)" }}>{view.heading}</span>
      </div>
      {view.lines.map((line, i) => (
        <p key={i} style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", lineHeight: 1.5, margin: "0 0 8px" }}>{line}</p>
      ))}
      {view.attempted && (
        <details>
          <summary style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", cursor: "pointer" }}>{SHOW_ATTEMPTED_EDIT}</summary>
          <pre style={{ margin: "6px 0 0", padding: "10px 12px", background: "var(--c-diff-surface)", color: "var(--c-diff-fg)", border: "1px solid var(--c-diff-border)", borderRadius: 4, fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.5, overflowX: "auto" }}>
            <code>{view.attempted}</code>
          </pre>
          {view.cutNote && (
            <p style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", margin: "6px 0 0" }}>{view.cutNote}</p>
          )}
        </details>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ main */

export interface DiffViewerProps {
  suggestions: RunSuggestion[];
  committedId: number | null;
  committingId: number | null;
  /** Set by the parent when a commit was refused because a file it edits changed (1.5). */
  staleMessage?: string | null;
  /** What to do about it, from the server (failureCopy). */
  staleAction?: string | null;
  /** The file the refused commit stopped on. */
  stalePath?: string | null;
  /** Regenerate the change from the current plan; offered in place of Re-run when given. */
  onRegenerate?: () => void;
  regenerating?: boolean;
  /** `override` forces a commit past a failed coherence check (Phase 3). */
  onCommit: (s: RunSuggestion, override?: boolean) => void;
  onReRun?: () => void;
  rerunning?: boolean;
  prUrl?: string | null;
  onReview?: () => void;
  reviewing?: boolean;
  /** Someone else holds the review (TA-5): the button stays still and disabled. */
  reviewHeld?: boolean;
  /** Renders the collapsible Synthesia score breakdown for the selected suggestion. */
  renderScoreAnalysis?: (s: RunSuggestion) => ReactNode;
  /** Plan file paths, in plan order — drives pending tabs for planned-but-absent files (§3.4). */
  plannedPaths?: string[];
  /**
   * The selected suggestion, reported out as it changes (PV-1).
   *
   * The selection is this component's own state and there was no way to read
   * it: `renderScoreAnalysis` renders INSIDE the viewer, and the change-preview
   * card has to sit outside it, between the suggestions and the explanation.
   */
  onSelect?: (s: RunSuggestion | null) => void;
  /**
   * Agents that ran and produced nothing. Each gets its own tab, marked
   * "Failed", whose body is the server's sentence and action in place of a
   * diff. With no suggestions at all, those tabs are the whole viewer.
   */
  failures?: AgentFailureView[];
  /** Ranking failed: its sentence and action, shown on an unscored change. */
  rankFailure?: FailureCopy | null;
  /** M-3e: the run ended as "No code change proposed"; the tabs say so. */
  noChange?: boolean;
  /**
   * The viewer may not commit (TA-1: a workspace member reading someone
   * else's run). The suggestions read as before; the commit bar offers nothing.
   */
  readOnly?: boolean;
}

export function DiffViewer({
  suggestions,
  committedId,
  committingId,
  staleMessage,
  staleAction,
  stalePath,
  onRegenerate,
  regenerating,
  onCommit,
  onReRun,
  rerunning,
  prUrl,
  onReview,
  reviewing,
  reviewHeld,
  renderScoreAnalysis,
  plannedPaths,
  onSelect,
  failures = [],
  rankFailure = null,
  noChange = false,
  readOnly = false,
}: DiffViewerProps) {
  const isCommitted = committedId != null;

  const initialSel = useMemo(() => {
    if (committedId != null) {
      const i = suggestions.findIndex((s) => s.id === committedId);
      if (i >= 0) return i;
    }
    const rec = suggestions.findIndex((s) => s.recommendation === "Recommended" && isValid(s));
    if (rec >= 0) return rec;
    const v = suggestions.findIndex(isValid);
    return v >= 0 ? v : 0;
  }, [committedId, suggestions]);

  const [sel, setSel] = useState(initialSel);
  useEffect(() => {
    setSel(initialSel);
  }, [initialSel]);

  // A failed agent's tab, when one is selected. With no suggestions at all
  // the first failure is selected, since there is nothing else to show.
  const [failSel, setFailSel] = useState<string | null>(null);
  const selectedFailure: AgentFailureView | null =
    failures.find((f) => f.agent === failSel) ?? (suggestions.length === 0 ? failures[0] ?? null : null);

  const suggestion: RunSuggestion | undefined = selectedFailure ? undefined : suggestions[sel] ?? suggestions[0];
  useEffect(() => {
    onSelect?.(suggestion ?? null);
  }, [suggestion, onSelect]);
  const files = useMemo(() => (suggestion ? [...suggestion.files].sort((a, b) => a.seq - b.seq) : []), [suggestion]);
  const [fileIdx, setFileIdx] = useState(0);
  useEffect(() => {
    setFileIdx(0);
  }, [suggestion?.id]);

  const file = files[Math.min(fileIdx, files.length - 1)] ?? files[0];
  const summary = changeSummary(files);
  // Planned files this suggestion didn't produce → pending tabs, in plan order (§3.4).
  const pendingPaths = plannedPaths ? plannedPaths.filter((p) => !files.some((f) => f.filePath === p)) : [];
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const hunkCursor = useRef(0);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const selValid = suggestion ? isValid(suggestion) : false;
  const allInvalid = suggestions.every((s) => !isValid(s));
  // A coherence-failed suggestion is committable only with an explicit override
  // (Phase 3) — the user must confirm the checkbox first.
  const coherenceFailed = suggestion?.coherenceStatus === "failed";
  const [override, setOverride] = useState(false);
  useEffect(() => {
    setOverride(false);
  }, [suggestion?.id]);
  // M-3c: an M change ranking never scored is never committed (the server refuses it too).
  const mRefusal = mCommitRefusal(suggestion);
  const canCommit = !readOnly && !isCommitted && selValid && mRefusal == null && committingId == null && (!coherenceFailed || override);

  const copyPath = async () => {
    if (!file) return;
    try {
      await navigator.clipboard.writeText(file.filePath);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      /* clipboard unavailable — no-op */
    }
  };

  // [ / ] jump between change runs in the current file.
  const jumpHunk = (dir: 1 | -1) => {
    const anchors = Array.from(scrollRef.current?.querySelectorAll<HTMLElement>(".bmd-row.add, .bmd-row.del") ?? []);
    const starts = anchors.filter((el, i) => i === 0 || anchors[i - 1] !== el.previousElementSibling);
    if (!starts.length) return;
    hunkCursor.current = Math.max(0, Math.min(starts.length - 1, hunkCursor.current + dir));
    starts[hunkCursor.current]?.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT") return;
    if (e.key === "j" || e.key === "ArrowDown") {
      e.preventDefault();
      setFileIdx((i) => Math.min(files.length - 1, i + 1));
    } else if (e.key === "k" || e.key === "ArrowUp") {
      e.preventDefault();
      setFileIdx((i) => Math.max(0, i - 1));
    } else if (e.key === "]") {
      e.preventDefault();
      jumpHunk(1);
    } else if (e.key === "[") {
      e.preventDefault();
      jumpHunk(-1);
    } else if (e.key === "c" && canCommit && suggestion) {
      e.preventDefault();
      onCommit(suggestion, override);
    }
  };

  return (
    <div ref={rootRef} className="bmd-root" tabIndex={0} onKeyDown={onKeyDown} style={{ outline: "none", marginTop: 12 }}>
      <style>{DIFF_CSS}</style>

      {/* Agent tabs */}
      <div role="tablist" style={{ display: "flex", gap: 2, borderBottom: "1px solid var(--c-border)" }}>
        {suggestions.map((s, i) => {
          const d = agentDisplay(s.agent);
          const active = suggestion != null && i === sel;
          const committedTab = s.id === committedId;
          const valid = isValid(s);
          return (
            <button
              key={s.id}
              role="tab"
              className="bmd-tab"
              aria-selected={active}
              onClick={() => {
                setSel(i);
                setFailSel(null);
              }}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
                padding: "8px 12px",
                border: "none",
                borderBottom: active ? `2px solid ${d.colour}` : "2px solid transparent",
                background: "none",
                cursor: "pointer",
                opacity: !valid && !active ? 0.6 : 1,
              }}
              title={valid ? undefined : "This suggestion could not be applied"}
            >
              <span style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-sm)", fontWeight: 600, color: active ? d.colour : "var(--c-ink-3)" }}>{d.name}</span>
              {/* M-3e: a run that ended with no code change says so on the tab. */}
              {candidateTabWords(s, noChange).noChange ? (
                <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-3)" }}>{NO_CHANGE_HEADING}</span>
              ) : (
                scoreLabel(s) && <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-4)" }}>{scoreLabel(s)}</span>
              )}
              {committedTab ? (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: "var(--fs-xs)", fontWeight: 700, color: "var(--c-green)" }}>
                  <Check size={11} />Committed
                </span>
              ) : candidateBadge(s, suggestions) === "only_candidate" ? (
                <span style={{ fontSize: "var(--fs-xs)", fontWeight: 600, color: "var(--c-amber)" }}>{ONLY_CANDIDATE_LABEL}</span>
              ) : candidateBadge(s, suggestions) === "rec" ? (
                <span style={{ fontSize: 10, fontWeight: 700, background: "var(--c-blue)", color: "#fff", padding: "1px 5px", borderRadius: 2, letterSpacing: "0.04em" }}>REC</span>
              ) : null}
              {coherenceTabBadge(s)}
              {!valid && !candidateTabWords(s, noChange).noChange && (
                <span style={{ fontSize: "var(--fs-xs)", fontWeight: 600, color: "var(--c-amber)" }}>{NOT_APPLIED_TAB_WORD}</span>
              )}
            </button>
          );
        })}
        {failures.map((f) => {
          const d = agentDisplay(f.agent);
          const active = selectedFailure?.agent === f.agent;
          return (
            <button
              key={`failed-${f.agent}`}
              role="tab"
              className="bmd-tab"
              aria-selected={active}
              onClick={() => setFailSel(f.agent)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
                padding: "8px 12px",
                border: "none",
                borderBottom: active ? "2px solid var(--c-amber)" : "2px solid transparent",
                background: "none",
                cursor: "pointer",
              }}
            >
              <span style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-sm)", fontWeight: 600, color: active ? "var(--c-ink)" : "var(--c-ink-3)" }}>{d.name}</span>
              <span style={{ fontSize: "var(--fs-xs)", fontWeight: 600, color: "var(--c-amber)" }}>{FAILED_TAB_WORD}</span>
            </button>
          );
        })}
      </div>

      {selectedFailure || !suggestion || !file ? (
        selectedFailure && <FailureNotice failure={selectedFailure} />
      ) : (
      <>
      {candidateBadge(suggestion, suggestions) === "only_candidate" && (
        <div style={{ padding: "8px 2px 0", fontSize: "var(--fs-sm)", color: "var(--c-amber)", lineHeight: 1.5 }}>{ONLY_CANDIDATE_NOTE}</div>
      )}
      {mRefusal ? (
        <>
          <FailureNotice failure={mRefusal} onReRun={readOnly ? undefined : onReRun} rerunning={rerunning} />
          {/* Why it was not scored (M-3e), e.g. the change was too large to show the scorer. */}
          {rankFailure && <FailureNotice failure={rankFailure} />}
        </>
      ) : isUnscored(suggestion) && (
        <>
          <div style={{ padding: "8px 2px 0", fontSize: "var(--fs-sm)", color: "var(--c-amber)", lineHeight: 1.5 }}>{NOT_SCORED_NOTE}</div>
          {rankFailure && <FailureNotice failure={rankFailure} />}
        </>
      )}

      {/* Summary bar */}
      <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "8px 2px", borderBottom: "1px solid var(--c-border)" }}>
        {/* M-3f: a suggestion that did not apply says what it tried to change, with no line counts. */}
        <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-4)" }}>{summary.text}</span>
        {summary.added != null && (
          <span style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", color: "var(--c-diff-add-border)" }}>+{summary.added}</span>
        )}
        {summary.removed != null && (
          <span style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", color: "var(--c-diff-del-border)" }}>−{summary.removed}</span>
        )}
        {suggestion.explanation && (
          <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-3)", marginLeft: "auto", maxWidth: 360, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={suggestion.explanation}>
            {suggestion.explanation}
          </span>
        )}
      </div>

      {/* File tabs (or select on narrow viewports) */}
      {narrow ? (
        <select
          value={fileIdx}
          onChange={(e) => setFileIdx(Number(e.target.value))}
          style={{ margin: "8px 0", padding: "6px 8px", width: "100%", fontFamily: "var(--mono)", fontSize: "var(--fs-sm)", background: "var(--c-bg)", color: "var(--c-ink)", border: "1px solid var(--c-border)", borderRadius: 4 }}
        >
          {files.map((f, i) => (
            <option key={f.seq} value={i}>
              {baseName(f.filePath)}{f.applyStatus === "failed" ? ` (${NOT_APPLIED_TAB_WORD.toLowerCase()})` : `  +${f.linesAdded} −${f.linesRemoved}`}
            </option>
          ))}
        </select>
      ) : (
        <div style={{ position: "relative", margin: "8px 0" }}>
          <div className="bmd-tabs" style={{ display: "flex", gap: 2, overflowX: "auto", scrollbarWidth: "thin" }}>
            {files.map((f, i) => {
              const OpIcon = OP_ICON[f.op];
              const active = i === fileIdx;
              const bad = f.applyStatus === "failed";
              return (
                <button
                  key={f.seq}
                  className="bmd-tab"
                  onClick={() => setFileIdx(i)}
                  title={f.filePath}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    flex: "0 0 auto",
                    padding: "5px 10px",
                    border: "1px solid var(--c-border)",
                    borderRadius: 4,
                    background: active ? "var(--c-raised)" : "var(--c-bg)",
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  <OpIcon size={12} style={{ color: bad ? "var(--c-amber)" : f.op === "delete" ? "var(--c-diff-del-border)" : "var(--c-diff-add-border)" }} />
                  <span style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-sm)", color: active ? "var(--c-ink)" : "var(--c-ink-3)" }}>{baseName(f.filePath)}</span>
                  {bad ? (
                    <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-amber)" }}>{NOT_APPLIED_TAB_WORD}</span>
                  ) : (
                    <>
                      <span style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", color: "var(--c-diff-add-border)" }}>+{f.linesAdded}</span>
                      <span style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", color: "var(--c-diff-del-border)" }}>−{f.linesRemoved}</span>
                    </>
                  )}
                  {f.deviationReason && (
                    <span title={`Not in the plan — ${f.deviationReason}`} style={{ color: "var(--c-amber)", fontSize: 13, lineHeight: 1 }}>●</span>
                  )}
                </button>
              );
            })}
            {/* Planned files this suggestion didn't generate — pending tabs (§3.4). */}
            {pendingPaths.map((p) => (
              <span
                key={`pending-${p}`}
                title={`Planned but not generated: ${p}`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  flex: "0 0 auto",
                  padding: "5px 10px",
                  border: "1px dashed var(--c-border)",
                  borderRadius: 4,
                  background: "transparent",
                  whiteSpace: "nowrap",
                  opacity: 0.6,
                }}
              >
                <span style={{ width: 8, height: 8, borderRadius: "50%", border: "1px solid var(--c-ink-4)" }} />
                <span style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-sm)", color: "var(--c-ink-4)", fontStyle: "italic" }}>{baseName(p)}</span>
                <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-4)" }}>pending</span>
              </span>
            ))}
          </div>
          {files.length + pendingPaths.length > 6 && (
            <div style={{ position: "absolute", top: 0, right: 0, bottom: 0, width: 28, pointerEvents: "none", background: "linear-gradient(90deg, transparent, var(--c-bg))" }} />
          )}
        </div>
      )}

      {/* Sticky file header */}
      <div style={{ position: "sticky", top: 0, zIndex: 1, display: "flex", alignItems: "center", gap: 8, padding: "6px 10px", background: "var(--c-surface)", border: "1px solid var(--c-border)", borderBottom: "none", borderTopLeftRadius: 6, borderTopRightRadius: 6 }}>
        <span style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", color: "var(--c-ink-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={file.filePath}>
          {file.filePath}
        </span>
        <button className="bm-ghost" onClick={copyPath} title="Copy path" style={{ marginLeft: "auto", border: "none", padding: 2, color: "var(--c-ink-4)" }}>
          {copied ? <Check size={12} style={{ color: "var(--c-green)" }} /> : <Copy size={12} />}
        </button>
        <button className="bm-ghost" onClick={() => setWrap((w) => !w)} title={wrap ? "Disable wrap" : "Enable wrap"} style={{ border: "none", padding: 2, color: wrap ? "var(--c-blue)" : "var(--c-ink-4)" }}>
          <WrapText size={12} />
        </button>
      </div>

      {/* Coherence findings (Phase 3) — inline above the diff for failed/warnings */}
      <CoherenceFindings s={suggestion} />

      {/* Why this suggestion cannot be committed, where the diff would be. */}
      {!selValid && suggestion.applyFailure && <FailureNotice failure={suggestion.applyFailure} />}

      {/* Diff or invalid panel */}
      {file.applyStatus === "failed" ? (
        <div style={{ padding: "10px 0" }}>
          <InvalidFile file={file} />
        </div>
      ) : (
        <>
          {/* The edit landed on a different, real path than the agent named. */}
          {pathMovedNote(file) && (
            <div style={{ margin: "10px 0", border: "1px solid var(--c-amber)", background: "var(--c-amber-bg)", borderRadius: 6, padding: "10px 14px", display: "flex", gap: 8, alignItems: "flex-start" }}>
              <AlertTriangle size={14} style={{ color: "var(--c-amber)", flexShrink: 0, marginTop: 2 }} />
              <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", lineHeight: 1.5, overflowWrap: "anywhere" }}>{pathMovedNote(file)}</div>
            </div>
          )}
          <UnifiedDiff file={file} suggestionKey={String(suggestion.id)} wrap={wrap} containerRef={scrollRef} />
        </>
      )}

      {/* Score analysis (parent-rendered, keeps run-detail's breakdown UI) */}
      {renderScoreAnalysis?.(suggestion)}

      {/* Stale banner */}
      {staleMessage && (
        <div style={{ marginTop: 12, border: "1px solid var(--c-amber)", background: "var(--c-amber-bg)", borderRadius: 6, padding: "10px 14px" }}>
          <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", lineHeight: 1.5 }}>{staleMessage}</div>
          {stalePath && (
            <div style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", color: "var(--c-ink-2)", marginTop: 4, wordBreak: "break-all" }}>{stalePath}</div>
          )}
          {staleAction && <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-3)", marginTop: 4 }}>{staleAction}</div>}
          {onRegenerate ? (
            <button className="bm-ghost" onClick={onRegenerate} disabled={regenerating} style={{ marginTop: 8 }}>
              {regenerating ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}Regenerate
            </button>
          ) : onReRun && (
            <button className="bm-ghost" onClick={onReRun} disabled={rerunning} style={{ marginTop: 8 }}>
              {rerunning ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}Re-run this item
            </button>
          )}
        </div>
      )}

      {/* Sticky commit bar */}
      <div style={{ position: "sticky", bottom: 0, display: "flex", alignItems: "center", gap: 10, marginTop: 12, padding: "10px 0", borderTop: "1px solid var(--c-border)", background: "var(--c-bg)" }}>
        {isCommitted ? (
          suggestion.id === committedId ? (
            <>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--c-green)" }}>
                <Check size={13} />Committed
              </span>
              <button className="bm-ghost" onClick={() => prUrl && window.open(prUrl, "_blank")} disabled={!prUrl} style={{ marginLeft: "auto" }}>
                <ExternalLink size={12} />View PR →
              </button>
              {onReview && (
                <button className="bm-ghost" onClick={onReview} disabled={reviewing || reviewHeld}>
                  {reviewing ? <><Loader2 size={12} className="animate-spin" />Running Veria…</> : <><ShieldCheck size={12} />Run Veria</>}
                </button>
              )}
            </>
          ) : (
            <span style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-4)" }}>Alternative — another suggestion was committed for this run.</span>
          )
        ) : (
          <>
            {!selValid && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: "var(--fs-xs)", color: "var(--c-amber)" }}>
                <AlertTriangle size={12} />{allInvalid ? "No suggestion could be applied to the repository." : "This suggestion could not be applied and can't be committed."}
              </span>
            )}
            {selValid && coherenceFailed && !readOnly && (
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "var(--fs-xs)", color: "var(--c-amber)", cursor: "pointer" }}>
                <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} />
                Commit despite failed coherence check
              </label>
            )}
            {!readOnly && (
              <button className="bm-primary" onClick={() => onCommit(suggestion, override)} disabled={!canCommit} style={{ marginLeft: "auto" }}>
                {committingId === suggestion.id ? <Loader2 size={12} className="animate-spin" /> : <GitCommit size={12} />}Commit
              </button>
            )}
          </>
        )}
      </div>
      </>
      )}
    </div>
  );
}
