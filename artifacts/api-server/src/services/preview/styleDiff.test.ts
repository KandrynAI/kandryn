import { test } from "node:test";
import assert from "node:assert/strict";
import { computeFileDiff } from "../diffService.js";
import { rebuildBefore } from "./sources.js";
import {
  buildStyleChanges,
  diffStylesheet,
  resolveTokens,
  tokenMap,
  STYLE_CHANGE_CAP,
  STYLE_FILE_CAP,
} from "./styleDiff.js";
import { contrastRatio, isPlainColor, parseCssColor } from "../../../../../shared/types/cssColor.js";

const NO_TOKENS = new Map<string, string>();

function edit(path: string, before: string, after: string) {
  return { path, op: "edit", content: after, diff: computeFileDiff(before, after).hunks };
}

// --- 0.2: the old file is rebuilt from the stored diff, no Git call ---------

test("rebuildBefore: an edit's old text comes back from the full-context diff", () => {
  const before = ".a { color: red; }\n.b { margin: 0; }\n.c { padding: 1px; }\n";
  const after = ".a { color: blue; }\n.b { margin: 0; }\n.c { padding: 2px; }\n.d { top: 0; }\n";
  assert.equal(rebuildBefore("edit", computeFileDiff(before, after).hunks), before.replace(/\n$/, ""));
});

test("rebuildBefore: a create has an empty old file; a delete or a missing diff has none", () => {
  assert.equal(rebuildBefore("create", null), "");
  assert.equal(rebuildBefore("delete", null), null);
  assert.equal(rebuildBefore("edit", null), null);
  assert.equal(rebuildBefore("edit", [{ lines: [{ type: "context", content: 5 }] }]), null);
});

test("rebuildBefore: unchanged lines far from the edit are still there (full context)", () => {
  const lines = Array.from({ length: 300 }, (_, i) => `.r${i} { z-index: ${i}; }`);
  const before = lines.join("\n");
  const after = [...lines.slice(0, 299), ".r299 { z-index: 0; }"].join("\n");
  assert.equal(rebuildBefore("edit", computeFileDiff(before, after).hunks), before);
});

// --- added, removed, changed -------------------------------------------------

test("diffStylesheet: reports added, removed and changed declarations by selector and property", () => {
  const before = ".card { color: #111111; padding: 4px; }\n.old { margin: 0; }";
  const after = ".card { color: #222222; border: 1px solid; }\n.new { margin: 2px; }";
  const r = diffStylesheet("a.css", before, after, NO_TOKENS);
  const by = (sel: string, prop: string) => r.changes.find((c) => c.selector === sel && c.property === prop);
  assert.deepEqual(
    { before: by(".card", "color")?.before, after: by(".card", "color")?.after },
    { before: "#111111", after: "#222222" },
  );
  assert.equal(by(".card", "border")?.before, null);
  assert.equal(by(".card", "padding")?.after, null);
  assert.equal(by(".old", "margin")?.after, null);
  assert.equal(by(".new", "margin")?.before, null);
  assert.equal(r.changes.length, 5);
  assert.equal(r.failed, undefined);
});

test("diffStylesheet: unchanged declarations are not reported, and an at-rule prefixes the selector", () => {
  const before = "@media (max-width: 600px) { .x { color: red; } }\n.y { top: 0; }";
  const after = "@media (max-width: 600px) { .x { color: blue; } }\n.y { top: 0; }";
  const r = diffStylesheet("a.css", before, after, NO_TOKENS);
  assert.equal(r.changes.length, 1);
  assert.equal(r.changes[0].selector, "@media (max-width: 600px) .x");
});

// --- tokens ------------------------------------------------------------------

test("resolveTokens: a token in the profile resolves; one that is not stays unresolved", () => {
  const t = tokenMap([
    { name: "--card", value: "#ffffff", scope: ":root" },
    { name: "--card", value: "#0b0b0b", scope: ".dark" },
    { name: "--surface", value: "var(--card)", scope: ":root" },
  ]);
  assert.equal(resolveTokens("var(--card)", t), "#ffffff", "the light value wins over the dark one");
  assert.equal(resolveTokens("var(--surface)", t), "#ffffff", "a token pointing at a token resolves");
  assert.equal(resolveTokens("var(--missing, #000)", t), undefined, "a fallback is never used in its place");
  assert.equal(resolveTokens("1px solid var(--card)", t), "1px solid #ffffff");
  assert.equal(resolveTokens("#123456", t), undefined, "no var(), nothing to resolve");
});

test("diffStylesheet: resolved values are stored beside the originals", () => {
  const t = tokenMap([{ name: "--card", value: "#ffffff", scope: ":root" }]);
  const r = diffStylesheet("a.css", ".p { background: var(--card); }", ".p { background: var(--nope); }", t);
  assert.equal(r.changes[0].beforeResolved, "#ffffff");
  assert.equal(r.changes[0].afterResolved, undefined);
});

// --- strict colour validation ------------------------------------------------

test("isPlainColor: hex, rgb, rgba, hsl, hsla and named colours only", () => {
  for (const ok of ["#fff", "#ffff", "#a1b2c3", "#a1b2c3d4", "rgb(1, 2, 3)", "rgba(1,2,3,0.5)", "rgb(1 2 3 / 50%)",
    "hsl(120, 50%, 50%)", "hsla(120deg 50% 50% / .3)", "rebeccapurple", "White", "transparent"]) {
    assert.ok(isPlainColor(ok), `${ok} should be a colour`);
  }
  for (const bad of ["var(--x)", "currentColor", "#ggg", "#12345", "rgb(1,2)", "oklch(0.5 0.1 120)",
    "color-mix(in srgb, red, blue)", "linear-gradient(red, blue)", "red;background:url(x)", "rgb(1,2,3) x",
    "notacolour", "", 42]) {
    assert.equal(isPlainColor(bad), false, `${String(bad)} should not be a colour`);
  }
});

