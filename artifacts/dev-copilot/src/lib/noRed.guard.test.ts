/**
 * The app uses no red. Failures, cautions and destructive actions are amber
 * (--c-amber / --c-amber-bg) or neutral, and status always carries a word as
 * well as a colour. This guard reads every stylesheet and source file in the
 * app as text and fails on anything that would paint red:
 *
 *   - a red token (--c-red, --accent-red, --color-danger) or a Tailwind red
 *     or rose utility class;
 *   - a hex, rgb() or HSL value whose hue is red (under 15 or from 340 degrees)
 *     and whose saturation is high enough to read as a colour;
 *   - a red CSS colour keyword written as a value.
 *
 * The --destructive role keeps its shadcn name and holds the amber value, so
 * it is checked by value like any other HSL token. Colours a customer's own
 * repository uses are data (the UI style swatches, the mockup frame head),
 * never literals in this source, so nothing here needs an exception.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx|ts|css)$/.test(name) && !name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

const files = walk(SRC).map((p) => ({ path: relative(SRC, p), text: readFileSync(p, "utf8") }));

/** Strip comments so prose about red ("never red") is not a hit. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}

/** Hue in degrees, saturation and lightness 0..1, from 0..255 channels. */
function hsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  h *= 60;
  return { h, s, l };
}

function isRedHsl(h: number, s: number, l: number): boolean {
  return (h < 15 || h >= 340) && s >= 0.3 && l > 0.08 && l < 0.99;
}

function hexIsRed(hex: string): boolean {
  let x = hex.slice(1);
  if (x.length === 3 || x.length === 4) x = x.slice(0, 3).split("").map((c) => c + c).join("");
  if (x.length !== 6 && x.length !== 8) return false;
  const { h, s, l } = hsl(parseInt(x.slice(0, 2), 16), parseInt(x.slice(2, 4), 16), parseInt(x.slice(4, 6), 16));
  return isRedHsl(h, s, l);
}

const TOKEN = /--c-red\b|--accent-red\b|--color-danger\b|--danger\b/;
const TAILWIND = /\b(?:text|bg|border|ring|ring-offset|fill|stroke|from|to|via|outline|decoration|divide|shadow|accent|caret|placeholder)-(?:red|rose)-\d{2,3}\b/;
const KEYWORD = /["'`:\s](?:red|darkred|crimson|firebrick|tomato|indianred)["'`;\s]/i;
const HEX = /#[0-9a-fA-F]{3,8}\b/g;
const RGB = /rgba?\(\s*(\d{1,3})\s*,?\s*(\d{1,3})\s*,?\s*(\d{1,3})/g;
const HSL_FN = /hsla?\(\s*(\d{1,3}(?:\.\d+)?)(?:deg)?\s*,?\s*(\d{1,3}(?:\.\d+)?)%\s*,?\s*(\d{1,3}(?:\.\d+)?)%/g;
const HSL_TOKEN = /^\s*--[\w-]+:\s*(\d{1,3}(?:\.\d+)?)\s+(\d{1,3}(?:\.\d+)?)%\s+(\d{1,3}(?:\.\d+)?)%/gm;

function redsIn(text: string): string[] {
  const src = code(text);
  const hits: string[] = [];
  for (const re of [TOKEN, TAILWIND, KEYWORD]) {
    const m = src.match(re);
    if (m) hits.push(m[0].trim());
  }
  for (const m of src.matchAll(HEX)) if (hexIsRed(m[0])) hits.push(m[0]);
  for (const m of src.matchAll(RGB)) {
    const { h, s, l } = hsl(Number(m[1]), Number(m[2]), Number(m[3]));
    if (isRedHsl(h, s, l)) hits.push(m[0]);
  }
  for (const re of [HSL_FN, HSL_TOKEN]) {
    for (const m of src.matchAll(re)) {
      if (isRedHsl(Number(m[1]), Number(m[2]) / 100, Number(m[3]) / 100)) hits.push(m[0].trim());
    }
  }
  return hits;
}

test("the detector finds red in every form it guards against", () => {
  assert.deepEqual(redsIn('a { color: var(--c-red); }').length > 0, true);
  assert.deepEqual(redsIn('className="text-red-700"').length > 0, true);
  assert.deepEqual(redsIn('className="bg-rose-50"').length > 0, true);
  assert.deepEqual(redsIn('const x = "#dc2626";').length > 0, true);
  assert.deepEqual(redsIn('const x = "#fee2e2";').length > 0, true);
  assert.deepEqual(redsIn('const x = "#e11d48";').length > 0, true);
  assert.deepEqual(redsIn('const x = "rgb(220, 38, 38)";').length > 0, true);
  assert.deepEqual(redsIn("  --destructive: 6 63% 46%;").length > 0, true);
  assert.deepEqual(redsIn('style={{ color: "red" }}').length > 0, true);
});

test("the detector leaves amber, neutral and prose alone", () => {
  assert.deepEqual(redsIn('a { color: var(--c-amber); background: var(--c-amber-bg); }'), []);
  assert.deepEqual(redsIn('const x = "#92500a"; const y = "#fffbeb"; const z = "#d97706";'), []);
  assert.deepEqual(redsIn('const x = "#141618"; const y = "#f7f8f9"; const z = "#f97316";'), []);
  assert.deepEqual(redsIn("  --destructive: 31 87% 31%;"), []);
  assert.deepEqual(redsIn("// amber, never red\nconst a = 1;"), []);
  assert.deepEqual(redsIn("/* a failure is amber, not red */"), []);
});

test("no stylesheet or source file in the app uses red", () => {
  const offenders = files
    .map((f) => ({ path: f.path, hits: redsIn(f.text) }))
    .filter((f) => f.hits.length > 0)
    .map((f) => `${f.path}: ${[...new Set(f.hits)].join(", ")}`);
  assert.deepEqual(offenders, [], `red in use:\n${offenders.join("\n")}`);
});
