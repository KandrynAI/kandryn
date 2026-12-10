import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BELOW_AA,
  FALLBACK_FAILURE,
  MEETS_AA,
  anyMockupDrawing,
  contrastView,
  drawnAtLabel,
  hasDrawableScreens,
  hasUiKind,
  mockupBlockState,
  noKeyMessageFrom,
  notDrawnLine,
  staleProfileLabel,
  styleChangesView,
} from "./screenMockup.ts";

const tsx = { path: "src/pages/Orders.tsx", op: "edit", rule: "ui.component" } as never;
const css = { path: "src/styles.css", op: "edit", rule: "ui.styles" } as never;
const ngScss = { path: "src/app/orders.component.scss", op: "edit", rule: "ui.styles" } as never;
const removed = { path: "src/pages/Old.tsx", op: "delete", rule: "ui.component" } as never;
const razor = { path: "Views/Home/Index.cshtml", op: "edit", rule: "ui.template" } as never;

const base = { isOwner: true, noKeyMessage: null, requestPending: false };

const screen = (extra: Record<string, unknown> = {}) => ({
  path: "src/pages/Orders.tsx",
  componentName: "Orders",
  before: { bodyHtml: "<div>before</div>" },
  after: { bodyHtml: "<div>after</div>" },
  assumptions: [],
  unreadable: [],
  ...extra,
});

// --- style changes ---

test("a style table row gets swatches only for plain colours", () => {
  const v = styleChangesView({
    styleChanges: {
      status: "ready",
      files: [
        {
          path: "src/styles.css",
          changes: [
            { selector: ".card", property: "background", before: "var(--card)", after: "#ffffff", beforeResolved: "#fafafa" },
            { selector: ".card", property: "padding", before: "8px", after: "12px" },
            { selector: ".x", property: "color", before: "url(evil)", after: "rebeccapurple" },
          ],
        },
      ],
    },
  });
  assert.ok(v);
  const [bg, pad, color] = v.files[0].rows;
  assert.equal(bg.beforeSwatch, "#fafafa");
  assert.equal(bg.afterSwatch, "#ffffff");
  assert.equal(pad.beforeSwatch, null);
  assert.equal(color.beforeSwatch, null);
  assert.equal(color.afterSwatch, "rebeccapurple");
});

test("a token replaced by a literal is flagged, on the row and the whole table", () => {
  const v = styleChangesView({
    styleChanges: {
      status: "ready",
      files: [{ path: "a.css", changes: [{ selector: ".a", property: "color", before: "var(--fg)", after: "#000" }] }],
    },
  });
  assert.equal(v?.files[0].rows[0].tokenReplaced, true);
  assert.equal(v?.tokenReplaced, true);
  const kept = styleChangesView({
    styleChanges: {
      status: "ready",
      files: [{ path: "a.css", changes: [{ selector: ".a", property: "color", before: "var(--fg)", after: "var(--ink)" }] }],
    },
  });
  assert.equal(kept?.tokenReplaced, false);
});

test("a failed stylesheet is still listed, and no style changes reads as null", () => {
  const v = styleChangesView({ styleChanges: { status: "failed", files: [{ path: "a.scss", changes: [], failed: true }] } });
  assert.equal(v?.files[0].failed, true);
  assert.equal(styleChangesView({ styleChanges: { status: "none", files: [] } }), null);
  assert.equal(styleChangesView(null), null);
});

test("contrast reads meets AA at 4.5:1 and below AA under it", () => {
  assert.deepEqual(contrastView(4.5), { ratio: 4.5, text: "4.50:1", label: MEETS_AA });
  assert.equal(contrastView(4.49)?.label, BELOW_AA);
  assert.equal(contrastView(21)?.text, "21.00:1");
  assert.equal(contrastView("4.5"), null);
  assert.equal(contrastView(0.5), null);
});

// --- which files make a screen ---

test("components and templates are drawable; stylesheets, deletes and .cshtml are not", () => {
  assert.equal(hasDrawableScreens([tsx]), true);
  assert.equal(hasDrawableScreens([css]), false);
  assert.equal(hasDrawableScreens([removed]), false);
  assert.equal(hasDrawableScreens([razor]), false);
  assert.equal(hasDrawableScreens([ngScss]), true);
  assert.equal(hasDrawableScreens(null), false);
});

// --- every state in the table ---

test("no screen files, or only stylesheets, hides the block (no button)", () => {
  assert.deepEqual(mockupBlockState({ ...base, uiFiles: [], mockup: null }), { kind: "hidden" });
  assert.deepEqual(mockupBlockState({ ...base, uiFiles: [css], mockup: null }), { kind: "hidden" });
});

test("not requested offers the draw to the owner", () => {
  assert.deepEqual(mockupBlockState({ ...base, uiFiles: [tsx], mockup: null }), {
    kind: "not_requested",
    canDraw: true,
    ownerOnly: false,
    noKeyMessage: null,
  });
  assert.equal(mockupBlockState({ ...base, uiFiles: [tsx], mockup: { status: "none" } }).kind, "not_requested");
});

test("drawing, from the server or from this page's own request", () => {
  assert.deepEqual(mockupBlockState({ ...base, uiFiles: [tsx], mockup: { status: "drawing" } }), { kind: "drawing" });
  assert.deepEqual(mockupBlockState({ ...base, uiFiles: [tsx], mockup: null, requestPending: true }), { kind: "drawing" });
});

