/**
 * The screen mockup's frame document (change preview, screen mockup step).
 *
 * The drawing is model output, so it is untrusted. It is shown ONLY inside
 * `<iframe sandbox="">` with the document passed through `srcDoc`: no
 * scripts, no same-origin access, no forms, no navigation. This file writes
 * the document around it. We write the head; the model's markup goes in the
 * body and nowhere else.
 *
 * The head carries exactly three things: a charset, the content security
 * policy below, and one style block built here from the project's own UI
 * style profile (its light-scheme tokens, its font family first in a system
 * stack, and a neutral placeholder for images). Nothing in it refers to
 * Kandryn's own `--c-*` tokens: the frame shows the customer's design, never
 * ours.
 *
 * Pure, in its own file because a `.tsx` cannot be tested here.
 */

import { clampHeightHint } from '../../../../shared/types/changePreview.ts';

/** No network, no scripts, no fonts; inline styles and data: images only. */
export const FRAME_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'";

/**
 * The ONE width every drawing is laid out at, in the column and in the large
 * view alike, so Before and After always wrap the same way. The column scales
 * it down; it is never laid out narrower.
 */
export const FRAME_DOC_WIDTH = 1024;
/** The height used when a drawing carries no height hint (every drawing stored before the hint existed). */
export const FRAME_DOC_HEIGHT = 720;
/** The column's thumbnail is never taller than this on screen; the rest is cut off under a fade. */
export const THUMB_MAX_HEIGHT = 320;
/** How tall the fade over a cut-off thumbnail is, drawn by our page, never inside the frame. */
export const THUMB_FADE_HEIGHT = 40;
/** The Changed outline's width as it should read on screen, at any scale. */
export const MARK_OUTLINE_PX = 2;
/** Side by side is offered only when both frames would be shown at least this large. */
export const SIDE_BY_SIDE_MIN_SCALE = 0.6;
/** The gap between the two frames side by side. */
export const SIDE_BY_SIDE_GAP = 16;
/**
 * Room kept free at the top of every drawing, Before and After alike, so a
 * Changed label set above an element at the very top of the page still has
 * somewhere to go. The frame cannot measure its own content (it runs no
 * script), so the room is reserved rather than detected.
 */
export const MARK_LABEL_ROOM = 28;

export const SYSTEM_FONT_STACK = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

export interface FrameToken {
  name: string;
  value: string;
  scope?: string;
}

export interface FrameTokens {
  colors?: FrameToken[];
  typography?: FrameToken[];
  radius?: FrameToken[];
  spacing?: FrameToken[];
  shadows?: FrameToken[];
  other?: FrameToken[];
}

const TOKEN_NAME = /^--[A-Za-z0-9_-]{1,80}$/;
/**
 * A value that cannot leave its declaration or its style block: no braces,
 * no semicolon, no angle bracket (so no `</style>`), no backslash escape, no
 * at-rule, no url(), no expression().
 */
const UNSAFE_VALUE = /[{};<>\\@]|url\s*\(|expression\s*\(/i;
const FAMILY_NAME = /^[A-Za-z0-9 _-]{1,40}$/;
const GENERIC_FAMILIES = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'inherit', 'initial']);

function isDark(t: FrameToken): boolean {
  return /dark/i.test(t.scope ?? '');
}

function allTokens(tokens: FrameTokens | null | undefined): FrameToken[] {
  if (!tokens) return [];
  return [
    ...(tokens.colors ?? []),
    ...(tokens.typography ?? []),
    ...(tokens.radius ?? []),
    ...(tokens.spacing ?? []),
    ...(tokens.shadows ?? []),
    ...(tokens.other ?? []),
  ];
}

/** `:root { --name: value; ... }` from the profile's light values. Unsafe entries are left out. */
export function rootTokenBlock(tokens: FrameTokens | null | undefined): string {
  const seen = new Set<string>();
  const decls: string[] = [];
  for (const t of allTokens(tokens).filter((x) => !isDark(x))) {
    if (typeof t?.name !== 'string' || typeof t.value !== 'string') continue;
    const value = t.value.trim();
    if (!TOKEN_NAME.test(t.name) || seen.has(t.name)) continue;
    if (!value || value.length > 120 || UNSAFE_VALUE.test(value)) continue;
    seen.add(t.name);
    decls.push(`${t.name}:${value}`);
  }
  return decls.length > 0 ? `:root{${decls.join(';')}}` : '';
}

