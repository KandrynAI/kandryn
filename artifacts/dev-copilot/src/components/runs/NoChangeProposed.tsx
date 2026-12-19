import type { FailureCopy } from "@/services/api";
import { M_NEEDED_HEADING, M_NEEDED_NOTE, NO_CHANGE_HEADING, NO_CHANGE_RUNBOOK_NOTE, type DeclineEntry } from "@/lib/mRunView";

/**
 * M-3c: the planner or an agent answered that no routine change is right.
 * Shows each reason as given, the needed list as the server wrote it, and the
 * runbook. A neutral panel with no Commit button: declining is a result, not
 * a failure.
 */
export function NoChangeProposed({
  entries,
  noChange,
  runbook,
}: {
  entries: DeclineEntry[];
  noChange: FailureCopy | null | undefined;
  runbook: string | null | undefined;
}) {
  if (entries.length === 0) return null;
  return (
    <div
      data-testid="m-no-change"
      style={{ margin: "10px 0", border: "1px solid var(--c-border)", background: "var(--c-surface)", borderRadius: 6, padding: "12px 14px" }}
    >
      <div style={{ fontSize: "var(--fs-base)", fontWeight: 600, color: "var(--c-ink)" }}>{noChange?.sentence ?? NO_CHANGE_HEADING}</div>
      {entries.map((e, i) => (
        <div key={`${e.who}-${i}`} style={{ marginTop: 10 }}>
          <div style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--c-ink-2)" }}>{e.who}</div>
          <p style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink)", lineHeight: 1.5, margin: "4px 0 0", whiteSpace: "pre-wrap" }}>{e.reason}</p>
          {e.needed.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <div style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--c-ink-2)" }}>{M_NEEDED_HEADING}</div>
              <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-3)", marginTop: 2 }}>{M_NEEDED_NOTE}</div>
              <ul style={{ margin: "4px 0 0", paddingLeft: 18, fontSize: "var(--fs-sm)", color: "var(--c-ink)" }}>
                {e.needed.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ))}
      {runbook && (
        <details style={{ marginTop: 10 }}>
          <summary style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", cursor: "pointer" }}>{NO_CHANGE_RUNBOOK_NOTE}</summary>
          <pre style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", color: "var(--c-ink-2)", whiteSpace: "pre-wrap", margin: "6px 0 0" }}>{runbook}</pre>
        </details>
      )}
    </div>
  );
}
