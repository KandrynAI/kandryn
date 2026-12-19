import type { MPackageRef } from "../../../../../shared/types/mPackages";
import { packageLinesView, packagesUnavailable, strayView, type ServedPackages } from "@/lib/mPackagesView";

const amberBox = {
  marginTop: 12,
  border: "1px solid var(--c-amber)",
  background: "var(--c-amber-bg)",
  color: "var(--c-ink)",
  padding: "10px 14px",
  borderRadius: 4,
  fontSize: "var(--fs-sm)",
} as const;

/**
 * Which VistA packages an M run touches (M-3d), worked out by the server from
 * the routine index. Names are the customer's, drawn as text; a package the
 * change touches that the project does not own is amber, nothing else (M-3f). Renders nothing for any other language or
 * where M generation is off.
 */
export function PackagesTouched({ packages }: { packages: ServedPackages | null | undefined }) {
  const unavailable = packagesUnavailable(packages);
  if (unavailable) {
    return (
      <div style={amberBox} data-testid="m-packages-unavailable">
        {unavailable.sentence}
        <div style={{ marginTop: 4, color: "var(--c-ink-2)" }}>{unavailable.action}</div>
      </div>
    );
  }
  const lines = packageLinesView(packages);
  if (lines.length === 0) return null;
  return (
    <div data-testid="m-packages" style={{ marginTop: 12, marginBottom: 12, fontSize: "var(--fs-sm)", color: "var(--c-ink-2)", lineHeight: 1.6 }}>
      {lines.map((l) => (
        <div key={l.key} data-testid={`m-packages-${l.key.toLowerCase().replace(/\s+/g, "-")}`}>
          <span style={{ fontWeight: 600, color: "var(--c-ink)" }}>{l.heading}: </span>
          {l.items.length === 0
            ? "None named"
            : l.items.map((i, n) => (
                <span key={`${i.text}-${n}`}>
                  {n > 0 && ", "}
                  <span style={i.amber ? { color: "var(--c-amber)", fontWeight: 600 } : undefined}>{i.text}</span>
                </span>
              ))}
          {l.more && <span>, {l.more}</span>}
        </div>
      ))}
    </div>
  );
}

/** One amber sentence on a candidate that changed a package the plan did not name. */
export function PackageStray({
  strays,
  copy,
}: {
  strays: MPackageRef[] | null | undefined;
  copy: { sentence: string; action: string } | null | undefined;
}) {
  const v = strayView(strays, copy);
  if (!v) return null;
  return (
    <div style={amberBox} data-testid="m-package-stray">
      {v.sentence} {v.packages}.
      <div style={{ marginTop: 4, color: "var(--c-ink-2)" }}>{v.action}</div>
    </div>
  );
}
