import { useEffect, useMemo, useRef, useState } from "react";
import { buildFrameDoc, frameBox, frameDocSize, type FrameTokens } from "@/lib/screenFrame";
import { FRAME_TITLE_AFTER, FRAME_TITLE_BEFORE } from "@/lib/screenMockup";

/**
 * One screen illustration, in a sandboxed frame.
 *
 * THE FRAME IS THE CONTROL. The drawing is model output and is never put into
 * our own page: it reaches the browser only as the `srcDoc` of an iframe whose
 * `sandbox` attribute is EMPTY (no scripts, no same-origin, no forms, no
 * navigation), under a policy that allows no network at all. The document
 * around it is written by `lib/screenFrame.ts`. `screenFrame.guard.test.ts`
 * fails the build if this file ever grants a sandbox permission or gives the
 * frame a URL.
 *
 * The document cannot report its own height (it runs no script), so it is
 * laid out at a fixed size and scaled to the available width. To assistive
 * technology it is one image with a label; its contents are not read out.
 */
export function ScreenFrame({
  bodyHtml,
  tokens,
  side,
  label,
  compact = false,
}: {
  bodyHtml: string;
  tokens: FrameTokens | null;
  side: "before" | "after";
  /** What the image is, e.g. "Illustration of src/pages/Orders.tsx, after the change". */
  label: string;
  /** The narrower, shorter layout used in the right-hand column. The dialog uses the full size. */
  compact?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Only AFTER shows the change marks (A7); BEFORE never carries one.
  const doc = useMemo(() => buildFrameDoc(bodyHtml, tokens, { marks: side === "after" }), [bodyHtml, tokens, side]);
  // A8: laid out narrower in the right-hand column, at full size in the dialog.
  const size = frameDocSize(compact);
  const box = frameBox(width, size.height, size.width);

  return (
    <div ref={ref} style={{ width: "100%" }}>
      <div
        role="img"
        aria-label={label}
        style={{
          width: box.outerWidth,
          height: box.outerHeight,
          overflow: "hidden",
          border: "1px solid var(--c-border)",
          borderRadius: 4,
          background: "var(--c-bg)",
        }}
      >
        <div
          style={{
            width: box.innerWidth,
            height: box.innerHeight,
            transform: `scale(${box.scale})`,
            transformOrigin: "top left",
          }}
        >
          {side === "before" ? (
            <iframe
              sandbox=""
              srcDoc={doc}
              referrerPolicy="no-referrer"
              title={FRAME_TITLE_BEFORE}
              tabIndex={-1}
              style={{ width: box.innerWidth, height: box.innerHeight, border: 0, display: "block" }}
            />
          ) : (
            <iframe
              sandbox=""
              srcDoc={doc}
              referrerPolicy="no-referrer"
              title={FRAME_TITLE_AFTER}
              tabIndex={-1}
              style={{ width: box.innerWidth, height: box.innerHeight, border: 0, display: "block" }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
