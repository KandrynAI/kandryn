import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildFrameDoc,
  frameBox,
  settledOutlinePx,
  thumbnailBox,
  THUMB_FADE_HEIGHT,
  type FrameTokens,
} from "@/lib/screenFrame";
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
 * Every drawing is laid out at 1024 wide and `docHeight` tall (the drawing's
 * own height hint), then scaled to the width available. Only OUR wrapper is
 * measured, never the framed document, which runs no script and does not
 * scroll. To assistive technology it is one image with a label; its contents
 * are not read out.
 *
 * `thumbnail`: the column's preview. Capped in height, the bottom cut off
 * under a fade drawn by our page, and covered by one button that opens the
 * large view. The frame itself takes no pointer or keyboard focus.
 */
export function ScreenFrame({
  beforeHtml,
  afterHtml,
  tokens,
  side,
  label,
  docHeight,
  thumbnail = false,
  onOpen,
  openLabel,
}: {
  /**
   * The states this frame holds. Both are loaded and stacked in the same
   * place; `side` says which one is visible, so flipping is instant and
   * shows exactly what moved. Pass null for a state the frame never shows.
   */
  beforeHtml: string | null;
  afterHtml: string | null;
  tokens: FrameTokens | null;
  /** The state shown. */
  side: "before" | "after";
  /** What the image is, e.g. "Illustration of src/pages/Orders.tsx, after the change". */
  label: string;
  /** The height the drawing is laid out at, from `frameDocHeight`. */
  docHeight: number;
  thumbnail?: boolean;
  /** Thumbnail only: the whole thumbnail is a button that calls this. */
  onOpen?: () => void;
  /** The button's accessible name. */
  openLabel?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  const [outlinePx, setOutlinePx] = useState<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      setWidth(el.clientWidth);
      setOutlinePx((current) => settledOutlinePx(current, el.clientWidth));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const box = thumbnail ? thumbnailBox(width, docHeight) : { ...frameBox(width, docHeight), cut: false };
  // The outline is widened by the inverse of the scale so it reads as about
  // 2px on screen. It is fixed at the first measurement and AFTER is not
  // loaded before it, so AFTER's document is written once and never rewritten.
  // Only AFTER shows the change marks (A7); BEFORE never carries one.
  const beforeDoc = useMemo(() => (beforeHtml === null ? null : buildFrameDoc(beforeHtml, tokens, { marks: false })), [beforeHtml, tokens]);
  const afterDoc = useMemo(
    () => (afterHtml === null || outlinePx === null ? null : buildFrameDoc(afterHtml, tokens, { marks: true, outlinePx })),
    [afterHtml, tokens, outlinePx],
  );
  // The hidden state is out of sight and out of the accessibility tree.
  const frameStyle = (shown: boolean) => ({
    position: "absolute" as const,
    top: 0,
    left: 0,
    width: box.innerWidth,
    height: box.innerHeight,
    border: 0,
    display: "block",
    visibility: shown ? ("visible" as const) : ("hidden" as const),
    pointerEvents: thumbnail || !shown ? ("none" as const) : undefined,
  });

  return (
    <div ref={ref} style={{ width: "100%" }}>
      <div
        style={{
          position: "relative",
          width: box.outerWidth,
          height: box.outerHeight,
          overflow: "hidden",
          border: "1px solid var(--c-border)",
          borderRadius: 4,
          background: "var(--c-bg)",
        }}
      >
        <div role="img" aria-label={label} style={{ width: box.outerWidth, height: box.outerHeight, overflow: "hidden" }}>
          <div
            style={{
              position: "relative",
              width: box.innerWidth,
              height: box.innerHeight,
              transform: `scale(${box.scale})`,
              transformOrigin: "top left",
            }}
          >
            {beforeDoc !== null && (
              <iframe
                sandbox=""
                srcDoc={beforeDoc}
                referrerPolicy="no-referrer"
                title={FRAME_TITLE_BEFORE}
                tabIndex={-1}
                style={frameStyle(side === "before")}
              />
            )}
            {afterDoc !== null && (
              <iframe
                sandbox=""
                srcDoc={afterDoc}
                referrerPolicy="no-referrer"
                title={FRAME_TITLE_AFTER}
                tabIndex={-1}
                style={frameStyle(side === "after")}
              />
            )}
          </div>
        </div>
        {box.cut && (
          <div
            aria-hidden
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height: THUMB_FADE_HEIGHT,
              background: "linear-gradient(to bottom, transparent, var(--c-bg))",
              pointerEvents: "none",
            }}
          />
        )}
        {thumbnail && onOpen && (
          <button
            type="button"
            aria-label={openLabel}
            title={openLabel}
            onClick={onOpen}
            className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", background: "transparent", border: 0, cursor: "zoom-in", padding: 0 }}
          />
        )}
      </div>
    </div>
  );
}
