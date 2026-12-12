/**
 * Run page layout: whether the Change preview card gets a right-hand column.
 *
 * Pure, so the rule can be tested without rendering. The page measures its own
 * width (the main area, after the rail and the project panel) and asks this.
 *
 * The left column is the page's existing 760px column, padding included, and
 * is never narrowed. A right column is used only when there is room for it at
 * 380px or more, plus a 20px gutter on the right to match the left column's
 * own padding; otherwise the card stays inline, where PV-1 put it.
 */

/** The run page's existing content column (`maxWidth: 760`, 20px padding each side). */
export const LEFT_COLUMN_WIDTH = 760;
export const RIGHT_COLUMN_MIN = 380;
export const RIGHT_COLUMN_MAX = 560;
/** Space kept to the right of the card, matching the left column's padding. */
export const RIGHT_GUTTER = 20;
/** The page width at which two columns start: 760 + 380 + 20. */
export const TWO_COLUMN_MIN_WIDTH = LEFT_COLUMN_WIDTH + RIGHT_COLUMN_MIN + RIGHT_GUTTER;

export interface PreviewLayout {
  twoColumn: boolean;
  /** The card column's width in px when `twoColumn`, else null. */
  rightWidth: number | null;
}

/**
 * `pageWidth` is the measured width of the run page, or null before the first
 * measurement (rendered as one column, which is also the safe fallback where
 * nothing can measure). `hasCard` is whether the card would render at all: no
 * card, no column.
 */
export function previewLayout(pageWidth: number | null, hasCard: boolean): PreviewLayout {
  if (!hasCard || pageWidth == null || !Number.isFinite(pageWidth) || pageWidth < TWO_COLUMN_MIN_WIDTH) {
    return { twoColumn: false, rightWidth: null };
  }
  const room = Math.floor(pageWidth - LEFT_COLUMN_WIDTH - RIGHT_GUTTER);
  return { twoColumn: true, rightWidth: Math.min(RIGHT_COLUMN_MAX, Math.max(RIGHT_COLUMN_MIN, room)) };
}

export type RunPageSlot = "head" | "suggestions" | "changePreview" | "rest";

/**
 * The page's DOM order, which is the reading order for the keyboard and screen
 * readers: the head (the notes under the info strip and the Activity list),
 * the suggestions, then the Change preview, then everything after it
 * (Explanation first). It is the same in both layouts; only grid placement
 * moves the card to the right.
 */
export const READING_ORDER: readonly RunPageSlot[] = ["head", "suggestions", "changePreview", "rest"];

/**
 * The head's top padding. The card's top margin matches it, so the card's top
 * edge is level with the first thing in the left column under the info strip.
 */
export const HEAD_PADDING_TOP = 20;
/** The card's distance from the top of the scroll area while it is stuck. */
export const STICKY_TOP = 16;

export interface SlotGridStyle {
  gridColumn: number;
  gridRow: string;
  minWidth: 0;
  position?: "sticky";
  top?: number;
  alignSelf?: "start";
  marginTop?: number;
  maxHeight?: string;
  overflowY?: "auto";
}

/** The grid container's style in the two-column layout, else null (normal flow). */
export function gridContainerStyle(layout: PreviewLayout): {
  display: "grid";
  gridTemplateColumns: string;
  gridTemplateRows: string;
  alignItems: "start";
} | null {
  if (!layout.twoColumn || layout.rightWidth == null) return null;
  return {
    display: "grid",
    gridTemplateColumns: `${LEFT_COLUMN_WIDTH}px ${layout.rightWidth}px`,
    // Row 1 is the head (notes and Activity), row 2 the suggestions, row 3
    // (1fr) everything after them. The card spans all three and starts on row
    // 1, level with the head. Because row 3 is the only flexible track, a card
    // taller than the head and suggestions adds space under the left column
    // rather than between its sections.
    gridTemplateRows: "auto auto 1fr",
    alignItems: "start",
  };
}

/**
 * Where each slot sits in the two-column layout, or null in one column. The
 * card is sticky while the left column scrolls, and scrolls on its own when it
 * is taller than the visible area (its header stays pinned: `pinHeader`).
 */
export function slotGridStyle(slot: RunPageSlot, layout: PreviewLayout): SlotGridStyle | null {
  if (!layout.twoColumn) return null;
  switch (slot) {
    case "head":
      return { gridColumn: 1, gridRow: "1", minWidth: 0 };
    case "suggestions":
      return { gridColumn: 1, gridRow: "2", minWidth: 0 };
    case "changePreview":
      return {
        gridColumn: 2,
        gridRow: "1 / 4",
        minWidth: 0,
        position: "sticky",
        top: STICKY_TOP,
        alignSelf: "start",
        marginTop: HEAD_PADDING_TOP,
        maxHeight: "calc(100vh - var(--topbar-h) - 32px)",
        overflowY: "auto",
      };
    case "rest":
      return { gridColumn: 1, gridRow: "3", minWidth: 0 };
  }
}
