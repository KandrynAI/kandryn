/**
 * A strict CSS colour reader and the WCAG contrast ratio (change preview,
 * screen mockup step).
 *
 * Shared by the server, which computes contrast for a stylesheet change, and
 * the app, which decides whether a value gets a swatch. One reader in one
 * place, so the two can never disagree about what counts as a colour.
 *
 * Deliberately narrow. Accepted: hex (#rgb, #rgba, #rrggbb, #rrggbbaa),
 * rgb()/rgba(), hsl()/hsla() and the CSS named colours. Everything else
 * (var(), color-mix(), oklch(), currentColor, a gradient, anything with a
 * comment or a stray character) is NOT a colour here and is shown as text.
 * A value we cannot read is never guessed at.
 *
 * Pure. Never throws.
 */

export interface Rgba {
  r: number;
  g: number;
  b: number;
  /** 0 to 1. */
  a: number;
}

/** The CSS named colours (CSS Color Module Level 4), lower case. */
const NAMED: Record<string, string> = {
  aliceblue: "f0f8ff", antiquewhite: "faebd7", aqua: "00ffff", aquamarine: "7fffd4", azure: "f0ffff",
  beige: "f5f5dc", bisque: "ffe4c4", black: "000000", blanchedalmond: "ffebcd", blue: "0000ff",
  blueviolet: "8a2be2", brown: "a52a2a", burlywood: "deb887", cadetblue: "5f9ea0", chartreuse: "7fff00",
  chocolate: "d2691e", coral: "ff7f50", cornflowerblue: "6495ed", cornsilk: "fff8dc", crimson: "dc143c",
  cyan: "00ffff", darkblue: "00008b", darkcyan: "008b8b", darkgoldenrod: "b8860b", darkgray: "a9a9a9",
  darkgreen: "006400", darkgrey: "a9a9a9", darkkhaki: "bdb76b", darkmagenta: "8b008b", darkolivegreen: "556b2f",
  darkorange: "ff8c00", darkorchid: "9932cc", darkred: "8b0000", darksalmon: "e9967a", darkseagreen: "8fbc8f",
  darkslateblue: "483d8b", darkslategray: "2f4f4f", darkslategrey: "2f4f4f", darkturquoise: "00ced1",
  darkviolet: "9400d3", deeppink: "ff1493", deepskyblue: "00bfff", dimgray: "696969", dimgrey: "696969",
  dodgerblue: "1e90ff", firebrick: "b22222", floralwhite: "fffaf0", forestgreen: "228b22", fuchsia: "ff00ff",
  gainsboro: "dcdcdc", ghostwhite: "f8f8ff", gold: "ffd700", goldenrod: "daa520", gray: "808080",
  green: "008000", greenyellow: "adff2f", grey: "808080", honeydew: "f0fff0", hotpink: "ff69b4",
  indianred: "cd5c5c", indigo: "4b0082", ivory: "fffff0", khaki: "f0e68c", lavender: "e6e6fa",
  lavenderblush: "fff0f5", lawngreen: "7cfc00", lemonchiffon: "fffacd", lightblue: "add8e6", lightcoral: "f08080",
  lightcyan: "e0ffff", lightgoldenrodyellow: "fafad2", lightgray: "d3d3d3", lightgreen: "90ee90", lightgrey: "d3d3d3",
  lightpink: "ffb6c1", lightsalmon: "ffa07a", lightseagreen: "20b2aa", lightskyblue: "87cefa",
  lightslategray: "778899", lightslategrey: "778899", lightsteelblue: "b0c4de", lightyellow: "ffffe0",
  lime: "00ff00", limegreen: "32cd32", linen: "faf0e6", magenta: "ff00ff", maroon: "800000",
  mediumaquamarine: "66cdaa", mediumblue: "0000cd", mediumorchid: "ba55d3", mediumpurple: "9370db",
  mediumseagreen: "3cb371", mediumslateblue: "7b68ee", mediumspringgreen: "00fa9a", mediumturquoise: "48d1cc",
  mediumvioletred: "c71585", midnightblue: "191970", mintcream: "f5fffa", mistyrose: "ffe4e1", moccasin: "ffe4b5",
  navajowhite: "ffdead", navy: "000080", oldlace: "fdf5e6", olive: "808000", olivedrab: "6b8e23",
  orange: "ffa500", orangered: "ff4500", orchid: "da70d6", palegoldenrod: "eee8aa", palegreen: "98fb98",
  paleturquoise: "afeeee", palevioletred: "db7093", papayawhip: "ffefd5", peachpuff: "ffdab9", peru: "cd853f",
  pink: "ffc0cb", plum: "dda0dd", powderblue: "b0e0e6", purple: "800080", rebeccapurple: "663399",
  red: "ff0000", rosybrown: "bc8f8f", royalblue: "4169e1", saddlebrown: "8b4513", salmon: "fa8072",
  sandybrown: "f4a460", seagreen: "2e8b57", seashell: "fff5ee", sienna: "a0522d", silver: "c0c0c0",
  skyblue: "87ceeb", slateblue: "6a5acd", slategray: "708090", slategrey: "708090", snow: "fffafa",
  springgreen: "00ff7f", steelblue: "4682b4", tan: "d2b48c", teal: "008080", thistle: "d8bfd8",
  tomato: "ff6347", turquoise: "40e0d0", violet: "ee82ee", wheat: "f5deb3", white: "ffffff",
  whitesmoke: "f5f5f5", yellow: "ffff00", yellowgreen: "9acd32",
};

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const NUM = "(\\d+(?:\\.\\d+)?|\\.\\d+)";
const RGB = new RegExp(
  `^rgba?\\(\\s*${NUM}(%?)\\s*[,\\s]\\s*${NUM}(%?)\\s*[,\\s]\\s*${NUM}(%?)\\s*(?:[,/]\\s*${NUM}(%?)\\s*)?\\)$`,
  "i",
);
const HSL = new RegExp(
  `^hsla?\\(\\s*${NUM}(?:deg)?\\s*[,\\s]\\s*${NUM}%\\s*[,\\s]\\s*${NUM}%\\s*(?:[,/]\\s*${NUM}(%?)\\s*)?\\)$`,
  "i",
);
/** Longer than any colour this reader accepts; refused before any regex runs. */
const MAX_LENGTH = 64;

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function alphaOf(raw: string | undefined, pct: string | undefined): number {
  if (raw === undefined) return 1;
  const n = Number(raw);
  return clamp(pct ? n / 100 : n, 0, 1);
}

