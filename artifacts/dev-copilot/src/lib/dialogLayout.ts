/**
 * A6: a dialog whose content can be taller than the window keeps its title
 * and its close button in view. The dialog box itself never scrolls (the
 * close button is positioned against it); only the body under the header
 * does. Shared by the behavior table's and the screen mockup's "Open larger"
 * dialogs. Pure style objects, so the rule can be tested.
 */
export const SCROLLING_DIALOG_CONTENT = {
  maxHeight: "90vh",
  display: "flex",
  flexDirection: "column",
  overflow: "hidden",
} as const;

/** The part under the header: it scrolls, and may shrink below its content's height. */
export const SCROLLING_DIALOG_BODY = {
  flex: "1 1 auto",
  minHeight: 0,
  overflowY: "auto",
} as const;

/**
 * The screen mockup's large view: most of the window (95% wide, 90% tall),
 * the header fixed and only the body scrolling. The shadcn dialog's own
 * `max-w-lg` is overridden by the inline width.
 */
export const LARGE_VIEW_DIALOG_CONTENT = {
  ...SCROLLING_DIALOG_CONTENT,
  width: "95vw",
  maxWidth: "95vw",
  height: "90vh",
} as const;
