import { test } from "node:test";
import assert from "node:assert/strict";
import * as frame from "./screenFrame.ts";
import {
  FRAME_CSP,
  FRAME_DOC_HEIGHT,
  FRAME_DOC_WIDTH,
  CHANGED_MARK_STYLE,
  MARK_LABEL_ROOM,
  SIDE_BY_SIDE_MIN_SCALE,
  SIDE_BY_SIDE_MIN_WIDTH,
  SYSTEM_FONT_STACK,
  THUMB_MAX_HEIGHT,
  buildFrameDoc,
  buildFrameHead,
  canSideBySide,
  changedMarkStyle,
  frameBox,
  frameDocHeight,
  frameStyle,
  markOutlinePx,
  sideBySideScale,
  thumbnailBox,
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

// ---------------------------------------------------------------------------
// A7: the change mark is styled by us, in AFTER only
// ---------------------------------------------------------------------------

test("A7: AFTER's head carries the highlight rule; BEFORE's never does", () => {
  const after = buildFrameHead(tokens, { marks: true });
  const before = buildFrameHead(tokens, { marks: false });
  assert.ok(after.includes("[data-changed]{outline:2px dashed Highlight;outline-offset:2px;position:relative}"));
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
// Presentation rework: one 1024 layout, thumbnails, height hints, labels
// ---------------------------------------------------------------------------

test("one layout: every drawing is laid out 1024 wide; the narrower column layout is gone", () => {
  assert.equal(FRAME_DOC_WIDTH, 1024);
  assert.equal(FRAME_DOC_HEIGHT, 720, "the default for a drawing with no height hint");
  for (const gone of ["FRAME_DOC_WIDTH_COMPACT", "FRAME_DOC_HEIGHT_COMPACT", "frameDocSize"]) {
    assert.equal(gone in frame, false, gone);
  }
  // A column and a dialog lay the same drawing out at the same size; only the scale differs.
  assert.equal(thumbnailBox(330, 600).innerWidth, 1024);
  assert.equal(frameBox(1400, 600).innerWidth, 1024);
});

test("thumbnail: scaled to the column, its height from the hint", () => {
  const t = thumbnailBox(512, 400);
  assert.deepEqual(t, { scale: 0.5, outerWidth: 512, outerHeight: 200, innerWidth: 1024, innerHeight: 400, cut: false });
});

test("thumbnail: never taller than 320px on screen, and says when it was cut", () => {
  assert.equal(THUMB_MAX_HEIGHT, 320);
  const tall = thumbnailBox(512, 2400);
  assert.equal(tall.outerHeight, 320);
  assert.equal(tall.innerHeight, 2400, "the frame keeps its full height; our box cuts it");
  assert.equal(tall.cut, true);
  const exact = thumbnailBox(512, 640);
  assert.equal(exact.outerHeight, 320);
  assert.equal(exact.cut, false, "exactly at the cap is not cut");
  // An old drawing with no hint, in a 330px column: 720 * 0.32, under the cap.
  const old = thumbnailBox(330, FRAME_DOC_HEIGHT);
  assert.equal(old.outerHeight, Math.round(720 * (330 / 1024)));
  assert.equal(old.cut, false);
});

test("height hint: clamped, missing and invalid read as the default, larger of two wins", () => {
  assert.equal(frameDocHeight(), 720);
  assert.equal(frameDocHeight(undefined, undefined), 720);
  assert.equal(frameDocHeight(null, "480", Number.NaN, -1, 0, Infinity), 720);
  assert.equal(frameDocHeight(300), 300);
  assert.equal(frameDocHeight(300, 520), 520);
  assert.equal(frameDocHeight(520, 300), 520);
  assert.equal(frameDocHeight(undefined, 300), 300, "one usable hint is used");
  assert.equal(frameDocHeight(12), 160);
  assert.equal(frameDocHeight(99999), 2400);
  assert.equal(frameDocHeight(480.6), 481);
});

test("outline: widened by the inverse of the scale, so it reads as about 2px", () => {
  assert.equal(markOutlinePx(1), 2);
  assert.equal(markOutlinePx(0.9), 2);
  assert.equal(markOutlinePx(0.5), 4);
  assert.equal(markOutlinePx(0.32), 6);
  assert.equal(markOutlinePx(0), 2);
  assert.equal(markOutlinePx(Number.NaN), 2);
  for (const scale of [0.25, 0.32, 0.5, 0.75, 1]) {
    const onScreen = markOutlinePx(scale) * scale;
    assert.ok(onScreen >= 1.5 && onScreen <= 2.5, `${scale}: ${onScreen}px`);
  }
  const head = buildFrameHead(null, { marks: true, outlinePx: markOutlinePx(0.32) });
  assert.ok(head.includes("outline:6px dashed Highlight"));
  assert.ok(!buildFrameHead(null, { marks: false, outlinePx: 6 }).includes("outline:6px"), "Before carries no mark at any scale");
});

test("side by side: offered only when both frames fit at 0.6 or more", () => {
  assert.equal(SIDE_BY_SIDE_MIN_SCALE, 0.6);
  assert.equal(SIDE_BY_SIDE_MIN_WIDTH, 1245);
  assert.equal(canSideBySide(1245), true);
  assert.equal(canSideBySide(1244), false);
  assert.equal(canSideBySide(null), false);
  assert.equal(sideBySideScale(2064), 1, "never larger than natural size");
  assert.ok(Math.abs(sideBySideScale(1245) - 0.6) < 0.001);
});

test("the Changed label sits above the element, outside its box, and takes no space", () => {
  const rule = changedMarkStyle(2);
  assert.ok(rule.includes("[data-changed]::before{content:\"Changed\";position:absolute;left:0;bottom:calc(100% + 6px)"));
  assert.ok(rule.includes("position:relative"));
  assert.ok(rule.includes("pointer-events:none"));
  assert.ok(!rule.includes("display:block"), "a block label would push After down and break the comparison");
  assert.doesNotMatch(changedMarkStyle(6), /#[0-9a-f]{3,8}\b|rgb\(|hsl\(|--c-|url\(|@import/i);
  assert.equal(CHANGED_MARK_STYLE, rule);
});

test("Before and After are laid out identically, with room kept above for a label at the top", () => {
  const before = frameStyle(null, { marks: false });
  const after = frameStyle(null, { marks: true });
  const body = `padding:${MARK_LABEL_ROOM}px 16px 16px`;
  assert.ok(before.includes(body));
  assert.ok(after.includes(body));
  assert.ok(after.startsWith(before), "After is Before plus the mark rule and nothing else");
});

test("the frame never scrolls: the head we write hides overflow", () => {
  assert.ok(frameStyle(null).includes("html,body{margin:0;padding:0;overflow:hidden}"));
  const head = buildFrameHead(tokens, { marks: true, outlinePx: 4 });
  assert.ok(head.includes(`content="${FRAME_CSP}"`), "the policy string is unchanged");
  assert.ok(!head.includes("--c-"));
});

// Run 50 (Fovea, drawn Dec 11): the exact stored After that showed blank in
// the column thumbnail and the side-by-side After half while Before drew.
const RUN_50_AFTER = "<div style=\"background:var(--bg);color:var(--ink);font:15px/1.45 system-ui,-apple-system,'Segoe UI',sans-serif;width:1024px\"><header style=\"background:var(--brand);color:#fff;padding:14px 24px;display:flex;align-items:center;gap:24px;flex-wrap:wrap\"><h1 style=\"font-size:18px;margin:0;font-weight:600\">Eligibility Hub</h1><nav role=\"tablist\" aria-label=\"Sections\" style=\"display:flex\"><button role=\"tab\" aria-selected=\"true\" style=\"background:transparent;color:#fff;border:0;border-bottom:2px solid #fff;padding:6px 10px;font:inherit\">Screen</button><a data-changed role=\"tab\" aria-selected=\"false\" href=\"/self-screening\" style=\"background:transparent;color:#dbe7f1;border:0;border-bottom:2px solid transparent;padding:6px 10px;font:inherit;text-decoration:none\">Self-Screening</a><button role=\"tab\" aria-selected=\"false\" style=\"background:transparent;color:#dbe7f1;border:0;border-bottom:2px solid transparent;padding:6px 10px;font:inherit\">Programs and rules</button><button role=\"tab\" aria-selected=\"false\" style=\"background:transparent;color:#dbe7f1;border:0;border-bottom:2px solid transparent;padding:6px 10px;font:inherit\">Audit log</button></nav></header><main style=\"max-width:1100px;margin:0 auto;padding:20px 16px 48px\"><div style=\"height:100px;border:1px dashed var(--line);background:var(--card);color:var(--muted);font-size:13px;padding:12px;border-radius:8px\">Screening page content (ScreeningPage, not part of this change)</div></main></div>";

test("run 50: After's document is written once, whatever the frame is re-measured to", () => {
  // Before the first measurement there is no width, so After is not loaded at all.
  assert.equal(frame.settledOutlinePx(null, null), null);
  assert.equal(frame.settledOutlinePx(null, 0), null);
  // The first measurement fixes the outline (a ~400px column: scale ~0.39 -> 5).
  const first = frame.settledOutlinePx(null, 400);
  assert.equal(first, frame.markOutlinePx(400 / frame.FRAME_DOC_WIDTH));
  // Later measurements (dialog opening, a window resize, the side-by-side body
  // settling) keep it, so the srcDoc string never changes after load.
  let outline = first;
  for (const w of [380, 560, 615, 1024, 2000]) outline = frame.settledOutlinePx(outline, w);
  assert.equal(outline, first);
  const docs = new Set([400, 380, 560, 615].map(() => frame.buildFrameDoc(RUN_50_AFTER, null, { marks: true, outlinePx: outline! })));
  assert.equal(docs.size, 1);
});

test("run 50: the stored After goes into the frame whole, under the change-mark rule", () => {
  const doc = frame.buildFrameDoc(RUN_50_AFTER, null, { marks: true, outlinePx: 5 });
  assert.ok(doc.endsWith(`<body>${RUN_50_AFTER}</body></html>`));
  assert.ok(doc.includes("outline:5px dashed Highlight"));
  assert.ok(doc.includes(frame.FRAME_CSP));
});
