/**
 * The screen mockup is model output and therefore untrusted. It may reach the
 * browser ONLY as the srcDoc of an iframe whose sandbox attribute is empty.
 * This guard fails the build when any frame in the app grants a sandbox
 * permission, loads a src, or when the Screens components put markup into
 * our own page another way. A `.tsx` cannot be imported by this runner, so
 * the source is read as text.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, "..", "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx|ts)$/.test(name) && !name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

const files = walk(SRC).map((p) => ({ path: relative(SRC, p), text: readFileSync(p, "utf8") }));
/** Markup is rendered only from .tsx; a .ts file may mention a frame in prose. */
const components = files.filter((f) => f.path.endsWith(".tsx"));

/** Every `<iframe ... >` opening tag, attributes included. */
function iframeTags(text: string): string[] {
  return [...text.matchAll(/<iframe\b[\s\S]*?>/g)].map((m) => m[0]);
}

test("no file grants a sandbox permission that lets a frame run or reach us", () => {
  for (const f of files) {
    assert.doesNotMatch(f.text, /allow-scripts/, `${f.path} grants allow-scripts`);
    assert.doesNotMatch(f.text, /allow-same-origin/, `${f.path} grants allow-same-origin`);
  }
});

test("every iframe in the app is sandbox=\"\" with its content in srcDoc and no src", () => {
  let count = 0;
  for (const f of components) {
    for (const tag of iframeTags(f.text)) {
      count += 1;
      assert.match(tag, /\ssandbox=""/, `${f.path}: an iframe without an empty sandbox`);
      assert.match(tag, /\ssrcDoc=\{/, `${f.path}: an iframe without srcDoc`);
      assert.doesNotMatch(tag, /\ssrc=/, `${f.path}: an iframe with a src`);
      assert.match(tag, /\sreferrerPolicy="no-referrer"/, `${f.path}: an iframe without no-referrer`);
    }
  }
  assert.ok(count >= 2, "the screen frame's iframes were not found, so this guard is checking nothing");
});

test("the only iframes are the screen frame's", () => {
  const withFrames = components.filter((f) => iframeTags(f.text).length > 0).map((f) => f.path);
  assert.deepEqual(withFrames, [join("components", "runs", "ScreenFrame.tsx")]);
});

test("the Screens components never put markup into our own page", () => {
  for (const name of ["ScreenFrame.tsx", "ScreensDetail.tsx", "ChangePreviewCard.tsx"]) {
    const text = readFileSync(join(here, name), "utf8");
    assert.doesNotMatch(text, /dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write/, name);
  }
});