test("contrastRatio: WCAG ratio, and null for a translucent colour", () => {
  assert.equal(contrastRatio("#000000", "#ffffff"), 21);
  assert.equal(contrastRatio("#777777", "#ffffff"), 4.48);
  assert.equal(contrastRatio("rgba(0,0,0,0.5)", "#ffffff"), null);
  assert.deepEqual(parseCssColor("#0f08"), { r: 0, g: 255, b: 0, a: 136 / 255 });
});

// --- contrast only within one rule -------------------------------------------

test("diffStylesheet: contrast is computed when ONE rule sets both colours", () => {
  const t = tokenMap([{ name: "--card", value: "#ffffff", scope: ":root" }]);
  const r = diffStylesheet(
    "a.css",
    ".btn { color: #000000; background-color: var(--card); }",
    ".btn { color: #777777; background-color: var(--card); }",
    t,
  );
  const color = r.changes.find((c) => c.property === "color");
  assert.deepEqual(color?.contrast, { before: 21, after: 4.48 });
});

test("diffStylesheet: colours in two different rules are never paired", () => {
  const r = diffStylesheet(
    "a.css",
    ".text { color: #000000; }\n.panel { background-color: #ffffff; }",
    ".text { color: #777777; }\n.panel { background-color: #ffffff; }",
    NO_TOKENS,
  );
  assert.equal(r.changes[0].contrast, undefined);
});

test("diffStylesheet: no contrast when a colour is not plain or a token is unknown", () => {
  const r = diffStylesheet(
    "a.css",
    ".b { color: #000; background: var(--unknown); }",
    ".b { color: #111; background: var(--unknown); }",
    NO_TOKENS,
  );
  assert.equal(r.changes[0].contrast, undefined);
});

// --- caps, failure -----------------------------------------------------------

test("diffStylesheet: 40 changes per file, then truncated", () => {
  const after = Array.from({ length: STYLE_CHANGE_CAP + 5 }, (_, i) => `.c${i} { top: ${i}px; }`).join("\n");
  const r = diffStylesheet("a.css", "", after, NO_TOKENS);
  assert.equal(r.changes.length, STYLE_CHANGE_CAP);
  assert.equal(r.truncated, true);
});

test("buildStyleChanges: five files, then truncated", () => {
  const files = Array.from({ length: STYLE_FILE_CAP + 2 }, (_, i) => ({
    path: `s${i}.css`,
    op: "create",
    content: `.x { top: ${i}px; }`,
    diff: null,
  }));
  const r = buildStyleChanges(files, null);
  assert.equal(r.status, "ready");
  assert.equal(r.files.length, STYLE_FILE_CAP);
  assert.equal(r.truncated, true);
});

test("buildStyleChanges: an unparseable stylesheet is listed as failed, and nothing throws", () => {
  const scss = "// a line comment postcss cannot read\n.a { color: red; }";
  const r = buildStyleChanges([{ path: "a.scss", op: "create", content: scss, diff: null }], null);
  assert.equal(r.status, "failed");
  assert.deepEqual(r.files, [{ path: "a.scss", changes: [], failed: true }]);

  const mixed = buildStyleChanges(
    [
      { path: "a.scss", op: "create", content: scss, diff: null },
      { path: "b.css", op: "create", content: ".b { top: 0; }", diff: null },
    ],
    null,
  );
  assert.equal(mixed.status, "ready");
  assert.equal(mixed.files.length, 2, "the failed file is still listed");

  const broken = buildStyleChanges([{ path: "c.css", op: "create", content: ".a { color: red", diff: null }], null);
  assert.equal(broken.status, "failed", "a syntax error postcss refuses");

  assert.deepEqual(buildStyleChanges(null as never, null), { status: "none", files: [] });
  assert.equal(buildStyleChanges([{ path: "x.css", op: "edit", content: ".a{}", diff: null }], null).status, "failed");
});

test("buildStyleChanges: plain-CSS .scss is read; deletes and other files are skipped", () => {
  const r = buildStyleChanges(
    [
      { path: "a.scss", op: "create", content: ".a { .b { color: red; } &:hover { color: blue; } }", diff: null },
      { path: "gone.css", op: "delete", content: "", diff: null },
      { path: "x.sass", op: "create", content: ".a\n  color: red", diff: null },
    ],
    null,
  );
  assert.equal(r.status, "ready");
  assert.deepEqual(r.files.map((f) => f.path), ["a.scss"]);
  assert.deepEqual(r.files[0].changes.map((c) => c.selector).sort(), [".a .b", ".a:hover"]);
});

test("run 48: replacing var(--card) with #ffffff shows the token and the literal", () => {
  const t = tokenMap([{ name: "--card", value: "#ffffff", scope: ":root" }]);
  const before = ".panel {\n  background: var(--card);\n  padding: 12px;\n}\n";
  const after = ".panel {\n  background: #ffffff;\n  padding: 12px;\n}\n";
  const r = buildStyleChanges([edit("src/styles.css", before, after)], [{ name: "--card", value: "#ffffff", scope: ":root" }]);
  assert.equal(r.status, "ready");
  assert.deepEqual(r.files[0].changes, [
    { selector: ".panel", property: "background", before: "var(--card)", after: "#ffffff", beforeResolved: "#ffffff" },
  ]);
  void t;
});
