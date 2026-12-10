import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FRAME_CSP,
  FRAME_DOC_HEIGHT,
  FRAME_DOC_HEIGHT_COMPACT,
  FRAME_DOC_WIDTH,
  SYSTEM_FONT_STACK,
  buildFrameDoc,
  buildFrameHead,
  frameBox,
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
