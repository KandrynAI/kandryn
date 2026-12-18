import type { MStandardsView } from "@/services/api";
import { standardsSection } from "@/lib/mStandards";

const box = {
  marginTop: 12,
  border: "1px solid var(--c-amber)",
  background: "var(--c-amber-bg)",
  color: "var(--c-ink)",
  padding: "12px 14px",
  borderRadius: 4,
  fontSize: "var(--fs-base)",
} as const;

/**
 * "Standards checks" for the M candidate on screen (M-4): what Kandryn's
 * text checks found that this change brought in, by routine and line, then
 * one collapsed line for what was already in the file. Advice only; amber,
 * never red; every sentence is the server's. Renders nothing for any other
 * language.
 */
export function StandardsChecks({ view }: { view: MStandardsView | null | undefined }) {
  const s = standardsSection(view);
  if (!s) return null;
  return (
    <div style={box} data-testid="m-standards">
      <div style={{ fontWeight: 600, color: "var(--c-amber)", marginBottom: 6 }}>{s.heading}</div>
      <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", marginBottom: s.newLines.length ? 6 : 0 }}>{s.summary}</div>
      {s.newLines.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 18, listStyle: "disc" }}>
          {s.newLines.map((l) => (
            <li key={l} style={{ marginTop: 2 }}>
              {l}
            </li>
          ))}
        </ul>
      )}
      {s.notCheckedLines.length > 0 && (
        <div style={{ marginTop: 6 }}>
          {s.notCheckedLines.map((l) => (
            <div key={l}>{l}</div>
          ))}
          {s.notCheckedAction && <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", marginTop: 2 }}>{s.notCheckedAction}</div>}
        </div>
      )}
      {s.existingLine && (
        <details style={{ marginTop: 6 }}>
          <summary style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-3)", cursor: "pointer" }}>{s.existingLine}</summary>
          <ul style={{ margin: "4px 0 0", paddingLeft: 18, listStyle: "disc", fontSize: "var(--fs-sm)" }}>
            {s.existingLines.map((l) => (
              <li key={l} style={{ marginTop: 2 }}>
                {l}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
