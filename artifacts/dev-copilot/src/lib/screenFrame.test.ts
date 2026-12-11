import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FRAME_CSP,
  FRAME_DOC_HEIGHT,
  FRAME_DOC_HEIGHT_COMPACT,
  FRAME_DOC_WIDTH,
  FRAME_DOC_WIDTH_COMPACT,
  CHANGED_MARK_STYLE,
  SYSTEM_FONT_STACK,
  buildFrameDoc,
  buildFrameHead,
  frameBox,
  frameDocSize,
  frameStyle,
  profileFontFamily,
  rootTokenBlock,
} from "./screenFrame.ts";

const tokens = {
  colors: [
    { name: "--card", value: "#ffffff", scope: ":root" },
    { name: "--card", value: "#0b0b0b", scope: ".dark" },
    { name: "--primary", value: "hsl(222 47% 11%)", scope: ":root" },
  ],
  typography: [{ name: "--font-sans", value: '"Inter", system-ui, sans-serif', scope: ":root" }],
  radius: [{ name: "--radius", value: "0.5rem", scope: ":root" }],
};

test("the policy is exactly the one the spec sets", () => {
  assert.equal(FRAME_CSP, "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'");
});

test("the head is a charset, the policy and one style block, in that order", () => {
  const head = buildFrameHead(tokens);
  assert.ok(head.startsWith('<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'));
  assert.ok(head.includes(`content="${FRAME_CSP}"`));
  assert.equal((head.match(/<style>/g) ?? []).length, 1);
  assert.equal((head.match(/<meta /g) ?? []).length, 2);
  assert.ok(head.endsWith("</style>"));
  assert.doesNotMatch(head, /<script|<link/i);
});

test("the token block carries the light values and never the dark ones", () => {
  const block = rootTokenBlock(tokens);
  assert.ok(block.startsWith(":root{"));
  assert.ok(block.includes("--card:#ffffff"));
  assert.ok(!block.includes("#0b0b0b"));
  assert.ok(block.includes("--primary:hsl(222 47% 11%)"));
  assert.ok(block.includes("--radius:0.5rem"));
});

test("nothing in the frame refers to Kandryn's own tokens", () => {
  const doc = buildFrameDoc("<div>x</div>", tokens);
  assert.ok(!doc.includes("--c-"));
  assert.ok(!buildFrameDoc("<p>y</p>", null).includes("--c-"));
});

test("a token value that could leave its declaration is dropped", () => {
  const bad = {
    colors: [
      { name: "--a", value: "red;} body{display:none" },
      { name: "--b", value: "</style><script>1</script>" },
      { name: "--c", value: "url(https://x.test/a.png)" },
      { name: "--d", value: "expression(alert(1))" },
      { name: "--e", value: "\\66 oo" },
      { name: "--f", value: "@import" },
      { name: "not-a-token", value: "#fff" },
      { name: "--ok", value: "#123456" },
    ],
  };
  assert.equal(rootTokenBlock(bad), ":root{--ok:#123456}");
});

test("no tokens means no :root token block, and the frame still renders", () => {
  assert.equal(rootTokenBlock(null), "");
  const style = frameStyle(null);
  assert.ok(style.includes(`font-family:${SYSTEM_FONT_STACK}`));
  assert.ok(style.includes("background:Canvas"));
});

test("the profile's font leads the system stack", () => {
  assert.equal(profileFontFamily(tokens), "Inter");
  assert.ok(frameStyle(tokens).includes(`font-family:"Inter", ${SYSTEM_FONT_STACK}`));
  assert.equal(profileFontFamily({ typography: [{ name: "--font-sans", value: "sans-serif" }] }), null);
  assert.equal(profileFontFamily({ typography: [{ name: "--font-sans", value: '"Evil"; } x{' }] }), null);
});

test("the model's markup is the body and nothing else", () => {
  const doc = buildFrameDoc("<main>after</main>", null);
  assert.ok(doc.startsWith("<!doctype html><html><head>"));
  assert.ok(doc.endsWith("<body><main>after</main></body></html>"));
});

