import { useState } from "react";
import { Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ApiError, prepareBehaviorTable } from "@/services/api";
import { noKeyMessageFrom } from "@/lib/screenMockup";
import { SCROLLING_DIALOG_BODY, SCROLLING_DIALOG_CONTENT } from "@/lib/dialogLayout";
import {
  AFTER_LABEL,
  ASSUMPTIONS_LABEL,
  BEFORE_LABEL,
  BEHAVIOR_TITLE,
  COLUMN_HEADERS,
  CONCERNS_NOTE,
  concernsLead,
  concernsTitle,
  COST_NOTE,
  CRITERIA_CAPPED_NOTE,
  CRITERIA_LABEL,
  NO_CHANGE_LABEL,
  NO_CRITERIA_NOTE,
  NOT_OWNER_NOTE,
  NOT_READ_LABEL,
  NOT_REQUESTED_NOTE,
  OPEN_LARGER,
  PREPARE_AGAIN_BUTTON,
  PREPARE_BUTTON,
  PREPARING_NOTE,
  READING_NOTE,
  TRIMMED_NOTE,
  OUTDATED_NOTE,
  TRY_AGAIN_BUTTON,
  behaviorBlockState,
  preparedAtLabel,
  type ConcernView,
  type CoverageItem,
  type RowGroup,
  type RowView,
  type ValueView,
} from "@/lib/behaviorTable";
import { JIRA_CRITERIA_HINT } from "@/lib/acceptanceCriteria";
import type { BehaviorCriterion, ChangePreviewFile } from "../../../../../shared/types/changePreview";

/**
 * The Business behavior area's detail, under its file list: the behavior
 * table. Every decision is in `lib/behaviorTable.ts`; this file is markup,
 * focus and the one request.
 *
 * The reply is agent text. It is rendered as text, escaped by React, never as
 * markup, so no frame is needed. Existing tokens only; cautions are AMBER and
 * there is no red. Status and basis are always words, never colour alone.
 */

const small = { fontSize: "var(--fs-xs)", lineHeight: 1.5 } as const;
const muted = { ...small, color: "var(--c-ink-4)" } as const;
const amber = { fontSize: "var(--fs-sm)", color: "var(--c-amber)", lineHeight: 1.5 } as const;
const chip = {
  fontSize: "var(--fs-xs)",
  padding: "1px 6px",
  borderRadius: 4,
  border: "1px solid var(--c-border)",
  color: "var(--c-ink-3)",
  background: "var(--c-raised)",
  whiteSpace: "nowrap" as const,
};

/**
 * One value. Before is regular weight and After is bold, so the two differ
 * without colour; an unknown value is "Not established" in muted italic.
 */
function Value({ v, strong, noteInline }: { v: ValueView; strong: boolean; noteInline: boolean }) {
  const weight = strong ? 600 : 400;
  if (!v.unknown) {
    return (
      <span style={{ fontWeight: weight, color: "var(--c-ink)" }}>
        {v.text}
        {noteInline && v.note && <span style={{ ...muted, display: "block", fontWeight: 400 }}>{v.note}</span>}
      </span>
    );
  }
  const text = <span style={{ fontStyle: "italic", color: "var(--c-ink-4)", fontWeight: weight }}>{v.text}</span>;
  if (!v.note) return text;
  if (noteInline) {
    return (
      <span>
        {text}
        <span style={{ ...muted, display: "block" }}>{v.note}</span>
      </span>
    );
  }
  // In the narrow column the note is on focus or hover.
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} aria-label={`${v.text}. ${v.note}`} style={{ cursor: "help", textDecoration: "underline dotted" }}>
          {text}
        </span>
      </TooltipTrigger>
      <TooltipContent style={{ maxWidth: 280 }}>{v.note}</TooltipContent>
    </Tooltip>
  );
}

/** "AC 2", with the criterion's own text on focus or hover. */
function Criterion({ row }: { row: RowView }) {
  if (!row.criterionLabel) return null;
  if (!row.criterionText) return <span style={chip}>{row.criterionLabel}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} aria-label={`${row.criterionLabel}: ${row.criterionText}`} style={{ ...chip, cursor: "help" }}>
          {row.criterionLabel}
        </span>
      </TooltipTrigger>
      <TooltipContent style={{ maxWidth: 320, whiteSpace: "pre-line" }}>{row.criterionText}</TooltipContent>
    </Tooltip>
  );
}

