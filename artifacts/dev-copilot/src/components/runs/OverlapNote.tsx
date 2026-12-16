import { Link } from "wouter";
import { AlertTriangle } from "lucide-react";
import type { RunOverlap } from "@/services/api";
import {
  OVERLAP_LIMITS,
  OVERLAP_TITLE,
  hasOverlaps,
  overlapFiles,
  overlapIntro,
  overlapItemLabel,
  overlapMeta,
  overlapMoreRuns,
} from "@/lib/runOverlap";

/**
 * "Worth checking": other runs on this repository that change the same
 * files. Amber, never red, and never a gate: nothing on this note disables
 * anything. Renders nothing when the list is empty.
 */
export function OverlapNote({
  overlaps,
  compact = false,
  more = 0,
}: {
  overlaps: RunOverlap[] | null | undefined;
  compact?: boolean;
  /** Further runs the board counted but did not carry. The run page passes none. */
  more?: number;
}) {
  if (!hasOverlaps(overlaps)) return null;
  const rest = overlapMoreRuns(more);
  return (
    <section
      aria-label={OVERLAP_TITLE}
      style={{
        border: "1px solid var(--c-amber)",
        background: "var(--c-amber-bg)",
        borderRadius: 6,
        padding: compact ? "8px 12px" : "10px 14px",
        marginBottom: 12,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <AlertTriangle size={14} aria-hidden style={{ color: "var(--c-amber)", flexShrink: 0 }} />
        <span style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--c-ink)" }}>{OVERLAP_TITLE}</span>
      </div>
      <p style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", margin: "4px 0 0", lineHeight: 1.5 }}>{overlapIntro(overlaps.length + (rest ? more : 0))}</p>
      <ul style={{ listStyle: "none", padding: 0, margin: "8px 0 0", display: "flex", flexDirection: "column", gap: 8 }}>
        {overlaps.map((o) => {
          const files = overlapFiles(o);
          return (
            <li key={o.runId} style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", lineHeight: 1.45 }}>
              <Link href={`/runs/${o.runId}`} style={{ color: "var(--c-ink)", fontWeight: 600, textDecoration: "underline" }}>
                {overlapItemLabel(o)}
              </Link>
              <div style={{ color: "var(--c-ink-3)" }}>{overlapMeta(o)}</div>
              <div style={{ fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", color: "var(--c-ink-2)", marginTop: 2, wordBreak: "break-all" }}>
                {files.paths.join(", ")}
                {files.more && <span style={{ fontFamily: "inherit", color: "var(--c-ink-4)" }}> {files.more}</span>}
              </div>
            </li>
          );
        })}
      </ul>
      {rest && <p style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-3)", margin: "8px 0 0", lineHeight: 1.5 }}>{rest}</p>}
      <p style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-4)", margin: "8px 0 0", lineHeight: 1.5 }}>{OVERLAP_LIMITS}</p>
    </section>
  );
}