test("the frame scales down to fit and never up", () => {
  assert.deepEqual(frameBox(512), {
    scale: 0.5,
    outerWidth: 512,
    outerHeight: FRAME_DOC_HEIGHT / 2,
    innerWidth: FRAME_DOC_WIDTH,
    innerHeight: FRAME_DOC_HEIGHT,
  });
  assert.equal(frameBox(4000).scale, 1);
  assert.equal(frameBox(10).scale, 0.1);
  assert.equal(frameBox(null).scale, 1);
  assert.equal(frameBox(Number.NaN).scale, 1);
  assert.equal(frameBox(-5).scale, 1);
});

test("the right-hand column uses the shorter window; the dialog keeps the full height", () => {
  assert.equal(FRAME_DOC_HEIGHT, 720);
  assert.equal(FRAME_DOC_HEIGHT_COMPACT, 480);
  const column = frameBox(512, FRAME_DOC_HEIGHT_COMPACT);
  assert.deepEqual(column, { scale: 0.5, outerWidth: 512, outerHeight: 240, innerWidth: 1024, innerHeight: 480 });
  assert.equal(frameBox(512).outerHeight, 360, "the default is still the full height");
});

// ---------------------------------------------------------------------------
// A7: the change mark is styled by us, in AFTER only
// ---------------------------------------------------------------------------

test("A7: AFTER's head carries the highlight rule; BEFORE's never does", () => {
  const after = buildFrameHead(tokens, { marks: true });
  const before = buildFrameHead(tokens, { marks: false });
  assert.ok(after.includes("[data-changed]{outline:2px dashed Highlight;outline-offset:2px}"));
  assert.ok(after.includes('[data-changed]::before{content:"Changed"'));
  assert.ok(!before.includes("data-changed"));
  assert.ok(!buildFrameHead(tokens).includes("data-changed"), "no marks unless asked");
  // Still one style block, inside the same policy, with no colour literal and none of ours.
  assert.equal((after.match(/<style>/g) ?? []).length, 1);
  assert.ok(after.includes(`content="${FRAME_CSP}"`));
  assert.doesNotMatch(CHANGED_MARK_STYLE, /#[0-9a-f]{3,8}\b|rgb\(|hsl\(|--c-|url\(|@import/i);
  // The drawing never writes this rule: it is ours, before the body.
  const doc = buildFrameDoc("<b data-changed>x</b>", tokens, { marks: true });
  assert.ok(doc.indexOf(CHANGED_MARK_STYLE) < doc.indexOf("<body>"));
});

// ---------------------------------------------------------------------------
// A8: the column lays the drawing out narrower; the dialog keeps 1024
// ---------------------------------------------------------------------------

test("A8: the column is laid out at 540 and the dialog at 1024", () => {
  assert.equal(FRAME_DOC_WIDTH, 1024);
  assert.equal(FRAME_DOC_WIDTH_COMPACT, 540);
  assert.deepEqual(frameDocSize(true), { width: 540, height: 480 });
  assert.deepEqual(frameDocSize(false), { width: 1024, height: 720 });
});

test("A8: at the column's minimum an 18px heading reads at 11px or more", () => {
  // 380px column, less the card's 14px padding each side, the 19px indent
  // and the frame's 1px borders: about 329px of frame.
  const minFrame = 380 - 28 - 19 - 2 - 2;
  const column = frameDocSize(true);
  const box = frameBox(minFrame, column.height, column.width);
  assert.ok(18 * box.scale >= 10.9, `heading at ${(18 * box.scale).toFixed(1)}px`);
  assert.equal(box.innerWidth, 540);
  assert.equal(box.outerWidth, minFrame);
  // The old layout width read the same heading at about 6px.
  assert.ok(18 * frameBox(minFrame).scale < 6);
  // At the column's maximum the drawing is shown almost full size.
  assert.ok(frameBox(560 - 28 - 19 - 2, column.height, column.width).scale > 0.94);
  // The dialog is unchanged.
  const dialog = frameDocSize(false);
  assert.deepEqual(frameBox(1024, dialog.height, dialog.width), { scale: 1, outerWidth: 1024, outerHeight: 720, innerWidth: 1024, innerHeight: 720 });
});