/** One row as a block in the right-hand column: scenario, before, after, criterion, basis, in reading order. */
function RowBlock({ row, index }: { row: RowView; index: number }) {
  return (
    <div role="group" aria-label={`Scenario ${index + 1}`} style={{ padding: "6px 0", borderTop: "1px solid var(--c-border)" }}>
      <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink)", lineHeight: 1.5 }}>{row.scenario}</div>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "4px 8px", marginTop: 2, ...small }}>
        <span style={{ color: "var(--c-ink-4)" }}>{BEFORE_LABEL}</span>
        <Value v={row.before} strong={false} noteInline={false} />
        <span aria-hidden style={{ color: "var(--c-ink-4)" }}>
          →
        </span>
        <span style={{ color: "var(--c-ink-4)" }}>{AFTER_LABEL}</span>
        <Value v={row.after} strong noteInline={false} />
        <Criterion row={row} />
        <span style={chip}>{row.basisLabel}</span>
        {row.noChange && <span style={chip}>{NO_CHANGE_LABEL}</span>}
      </div>
    </div>
  );
}

function CriteriaList({ criteria }: { criteria: BehaviorCriterion[] }) {
  if (criteria.length === 0) return null;
  return (
    <details style={{ marginTop: 6 }}>
      <summary style={{ ...small, color: "var(--c-ink-3)", cursor: "pointer" }}>
        {CRITERIA_LABEL} ({criteria.length})
      </summary>
      <ol style={{ listStyle: "none", margin: "4px 0 0", padding: 0 }}>
        {criteria.map((c) => (
          <li key={c.n} style={{ ...small, color: "var(--c-ink-2)", display: "flex", gap: 6, padding: "1px 0" }}>
            <span style={{ color: "var(--c-ink-4)", flexShrink: 0 }}>AC {c.n}</span>
            <span style={{ whiteSpace: "pre-line" }}>{c.text}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

/** Developer observations, above the rows. Amber, likely first, each with its file. */
function Concerns({ concerns, committed }: { concerns: ConcernView[]; committed: boolean }) {
  if (concerns.length === 0) return null;
  const title = concernsTitle(committed);
  const lead = concernsLead(concerns);
  return (
    <div
      role="group"
      aria-label={title}
      style={{ border: "1px solid var(--c-amber)", background: "var(--c-amber-bg)", borderRadius: 4, padding: "6px 8px", margin: "4px 0 8px" }}
    >
      <div style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--c-amber)" }}>{title}</div>
      <div style={{ ...small, color: "var(--c-ink-3)", marginBottom: 2 }}>{CONCERNS_NOTE}</div>
      {lead && <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink)", lineHeight: 1.5, margin: "2px 0" }}>{lead}</div>}
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {concerns.map((c, i) => (
          <li key={i} style={{ padding: "3px 0" }}>
            <div style={{ display: "flex", gap: 6, alignItems: "baseline", flexWrap: "wrap" }}>
              <span style={{ ...chip, color: "var(--c-amber)", fontWeight: c.likely ? 600 : 400 }}>{c.severityLabel}</span>
              <span style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink)", lineHeight: 1.5 }}>{c.text}</span>
            </div>
            <div style={{ ...small, fontFamily: "var(--mono)", color: "var(--c-ink-2)", wordBreak: "break-all" }}>
              {c.files.join(", ")}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** "AC 1 shown, AC 2 shown, AC 3 partly shown, AC 4 no scenario"; amber for the last two states only. */
function CoverageLine({ coverage }: { coverage: CoverageItem[] }) {
  if (coverage.length === 0) return null;
  return (
    <div style={{ ...small, marginTop: 6, color: "var(--c-ink-3)" }}>
      {coverage.map((c, i) => (
        <span key={c.n}>
          <span style={c.caution ? { color: "var(--c-amber)", fontWeight: 600 } : undefined}>{c.label}</span>
          {i < coverage.length - 1 ? ", " : ""}
        </span>
      ))}
    </div>
  );
}

function Lists({ assumptions, notRead }: { assumptions: string[]; notRead: string[] }) {
  return (
    <>
      {assumptions.length > 0 && (
        <div style={{ marginTop: 6 }}>
          <div style={{ ...small, color: "var(--c-ink-3)", fontWeight: 600 }}>{ASSUMPTIONS_LABEL}</div>
          <ul style={{ margin: "2px 0 4px", paddingLeft: 18, ...small, color: "var(--c-ink-2)" }}>
            {assumptions.map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
        </div>
      )}
      {notRead.length > 0 && (
        <div style={{ marginTop: 6 }}>
          <div style={{ ...small, color: "var(--c-ink-3)", fontWeight: 600 }}>{NOT_READ_LABEL}</div>
          <ul style={{ margin: "2px 0 4px", paddingLeft: 18, ...small, color: "var(--c-ink-2)", wordBreak: "break-all" }}>
            {notRead.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** The full table, in the dialog: a real table with header cells, rows grouped under their criterion. */
function FullTable({ groups }: { groups: RowGroup[] }) {
  const cell = { padding: "6px 8px", verticalAlign: "top" as const, ...small };
  return (
    <table style={{ width: "100%", borderCollapse: "collapse" }}>
      <thead>
        <tr style={{ textAlign: "left", color: "var(--c-ink-4)" }}>
          {COLUMN_HEADERS.map((h) => (
            <th key={h} scope="col" style={{ ...cell, fontWeight: 500 }}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      {groups.map((g) => (
        <tbody key={g.criterion ?? "other"}>
          <tr style={{ borderTop: "1px solid var(--c-border)" }}>
            <th
              scope="rowgroup"
              colSpan={COLUMN_HEADERS.length}
              style={{ ...cell, textAlign: "left", fontWeight: 600, color: "var(--c-ink-2)", background: "var(--c-raised)", whiteSpace: "pre-line" }}
            >
              {g.heading}
            </th>
          </tr>
          {g.rows.map((r, i) => (
            <tr key={i} style={{ borderTop: "1px solid var(--c-border)" }}>
              <td style={{ ...cell, color: "var(--c-ink)", fontSize: "var(--fs-sm)" }}>{r.scenario}</td>
              <td style={cell}>
                <Value v={r.before} strong={false} noteInline />
              </td>
              <td style={cell}>
                <Value v={r.after} strong noteInline />
              </td>
              <td style={cell}>
                <span style={{ color: "var(--c-ink-2)" }}>{r.basisLabel}</span>
                {r.noChange && <span style={{ ...muted, display: "block" }}>{NO_CHANGE_LABEL}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      ))}
    </table>
  );
}

export function BehaviorDetail({
  runId,
  suggestionId,
  behaviorFiles,
  detail,
  isOwner,
  onChanged,
  applied = true,
  hasAcceptanceCriteria = null,
  jiraItem = false,
  committed = false,
}: {
  runId: number;
  suggestionId: number;
  behaviorFiles: ChangePreviewFile[];
  detail: unknown;
  isOwner: boolean;
  /** Re-read the run after a request settles. */
  onChanged: () => void;
  /** False when the suggestion did not apply: no table, no button. */
  applied?: boolean;
  /** From the run's work item, so the card can say so before a table exists. */
  hasAcceptanceCriteria?: boolean | null;
  /** Whether the work item came from Jira, which adds where Kandryn looks for its criteria. */
  jiraItem?: boolean;
  /** A4: whether the run is committed, which drops "before commit" from the concerns title. */
  committed?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [noKeyMessage, setNoKeyMessage] = useState<string | null>(null);
  const [requestFailed, setRequestFailed] = useState(false);
  const [larger, setLarger] = useState(false);

  const table = (detail as { table?: unknown } | null)?.table ?? null;
  const state = behaviorBlockState({
    behaviorFiles,
    table,
    isOwner,
    noKeyMessage,
    requestPending: pending,
    requestFailed,
    applied,
    hasAcceptanceCriteria,
  });
  if (state.kind === "hidden") return null;

  const prepare = async (redo: boolean) => {
    setPending(true);
    setRequestFailed(false);
    try {
      await prepareBehaviorTable(runId, suggestionId, redo);
    } catch (err) {
      const noKey = err instanceof ApiError ? noKeyMessageFrom(err.status, err.body) : null;
      if (noKey) setNoKeyMessage(noKey);
      else setRequestFailed(true);
    } finally {
      setPending(false);
      onChanged();
    }
  };

  const footer = (label: string, redo: boolean) =>
    state.kind !== "preparing" && state.kind !== "not_applicable" ? (
      <div style={{ marginTop: 6 }}>
        {state.ownerOnly ? (
          <div style={muted}>{NOT_OWNER_NOTE}</div>
        ) : state.noKeyMessage ? (
          <div style={amber}>{state.noKeyMessage}</div>
        ) : state.canPrepare ? (
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Button type="button" size="sm" variant="outline" onClick={() => void prepare(redo)} disabled={pending}>
              {label}
            </Button>
            <span style={muted}>{COST_NOTE}</span>
          </div>
        ) : null}
      </div>
    ) : null;

  return (
    <section aria-label={BEHAVIOR_TITLE} style={{ margin: "8px 0 4px 19px" }}>
      <div style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--c-ink)", marginBottom: 4 }}>{BEHAVIOR_TITLE}</div>

      {state.kind === "not_applicable" && (
        <div style={amber}>
          {state.sentence} {state.action}
        </div>
      )}

      {state.kind === "not_requested" && (
        <>
          <div style={muted}>{NOT_REQUESTED_NOTE}</div>
          {state.noCriteria && <div style={muted}>{NO_CRITERIA_NOTE}{jiraItem ? ` ${JIRA_CRITERIA_HINT}` : ""}</div>}
          {footer(PREPARE_BUTTON, false)}
        </>
      )}

      {state.kind === "preparing" && (
        <>
          <div style={{ ...small, color: "var(--c-ink-3)" }} role="status">
            {PREPARING_NOTE}
          </div>
          <div style={{ marginTop: 6 }}>
            <Button type="button" size="sm" variant="outline" disabled>
              {PREPARE_BUTTON}
            </Button>
          </div>
        </>
      )}

      {(state.kind === "failed" || state.kind === "too_large") && (
        <>
          <div style={amber}>
            {state.sentence} {state.action}
          </div>
          {state.kind === "failed" ? footer(TRY_AGAIN_BUTTON, true) : footer(PREPARE_AGAIN_BUTTON, true)}
        </>
      )}

      {state.kind === "ready" && (
        <TooltipProvider delayDuration={200}>
          <div style={{ ...small, color: "var(--c-ink-3)", marginBottom: 4 }}>{READING_NOTE}</div>
          {state.noCriteria && <div style={{ ...muted, marginBottom: 4 }}>{NO_CRITERIA_NOTE}{jiraItem ? ` ${JIRA_CRITERIA_HINT}` : ""}</div>}
          <Concerns concerns={state.concerns} committed={committed} />
          <div>
            {state.rows.map((r, i) => (
              <RowBlock key={i} row={r} index={i} />
            ))}
          </div>
          <CoverageLine coverage={state.coverage} />
          <Lists assumptions={state.assumptions} notRead={state.notRead} />
          <CriteriaList criteria={state.criteria} />
          {state.criteriaCapped && <div style={muted}>{CRITERIA_CAPPED_NOTE}</div>}
          {state.trimmed && <div style={muted}>{TRIMMED_NOTE}</div>}
          {state.outdated && <div style={amber}>{OUTDATED_NOTE}</div>}
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
            <Button type="button" size="sm" variant="ghost" onClick={() => setLarger(true)}>
              <Maximize2 size={12} style={{ marginRight: 4 }} />
              {OPEN_LARGER}
            </Button>
            {preparedAtLabel(state.completedAt) && <span style={muted}>{preparedAtLabel(state.completedAt)}</span>}
          </div>
          {footer(PREPARE_AGAIN_BUTTON, true)}

          <Dialog open={larger} onOpenChange={setLarger}>
            <DialogContent style={{ maxWidth: "min(1100px, 94vw)", ...SCROLLING_DIALOG_CONTENT }}>
              <DialogHeader>
                <DialogTitle>{BEHAVIOR_TITLE}</DialogTitle>
                <DialogDescription>{READING_NOTE}</DialogDescription>
              </DialogHeader>
              <div style={SCROLLING_DIALOG_BODY}>
                {state.noCriteria && <div style={muted}>{NO_CRITERIA_NOTE}{jiraItem ? ` ${JIRA_CRITERIA_HINT}` : ""}</div>}
                <Concerns concerns={state.concerns} committed={committed} />
                <FullTable groups={state.groups} />
                <CoverageLine coverage={state.coverage} />
                <Lists assumptions={state.assumptions} notRead={state.notRead} />
                <CriteriaList criteria={state.criteria} />
              </div>
            </DialogContent>
          </Dialog>
        </TooltipProvider>
      )}
    </section>
  );
}