function fromHex(hex: string): Rgba {
  const h =
    hex.length <= 4
      ? hex
          .split("")
          .map((c) => c + c)
          .join("")
      : hex;
  const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a };
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 100) / 100;
  const lig = clamp(l, 0, 100) / 100;
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  const [r, g, b] =
    hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x] : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/** Read a colour, or null when the value is not one of the accepted forms. */
export function parseCssColor(value: unknown): Rgba | null {
  try {
    if (typeof value !== "string") return null;
    const v = value.trim();
    if (v === "" || v.length > MAX_LENGTH) return null;
    const lower = v.toLowerCase();

    if (lower === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
    const named = NAMED[lower];
    if (named) return fromHex(named);

    if (HEX.test(v)) return fromHex(v.slice(1));

    const rgb = RGB.exec(v);
    if (rgb) {
      const ch = (n: string, pct: string) => clamp(pct ? (Number(n) / 100) * 255 : Number(n), 0, 255);
      return {
        r: Math.round(ch(rgb[1], rgb[2])),
        g: Math.round(ch(rgb[3], rgb[4])),
        b: Math.round(ch(rgb[5], rgb[6])),
        a: alphaOf(rgb[7], rgb[8]),
      };
    }

    const hsl = HSL.exec(v);
    if (hsl) {
      const [r, g, b] = hslToRgb(Number(hsl[1]), Number(hsl[2]), Number(hsl[3]));
      return { r, g, b, a: alphaOf(hsl[4], hsl[5]) };
    }
    return null;
  } catch {
    return null;
  }
}

/** True when the value is a colour this reader accepts, so it may get a swatch. */
export function isPlainColor(value: unknown): value is string {
  return parseCssColor(value) !== null;
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(c: Rgba): number {
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

/**
 * The WCAG 2 contrast ratio between two colours, to two decimals, or null.
 *
 * Null whenever either value is not a plain colour or is not fully opaque: a
 * translucent colour's contrast depends on what is behind it, which a
 * stylesheet alone does not say, so no number is better than a wrong one.
 */
export function contrastRatio(foreground: unknown, background: unknown): number | null {
  const fg = parseCssColor(foreground);
  const bg = parseCssColor(background);
  if (!fg || !bg || fg.a < 1 || bg.a < 1) return null;
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  return Math.round(ratio * 100) / 100;
}

/** WCAG AA for normal text. */
export const AA_NORMAL_TEXT = 4.5;