test("ready, with and without guesses, and with screens not drawn", () => {
  const ready = mockupBlockState({
    ...base,
    uiFiles: [tsx],
    mockup: { status: "ready", screens: [screen()], notDrawn: [], completedAt: "2026-12-10T10:00:00Z" },
  });
  assert.equal(ready.kind, "ready");
  if (ready.kind !== "ready") return;
  assert.equal(ready.guessed, false);
  assert.equal(ready.screens[0].caption, "src/pages/Orders.tsx · Orders");
  assert.equal(ready.notDrawnLine, null);

  const guessed = mockupBlockState({
    ...base,
    uiFiles: [tsx],
    mockup: {
      status: "ready",
      screens: [screen({ assumptions: ["The list has three rows"], componentName: null })],
      notDrawn: [{ path: "a.tsx", reason: "limit" }, { path: "b.tsx", reason: "deleted" }],
    },
  });
  assert.equal(guessed.kind, "ready");
  if (guessed.kind !== "ready") return;
  assert.equal(guessed.guessed, true);
  assert.equal(guessed.screens[0].caption, "src/pages/Orders.tsx");
  assert.equal(guessed.notDrawnLine, "2 screens were not drawn: three screens are drawn per request; removed screens are not drawn.");
});

test("a new screen has no before", () => {
  const s = mockupBlockState({ ...base, uiFiles: [tsx], mockup: { status: "ready", screens: [screen({ before: null })] } });
  assert.equal(s.kind === "ready" && s.screens[0].beforeHtml, null);
});

test("failed and too large carry the server's sentence and action", () => {
  const failed = mockupBlockState({
    ...base,
    uiFiles: [tsx],
    mockup: { status: "failed", failure: { sentence: "S.", action: "A." } },
  });
  assert.deepEqual(failed, { kind: "failed", sentence: "S.", action: "A.", canDraw: true, ownerOnly: false, noKeyMessage: null });
  const big = mockupBlockState({ ...base, uiFiles: [tsx], mockup: { status: "too_large", failure: null } });
  assert.equal(big.kind, "too_large");
  assert.equal(big.kind === "too_large" && big.sentence, FALLBACK_FAILURE.sentence);
});

test("a request that failed on this page reads as failed, with the fallback copy", () => {
  const s = mockupBlockState({ ...base, uiFiles: [tsx], mockup: null, requestFailed: true });
  assert.equal(s.kind, "failed");
  assert.equal(s.kind === "failed" && s.sentence, FALLBACK_FAILURE.sentence);
});

test("no agent key: the message shows and the button is withdrawn", () => {
  const s = mockupBlockState({ ...base, uiFiles: [tsx], mockup: null, noKeyMessage: "Add a key." });
  assert.deepEqual(s, { kind: "not_requested", canDraw: false, ownerOnly: false, noKeyMessage: "Add a key." });
  assert.equal(noKeyMessageFrom(424, { error: "Add a key." }), "Add a key.");
  assert.equal(noKeyMessageFrom(500, { error: "x" }), null);
  assert.equal(noKeyMessageFrom(424, {}), null);
});

test("not the run owner: no draw, and the stored drawing is still shown", () => {
  const s = mockupBlockState({ ...base, isOwner: false, uiFiles: [tsx], mockup: null });
  assert.deepEqual(s, { kind: "not_requested", canDraw: false, ownerOnly: true, noKeyMessage: null });
  const ready = mockupBlockState({ ...base, isOwner: false, uiFiles: [tsx], mockup: { status: "ready", screens: [screen()] } });
  assert.equal(ready.kind, "ready");
  assert.equal(ready.kind === "ready" && ready.canDraw, false);
});

test("a stale profile reads Out of date, as the UI style tab words it", () => {
  assert.equal(staleProfileLabel({ status: "ready", stale: true }), "Out of date");
  assert.equal(staleProfileLabel({ status: "ready", stale: false }), null);
  assert.equal(staleProfileLabel(null), null);
});

test("the drawn-at label states when, and never implies before the commit", () => {
  const label = drawnAtLabel("2026-12-10T10:00:00Z", "en-GB");
  assert.ok(label?.startsWith("Drawn "));
  assert.doesNotMatch(label ?? "", /before|commit/i);
  assert.equal(drawnAtLabel(null), null);
  assert.equal(drawnAtLabel("nope"), null);
});

test("not-drawn reasons are words, and unknown reasons are left out", () => {
  assert.equal(notDrawnLine([{ reason: "razor_page" }]), "1 screen was not drawn: Razor pages are not drawn yet.");
  assert.equal(notDrawnLine([{ reason: "made_up" }]), null);
  assert.equal(notDrawnLine(null), null);
});

// --- the page's polling and profile read ---

test("the page polls while any suggestion's mockup is drawing", () => {
  const drawing = { preview: { kinds: [{ kind: "ui", detail: { mockup: { status: "drawing" } } }] } };
  const ready = { preview: { kinds: [{ kind: "ui", detail: { mockup: { status: "ready" } } }] } };
  assert.equal(anyMockupDrawing([ready, drawing]), true);
  assert.equal(anyMockupDrawing([ready, { preview: null }]), false);
  assert.equal(anyMockupDrawing(null), false);
});

test("the profile is read only for a suggestion with a ui kind", () => {
  assert.equal(hasUiKind({ preview: { kinds: [{ kind: "ui", detail: null }] } }), true);
  assert.equal(hasUiKind({ preview: { kinds: [{ kind: "database" }] } }), false);
  assert.equal(hasUiKind(null), false);
});