/** The profile's first font family name, when one is a plain name. */
export function profileFontFamily(tokens: FrameTokens | null | undefined): string | null {
  for (const t of tokens?.typography ?? []) {
    if (typeof t?.name !== 'string' || typeof t.value !== 'string') continue;
    if (!(t.name === 'font-family' || /^--font-(sans|body|base|family|default)/i.test(t.name))) continue;
    const first = t.value.split(',')[0]?.trim().replace(/^["']|["']$/g, '') ?? '';
    if (FAMILY_NAME.test(first) && !GENERIC_FAMILIES.has(first.toLowerCase())) return first;
  }
  return null;
}

/** A7: the attribute the drawing marks a changed element with. */
export const CHANGED_ATTR = 'data-changed';
/**
 * A7: how a marked element is shown in AFTER: a dashed outline and a small
 * "Changed" label, both in the platform's highlight colours (a neutral
 * accent, never the project's palette and never ours). Written here, never by
 * the drawing. Never added to BEFORE, which carries no marks.
 *
 * The label sits ABOVE the element, outside its box, positioned absolutely so
 * it takes no space: After lays out exactly like Before, and the label never
 * covers the element's own text. `outlinePx` is the outline's width in the
 * frame's own pixels; the caller scales it up by the inverse of the frame's
 * scale (`markOutlinePx`) so it reads as about 2px on screen in a thumbnail.
 */
export function changedMarkStyle(outlinePx: number = MARK_OUTLINE_PX): string {
  const w = Number.isFinite(outlinePx) && outlinePx >= MARK_OUTLINE_PX ? Math.round(outlinePx) : MARK_OUTLINE_PX;
  return (
    `[${CHANGED_ATTR}]{outline:${w}px dashed Highlight;outline-offset:2px;position:relative}` +
    `[${CHANGED_ATTR}]::before{content:"Changed";position:absolute;left:0;bottom:calc(100% + ${w + 4}px);` +
    'width:max-content;padding:0 4px;pointer-events:none;' +
    'font:600 11px/1.5 system-ui,sans-serif;color:HighlightText;background:Highlight;border-radius:2px}'
  );
}

/** The rule at the default width, kept for readers that quote it. */
export const CHANGED_MARK_STYLE = changedMarkStyle();

/** The outline width, in frame pixels, that reads as about 2px at this scale. Whole pixels, so the document changes only when the rounding does. */
export function markOutlinePx(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return MARK_OUTLINE_PX;
  return Math.max(MARK_OUTLINE_PX, Math.round(MARK_OUTLINE_PX / scale));
}

/**
 * The outline width a frame's AFTER document is built with, fixed at the
 * frame's first measurement and kept for its life. Null until the wrapper has
 * been measured, and the AFTER frame is not loaded until then, so its
 * document is written once, exactly like BEFORE's. Rebuilding it whenever a
 * re-measurement moved the rounding rewrote the frame after it had loaded,
 * and run 50's After then showed blank where Before, never rewritten, drew.
 */
export function settledOutlinePx(current: number | null, measuredWidth: number | null): number | null {
  if (current !== null) return current;
  if (measuredWidth === null || !Number.isFinite(measuredWidth) || measuredWidth <= 0) return null;
  return markOutlinePx(frameBox(measuredWidth).scale);
}

export interface FrameOptions {
  /** AFTER: style the change marks. BEFORE never does. */
  marks?: boolean;
  /** The outline width in frame pixels (`markOutlinePx`). Default 2. */
  outlinePx?: number;
}

/** The one style block we write. System colours only, so no colour literal and no `--c-*`. */
export function frameStyle(tokens: FrameTokens | null | undefined, opts: FrameOptions = {}): string {
  const family = profileFontFamily(tokens);
  const stack = family ? `"${family}", ${SYSTEM_FONT_STACK}` : SYSTEM_FONT_STACK;
  return [
    rootTokenBlock(tokens),
    ':root{color-scheme:light}',
    // The frame never scrolls: its height is set from the drawing's hint.
    'html,body{margin:0;padding:0;overflow:hidden}',
    `body{font-family:${stack};font-size:14px;line-height:1.45;background:Canvas;color:CanvasText;padding:${MARK_LABEL_ROOM}px 16px 16px;box-sizing:border-box}`,
    'img,svg,picture,video,canvas{display:inline-block;min-width:16px;min-height:16px;background:transparent;outline:1px dashed GrayText}',
    opts.marks ? changedMarkStyle(opts.outlinePx) : '',
  ]
    .filter(Boolean)
    .join('');
}

/** The head, exactly: charset, policy, one style block. */
export function buildFrameHead(tokens: FrameTokens | null | undefined, opts: FrameOptions = {}): string {
  return (
    '<meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}">` +
    `<style>${frameStyle(tokens, opts)}</style>`
  );
}

/** The whole document. The model's markup is the body and nothing else. */
export function buildFrameDoc(bodyHtml: string, tokens: FrameTokens | null | undefined, opts: FrameOptions = {}): string {
  return `<!doctype html><html><head>${buildFrameHead(tokens, opts)}</head><body>${bodyHtml}</body></html>`;
}

export interface FrameBox {
  scale: number;
  /** The box the scaled frame occupies on our page. */
  outerWidth: number;
  outerHeight: number;
  /** The frame's own size, before the transform. */
  innerWidth: number;
  innerHeight: number;
}

/**
 * Fit the fixed-size document into `containerWidth`. The document cannot
 * report its own height (it runs no script), so the frame has a fixed height
 * and is scaled with a transform on a wrapper.
 */
export function frameBox(
  containerWidth: number | null | undefined,
  docHeight: number = FRAME_DOC_HEIGHT,
  docWidth: number = FRAME_DOC_WIDTH,
): FrameBox {
  const width = Number.isFinite(containerWidth) && (containerWidth as number) > 0 ? (containerWidth as number) : docWidth;
  const scale = Math.min(1, Math.max(0.1, width / docWidth));
  return {
    scale,
    outerWidth: Math.round(docWidth * scale),
    outerHeight: Math.round(docHeight * scale),
    innerWidth: docWidth,
    innerHeight: docHeight,
  };
}

/**
 * The height a screen's frames are laid out at: the larger of the two states'
 * hints, used for both so nothing jumps when flipping. A hint that is
 * missing or invalid is ignored; with none at all, the old default.
 */
export function frameDocHeight(...hints: unknown[]): number {
  const usable = hints.map(clampHeightHint).filter((h): h is number => h !== null);
  return usable.length > 0 ? Math.max(...usable) : FRAME_DOC_HEIGHT;
}

export interface ThumbnailBox extends FrameBox {
  /** The drawing is taller than the cap, so the bottom is cut off under a fade. */
  cut: boolean;
}

/** The column's thumbnail: the 1024 layout scaled to the column, at most THUMB_MAX_HEIGHT tall on screen. */
export function thumbnailBox(containerWidth: number | null | undefined, docHeight: number = FRAME_DOC_HEIGHT): ThumbnailBox {
  const box = frameBox(containerWidth, docHeight);
  const cut = box.outerHeight > THUMB_MAX_HEIGHT;
  return { ...box, outerHeight: Math.min(box.outerHeight, THUMB_MAX_HEIGHT), cut };
}

/** The scale each frame would have side by side in a body this wide. */
export function sideBySideScale(bodyWidth: number | null | undefined): number {
  if (!Number.isFinite(bodyWidth) || (bodyWidth as number) <= 0) return 0;
  return Math.min(1, ((bodyWidth as number) - SIDE_BY_SIDE_GAP) / 2 / FRAME_DOC_WIDTH);
}

/** Side by side is offered only when both frames fit at SIDE_BY_SIDE_MIN_SCALE or larger. */
export function canSideBySide(bodyWidth: number | null | undefined): boolean {
  return sideBySideScale(bodyWidth) >= SIDE_BY_SIDE_MIN_SCALE;
}

/** The narrowest dialog body that offers side by side: 2 x 1024 x 0.6 + the gap. */
export const SIDE_BY_SIDE_MIN_WIDTH = Math.ceil(2 * FRAME_DOC_WIDTH * SIDE_BY_SIDE_MIN_SCALE + SIDE_BY_SIDE_GAP);
