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

/** No network, no scripts, no fonts; inline styles and data: images only. */
export const FRAME_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'";

/** The size the drawing is laid out at in the dialog, before it is scaled to fit. */
export const FRAME_DOC_WIDTH = 1024;
/**
 * A8: the width the drawing is laid out at in the right-hand column. At the
 * column's minimum (380px, about 330px of frame after the card's padding and
 * indent) 1024 scaled a page to 0.32, so an 18px heading read at 6px. At 540
 * the scale there is 0.61 and the same heading reads at 11px; at the
 * column's maximum (560px) the frame is shown at about 0.95 of full size.
 */
export const FRAME_DOC_WIDTH_COMPACT = 540;
/** The full height, used in the larger dialog. */
export const FRAME_DOC_HEIGHT = 720;
/**
 * The height in the right-hand column. A sandboxed document runs no script
 * and cannot report how tall its drawing is, so this is a fixed, shorter
 * window rather than a measurement: most drawings are a card or a form, and
 * at 720 they left the frame mostly empty. Anything taller scrolls inside the
 * frame, and "Open larger" shows the full height.
 */
export const FRAME_DOC_HEIGHT_COMPACT = 480;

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
 * "Changed" caption, both in the platform's highlight colours (a neutral
 * accent, never the project's palette and never ours). Written here, never by
 * the drawing. Never added to BEFORE, which carries no marks.
 */
export const CHANGED_MARK_STYLE =
  `[${CHANGED_ATTR}]{outline:2px dashed Highlight;outline-offset:2px}` +
  `[${CHANGED_ATTR}]::before{content:"Changed";display:block;width:max-content;margin:0 0 2px;padding:0 4px;` +
  'font:600 11px/1.5 system-ui,sans-serif;color:HighlightText;background:Highlight;border-radius:2px}';

/** The one style block we write. System colours only, so no colour literal and no `--c-*`. */
export function frameStyle(tokens: FrameTokens | null | undefined, opts: { marks?: boolean } = {}): string {
  const family = profileFontFamily(tokens);
  const stack = family ? `"${family}", ${SYSTEM_FONT_STACK}` : SYSTEM_FONT_STACK;
  return [
    rootTokenBlock(tokens),
    ':root{color-scheme:light}',
    `html,body{margin:0;padding:0}`,
    `body{font-family:${stack};font-size:14px;line-height:1.45;background:Canvas;color:CanvasText;padding:16px;box-sizing:border-box}`,
    'img,svg,picture,video,canvas{display:inline-block;min-width:16px;min-height:16px;background:transparent;outline:1px dashed GrayText}',
    opts.marks ? CHANGED_MARK_STYLE : '',
  ]
    .filter(Boolean)
    .join('');
}

/** The head, exactly: charset, policy, one style block. */
export function buildFrameHead(tokens: FrameTokens | null | undefined, opts: { marks?: boolean } = {}): string {
  return (
    '<meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}">` +
    `<style>${frameStyle(tokens, opts)}</style>`
  );
}

/** The whole document. The model's markup is the body and nothing else. */
export function buildFrameDoc(bodyHtml: string, tokens: FrameTokens | null | undefined, opts: { marks?: boolean } = {}): string {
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

/** A8: the layout size of one frame: narrower and shorter in the column, full size in the dialog. */
export function frameDocSize(compact: boolean): { width: number; height: number } {
  return compact
    ? { width: FRAME_DOC_WIDTH_COMPACT, height: FRAME_DOC_HEIGHT_COMPACT }
    : { width: FRAME_DOC_WIDTH, height: FRAME_DOC_HEIGHT };
}
