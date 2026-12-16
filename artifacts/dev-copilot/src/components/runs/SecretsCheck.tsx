import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { fetchRunSecrets } from "@/services/api";
import { SECRET_ACTION, SECRET_HEADING, SECRETS_SEPARATE, secretsView } from "@/lib/secretsView";

/**
 * The secrets check on the lines this run's committed change added (SD-2).
 * Shown above the security scan, decided apart from it: nothing here changes
 * the gate, the counts or Scan again. File, line and kind only; the matched
 * text never reaches the browser. Amber, never red.
 */
export function SecretsCheck({ runId, committedSuggestionId }: { runId: number; committedSuggestionId: number | null }) {
  const q = useQuery({
    queryKey: ["run-secrets", runId, committedSuggestionId],
    queryFn: () => fetchRunSecrets(runId),
    enabled: committedSuggestionId != null,
    retry: false,
  });
  const view = secretsView({ loading: q.isLoading, error: q.error, data: q.data });
  if (view.kind === "hidden") return null;

  const muted = { fontSize: "var(--fs-xs)", color: "var(--c-ink-4)", lineHeight: 1.5 } as const;
  return (
    <div style={{ margin: "4px 0 12px" }} aria-live="polite">
      {view.kind === "loading" && <div style={muted}>{view.text}</div>}

      {view.kind === "error" && (
        <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", lineHeight: 1.5 }}>
          {view.sentence} <span style={{ color: "var(--c-ink-3)" }}>{view.action}</span>
          {view.reference && <span style={{ ...muted, fontFamily: "var(--mono)" }}> Reference {view.reference}.</span>}
        </div>
      )}

      {view.kind === "checked" && (
        <>
          {view.found.length > 0 && (
            <div
              role="status"
              style={{ border: "1px solid var(--c-amber)", background: "var(--c-amber-bg)", borderRadius: 4, padding: "10px 12px" }}
            >
              {view.found.map((f) => (
                <div key={f.key} style={{ display: "flex", gap: 8, alignItems: "flex-start", padding: "3px 0" }}>
                  <AlertTriangle size={14} aria-hidden style={{ color: "var(--c-amber)", flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <div style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--c-ink)" }}>{SECRET_HEADING}</div>
                    <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--c-ink-3)", marginTop: 2, wordBreak: "break-all" }}>
                      {f.where} · {f.label}
                    </div>
                  </div>
                </div>
              ))}
              <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", marginTop: 6 }}>{SECRET_ACTION}</div>
            </div>
          )}
          {view.none && <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-3)" }}>{view.none}</div>}
          {view.notChecked.map((line) => (
            <div key={line} style={{ ...muted, marginTop: 4 }}>
              {line}
            </div>
          ))}
          <div style={{ ...muted, marginTop: 4 }}>{SECRETS_SEPARATE}</div>
        </>
      )}
    </div>
  );
}
