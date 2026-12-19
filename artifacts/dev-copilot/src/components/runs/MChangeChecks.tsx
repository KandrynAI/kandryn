import type { MChangeView } from "@/services/api";
import { mBlocks } from "@/lib/mRunView";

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
 * The M blocks for the suggestion on screen (M-3a): routines changed under the
 * owned-package rule, what the change needs that Kandryn did not make, and
 * the checks only a person can do. Amber, never red; every line is the
 * server's. Renders nothing for any other language.
 */
export function MChangeChecks({ view, shownElsewhere = [] }: { view: MChangeView | null | undefined; shownElsewhere?: readonly string[] }) {
  const blocks = mBlocks(view, shownElsewhere);
  if (blocks.length === 0) return null;
  return (
    <div data-testid="m-change-checks">
      {blocks.map((b) => (
        <div key={b.key} style={box} data-testid={`m-${b.key}`}>
          {b.heading && <div style={{ fontWeight: 600, color: "var(--c-amber)", marginBottom: 6 }}>{b.heading}</div>}
          {b.intro && <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", marginBottom: 6 }}>{b.intro}</div>}
          <ul style={{ margin: 0, paddingLeft: b.heading ? 18 : 0, listStyle: b.heading ? "disc" : "none" }}>
            {b.lines.map((l) => (
              <li key={l} style={{ marginTop: 2 }}>
                {l}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
