import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BELOW_AA,
  FALLBACK_FAILURE,
  MEETS_AA,
  NEUTRAL_STYLING_NOTE,
  NEUTRAL_STYLING_NO_TOKENS_NOTE,
  NEUTRAL_STYLING_OFF_NOTE,
  BEHAVIOR_CONFLICT_NOTE,
  behaviorConflictNote,
  frameTokens,
  NEW_SCREEN_NOTE,
  NOT_APPLICABLE,
  NO_BEFORE_NOTE,
  NO_VISIBLE_DIFFERENCE_NOTE,
  REMOVED_SCREEN_NOTE,
  anyMockupDrawing,
  contrastView,
  drawnAtLabel,
  hasDrawableScreens,
  hasUiKind,
  mockupBlockState,
  noKeyMessageFrom,
  neutralStylingNote,
  notDrawnLine,
  profileSetupHref,
  screenIsNew,
  screenLayout,
  staleProfileLabel,
  styleChangesView,
  DEFAULT_SIDE,
  effectiveMode,
  screenPager,
  showSideSwitch,
  sideBySideOffered,
  sideForKey,
  visibleSide,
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

test("components and templates are drawable, removed ones too; stylesheets and .cshtml are not", () => {
  assert.equal(hasDrawableScreens([tsx]), true);
  assert.equal(hasDrawableScreens([css]), false);
  assert.equal(hasDrawableScreens([removed]), true, "a removed screen is drawn as it was");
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

// --- fixes from the first real drawing (run 50) ---

test("a suggestion that did not apply shows the fixed sentence, no button, and never a stored drawing", () => {
  for (const mockup of [null, { status: "ready", screens: [screen()] }, { status: "failed" }]) {
    const s = mockupBlockState({ ...base, uiFiles: [tsx], mockup, applied: false });
    assert.deepEqual(s, { kind: "not_applicable", ...NOT_APPLICABLE });
  }
  assert.equal(NOT_APPLICABLE.sentence, "This suggestion did not apply, so there is no screen to draw.");
  // Nothing to draw at all still hides the block, as before.
  assert.equal(mockupBlockState({ ...base, uiFiles: [css], mockup: null, applied: false }).kind, "hidden");
  // Without the flag (an older caller), nothing changes.
  assert.equal(mockupBlockState({ ...base, uiFiles: [tsx], mockup: null }).kind, "not_requested");
});

test("a suggestion that did not apply shows no style changes, even a stored unreadable one", () => {
  const detail = { styleChanges: { status: "failed", files: [{ path: "src/styles.css", changes: [], failed: true }] } };
  assert.notEqual(styleChangesView(detail), null);
  assert.equal(styleChangesView(detail, false), null);
});

test("New in this change appears only for a create; an edit with no before says its earlier version could not be read", () => {
  const added = { path: "src/pages/Orders.tsx", op: "create", rule: "ui.component" } as never;
  // A drawing stored before the server recorded isNew: read from the change's own files.
  assert.equal(screenIsNew({ path: "src/pages/Orders.tsx" }, [added]), true);
  assert.equal(screenIsNew({ path: "src/pages/Orders.tsx" }, [tsx]), false);
  assert.equal(screenIsNew({ path: "src/pages/Orders.tsx" }, []), false, "no file to go on is not new");
  // The stored flag wins.
  assert.equal(screenIsNew({ path: "src/pages/Orders.tsx", isNew: false }, [added]), false);
  // An Angular screen is new only when every one of its files is an add.
  const ngTs = { path: "src/app/a.component.ts", op: "create", rule: "ui.component" } as never;
  const ngHtml = { path: "src/app/a.component.html", op: "edit", rule: "ui.template" } as never;
  assert.equal(screenIsNew({ path: "src/app/a.component.ts" }, [ngTs, ngHtml]), false);

  // Run 50: an existing App.tsx, stored with no before.
  const run50 = mockupBlockState({
    ...base,
    uiFiles: [{ path: "eligibility-ui/src/App.tsx", op: "edit", rule: "ui.component" } as never],
    mockup: { status: "ready", screens: [screen({ path: "eligibility-ui/src/App.tsx", before: null })] },
  });
  assert.equal(run50.kind, "ready");
  const shown = run50.kind === "ready" ? run50.screens[0] : null;
  assert.equal(shown?.isNew, false);
  assert.deepEqual(screenLayout(shown!), { showBefore: false, note: NO_BEFORE_NOTE });
});

test("with no before, After takes the full width under one line", () => {
  assert.deepEqual(screenLayout({ beforeHtml: null, isNew: true }), { showBefore: false, note: NEW_SCREEN_NOTE });
  assert.deepEqual(screenLayout({ beforeHtml: "<div>b</div>", isNew: false }), { showBefore: true, note: null });
  const created = mockupBlockState({
    ...base,
    uiFiles: [{ path: "src/pages/Orders.tsx", op: "create", rule: "ui.component" } as never],
    mockup: { status: "ready", screens: [screen({ before: null, isNew: true })] },
  });
  assert.equal(created.kind === "ready" && screenLayout(created.screens[0]).note, NEW_SCREEN_NOTE);
});

test("the neutral styling line: no profile, a profile not ready, a profile with no usable tokens", () => {
  assert.equal(neutralStylingNote(null), NEUTRAL_STYLING_NOTE);
  assert.equal(neutralStylingNote({ status: "failed", tokens: null }), NEUTRAL_STYLING_NOTE);
  assert.equal(neutralStylingNote({ status: "pending" }), NEUTRAL_STYLING_NOTE);
  // Tailwind theme names are not CSS variables: the frame has nothing to resolve.
  assert.equal(
    neutralStylingNote({ status: "ready", tokens: { colors: [{ name: "primary", value: "#123456" }] } }),
    NEUTRAL_STYLING_NO_TOKENS_NOTE,
  );
  assert.equal(neutralStylingNote({ status: "ready", tokens: { colors: [{ name: "--card", value: "#fff" }] } }), null);
  for (const line of [NEUTRAL_STYLING_NOTE, NEUTRAL_STYLING_NO_TOKENS_NOTE, NOT_APPLICABLE.sentence, NO_BEFORE_NOTE]) {
    assert.doesNotMatch(line, /anthropic|openai|claude|gpt|sonnet|\u2014/i);
  }
  assert.equal(profileSetupHref(9), "/p/9/settings?tab=ui-style");
});

test("the not-drawn line names the two new reasons", () => {
  assert.equal(
    notDrawnLine([{ path: "a.tsx", reason: "no_source" }, { path: "b.tsx", reason: "no_before" }]),
    "2 screens were not drawn: no source was available for this file; the earlier version of this file could not be read.",
  );
});

// --- NEXT 3 ---------------------------------------------------------------------

test("B2: no neutral-styling line until the profile request has finished", () => {
  assert.equal(neutralStylingNote(null, false), null);
  assert.equal(neutralStylingNote({ status: "ready", enabled: false }, false), null);
  assert.equal(neutralStylingNote(null, true), NEUTRAL_STYLING_NOTE);
});

test("B6: a disabled or not-ready profile gives neutral styling", () => {
  const tokens = { colors: [{ name: "--card", value: "#fff", scheme: "light" }] } as never;
  assert.equal(frameTokens({ status: "ready", enabled: false, tokens }), null);
  assert.equal(frameTokens({ status: "extracting", enabled: true, tokens }), null);
  assert.equal(frameTokens({ status: "failed", enabled: true, tokens }), null);
  assert.equal(frameTokens(null), null);
  assert.equal(frameTokens({ status: "ready", enabled: true, tokens }), tokens);
  assert.equal(neutralStylingNote({ status: "ready", enabled: false, tokens }), NEUTRAL_STYLING_OFF_NOTE);
  assert.equal(neutralStylingNote({ status: "extracting", enabled: true, tokens }), NEUTRAL_STYLING_NOTE);
});

test("A9: the conflict line shows only with a likely behavior concern", () => {
  assert.equal(behaviorConflictNote(true), BEHAVIOR_CONFLICT_NOTE);
  assert.equal(behaviorConflictNote(false), null);
  assert.equal(
    BEHAVIOR_CONFLICT_NOTE,
    "This drawing shows what the code intends. Business behavior lists problems that may stop it working.",
  );
});

// --- presentation rework: the switch, several screens, the height hint ---

const readyState = (screens: unknown[], uiFiles = [tsx]) => {
  const st = mockupBlockState({ ...base, uiFiles, mockup: { status: "ready", screens } });
  assert.equal(st.kind, "ready");
  return st.kind === "ready" ? st.screens : [];
};

test("switch: After by default; Before only when asked for and present", () => {
  assert.equal(DEFAULT_SIDE, "after");
  const [s] = readyState([screen()]);
  assert.equal(showSideSwitch(s), true);
  assert.equal(visibleSide(s, DEFAULT_SIDE), "after");
  assert.equal(visibleSide(s, "before"), "before");
});

test("switch: hidden for a screen with no Before, which always shows After under its one line", () => {
  const [s] = readyState([screen({ before: null, isNew: true })], [{ path: "src/pages/Orders.tsx", op: "create", rule: "ui.component" } as never]);
  assert.equal(showSideSwitch(s), false);
  assert.equal(visibleSide(s, "before"), "after", "a remembered Before falls back to After");
  assert.equal(screenLayout(s).note, NEW_SCREEN_NOTE);
  assert.equal(sideForKey("ArrowLeft", s), null, "arrows do nothing without a Before");
});

test("arrow keys: Left is Before, Right is After, anything else is left alone", () => {
  const [s] = readyState([screen()]);
  assert.equal(sideForKey("ArrowLeft", s), "before");
  assert.equal(sideForKey("ArrowRight", s), "after");
  for (const key of ["Tab", "Escape", "ArrowUp", "ArrowDown", "Enter", " "]) assert.equal(sideForKey(key, s), null, key);
});

test("several screens: the first, with 1 of 3 and previous and next", () => {
  const screens = readyState(
    [screen({ path: "src/A.tsx" }), screen({ path: "src/B.tsx" }), screen({ path: "src/C.tsx" })],
    [
      { path: "src/A.tsx", op: "edit", rule: "ui.component" },
      { path: "src/B.tsx", op: "edit", rule: "ui.component" },
      { path: "src/C.tsx", op: "edit", rule: "ui.component" },
    ] as never,
  );
  assert.equal(screens.length, 3);
  assert.deepEqual(screenPager(screens.length, 0), { index: 0, label: "1 of 3", canPrevious: false, canNext: true });
  assert.deepEqual(screenPager(3, 1), { index: 1, label: "2 of 3", canPrevious: true, canNext: true });
  assert.deepEqual(screenPager(3, 2), { index: 2, label: "3 of 3", canPrevious: true, canNext: false });
  // A redraw with fewer screens never leaves the pager past the end.
  assert.deepEqual(screenPager(2, 2), { index: 1, label: "2 of 2", canPrevious: true, canNext: false });
  assert.equal(screenPager(3, -4).index, 0);
  assert.equal(screenPager(3, Number.NaN).index, 0);
});

test("one screen: no pager", () => {
  assert.deepEqual(screenPager(1, 0), { index: 0, label: null, canPrevious: false, canNext: false });
});

test("side by side: offered only with a Before and room; otherwise Switch is what renders", () => {
  const [withBefore] = readyState([screen()]);
  const [created] = readyState([screen({ before: null, isNew: true })], [{ path: "src/pages/Orders.tsx", op: "create", rule: "ui.component" } as never]);
  assert.equal(sideBySideOffered(withBefore, 1400), true);
  assert.equal(sideBySideOffered(withBefore, 1000), false);
  assert.equal(sideBySideOffered(created, 2400), false);
  assert.equal(effectiveMode("side_by_side", withBefore, 1400), "side_by_side");
  assert.equal(effectiveMode("side_by_side", withBefore, 1000), "switch", "the choice is kept but the window is too narrow");
  assert.equal(effectiveMode("side_by_side", created, 2400), "switch");
  assert.equal(effectiveMode("switch", withBefore, 2400), "switch");
});

test("height hint: both states are laid out at the larger hint", () => {
  const [s] = readyState([screen({ before: { bodyHtml: "<p>a</p>", heightPx: 300 }, after: { bodyHtml: "<p>b</p>", heightPx: 420 } })]);
  assert.equal(s.docHeight, 420);
  const [bad] = readyState([screen({ before: { bodyHtml: "<p>a</p>", heightPx: "tall" }, after: { bodyHtml: "<p>b</p>", heightPx: 9000 } })]);
  assert.equal(bad.docHeight, 2400, "an invalid hint is ignored and an outsized one clamped");
});

test("an old stored drawing with no height hint still renders, at the old default height", () => {
  const [s] = readyState([screen()]);
  assert.equal(s.docHeight, 720);
  assert.equal(s.afterHtml, "<div>after</div>");
  assert.equal(s.beforeHtml, "<div>before</div>");
  assert.equal(visibleSide(s, DEFAULT_SIDE), "after");
});

// --- new, changed and removed screens ---

const created = { path: "eligibility-ui/src/components/ScreeningPage.tsx", op: "create", rule: "ui.component" } as never;
const readyWith = (uiFiles: never[], screens: unknown[]) => {
  const s = mockupBlockState({ ...base, uiFiles, mockup: { status: "ready", screens } });
  assert.equal(s.kind, "ready");
  return s.kind === "ready" ? s.screens : [];
};

test("a created screen shows one picture labelled New screen, with no Before even when one was stored", () => {
  const [v] = readyWith(
    [created],
    [
      {
        path: "eligibility-ui/src/components/ScreeningPage.tsx",
        state: "new",
        isNew: true,
        before: { bodyHtml: "<main>Screening</main>" },
        after: { bodyHtml: "<main><h1 data-changed>Screening</h1></main>" },
        assumptions: [],
        unreadable: [],
      },
    ],
  );
  assert.equal(v.state, "new");
  assert.equal(v.stateLabel, "New screen");
  assert.equal(v.beforeHtml, null);
  assert.equal(v.afterHtml, "<main><h1>Screening</h1></main>", "no highlights on a new screen");
  assert.equal(v.note, NEW_SCREEN_NOTE);
  assert.equal(NEW_SCREEN_NOTE, "Everything shown is added by this change.");
  assert.equal(showSideSwitch(v), false, "no Switch");
  assert.equal(sideBySideOffered(v, 4000), false, "no Side by side");
  assert.equal(effectiveMode("side_by_side", v, 4000), "switch");
  assert.equal(visibleSide(v, "before"), "after");
  assert.equal(sideForKey("ArrowLeft", v), null);
  assert.deepEqual(screenLayout(v), { showBefore: false, note: NEW_SCREEN_NOTE });
});

test("a preview stored before this change, with a Before on a created file, renders as New", () => {
  // No state, no isNew: the stored drawing predates both. The change's own
  // file operations say the file was created.
  const [v] = readyWith(
    [created],
    [
      {
        path: "eligibility-ui/src/components/ScreeningPage.tsx",
        before: { bodyHtml: "<main>Screening</main>" },
        after: { bodyHtml: "<main>Screening</main>" },
        assumptions: [],
        unreadable: [],
      },
    ],
  );
  assert.equal(v.state, "new");
  assert.equal(v.beforeHtml, null);
  assert.equal(showSideSwitch(v), false);
});

test("an edited screen with marked changes shows Before and After with highlights", () => {
  const [v] = readyWith(
    [tsx],
    [screen({ state: "changed", before: { bodyHtml: "<p>Total</p>" }, after: { bodyHtml: '<p data-changed="">Total due</p>' } })],
  );
  assert.equal(v.stateLabel, "Changed");
  assert.equal(v.beforeHtml, "<p>Total</p>");
  assert.equal(v.afterHtml, '<p data-changed="">Total due</p>', "the mark stays for the frame to highlight");
  assert.equal(v.note, null);
  assert.equal(showSideSwitch(v), true);
  assert.equal(sideBySideOffered(v, 1400), true);
  assert.deepEqual(screenLayout(v), { showBefore: true, note: null });
});

test("an edited screen drawn the same twice with no marks shows one picture and the no-visible-difference line", () => {
  const [v] = readyWith(
    [tsx],
    [screen({ state: "changed", before: { bodyHtml: "<main>\n  <h1>Screening</h1>\n</main>" }, after: { bodyHtml: "<main><h1>Screening</h1></main>" } })],
  );
  assert.equal(v.beforeHtml, null, "never two identical pictures");
  assert.equal(v.afterHtml, "<main><h1>Screening</h1></main>");
  assert.equal(v.note, NO_VISIBLE_DIFFERENCE_NOTE);
  assert.equal(NO_VISIBLE_DIFFERENCE_NOTE, "No visible difference was drawn for this screen. The change may affect behavior only.");
  assert.equal(showSideSwitch(v), false);
  assert.equal(sideBySideOffered(v, 4000), false);
  // The same drawing with a mark is a real difference, and stays a pair.
  const [marked] = readyWith([tsx], [screen({ before: { bodyHtml: "<p>a</p>" }, after: { bodyHtml: "<p data-changed>a</p>" } })]);
  assert.equal(showSideSwitch(marked), true);
});

test("a deleted screen shows Removed, drawn from the file as it was", () => {
  const [v] = readyWith(
    [removed],
    [{ path: "src/pages/Old.tsx", state: "removed", before: { bodyHtml: "<section data-changed>Old</section>", heightPx: 300 }, after: null, assumptions: [], unreadable: [] }],
  );
  assert.equal(v.state, "removed");
  assert.equal(v.stateLabel, "Removed");
  assert.equal(v.beforeHtml, "<section>Old</section>");
  assert.equal(v.afterHtml, null);
  assert.equal(v.note, REMOVED_SCREEN_NOTE);
  assert.equal(v.docHeight, 300);
  assert.equal(visibleSide(v, "after"), "before", "the one picture there is");
  assert.equal(showSideSwitch(v), false);
  assert.equal(sideForKey("ArrowRight", v), null);
});

test("a renamed screen shows Changed, with the old path named", () => {
  const files = [
    { path: "src/pages/Screening.tsx", op: "delete", rule: "ui.component" },
    { path: "src/screens/Screening.tsx", op: "create", rule: "ui.component" },
  ] as never[];
  const [v] = readyWith(files, [
    {
      path: "src/screens/Screening.tsx",
      state: "changed",
      fromPath: "src/pages/Screening.tsx",
      before: { bodyHtml: "<main>Old</main>" },
      after: { bodyHtml: "<main data-changed>New</main>" },
      assumptions: [],
      unreadable: [],
    },
  ]);
  assert.equal(v.stateLabel, "Changed");
  assert.equal(v.movedFrom, "Moved from src/pages/Screening.tsx");
  assert.equal(showSideSwitch(v), true);
  // An older drawing of the same pair, with no stored state, reads Changed from the operations.
  const [older] = readyWith(files, [
    { path: "src/screens/Screening.tsx", before: { bodyHtml: "<main>Old</main>" }, after: { bodyHtml: "<main data-changed>New</main>" }, assumptions: [], unreadable: [] },
  ]);
  assert.equal(older.state, "changed");
});

test("a drawing made before a commit re-applied the change reads as outdated", () => {
  const s = mockupBlockState({ ...base, uiFiles: [tsx], mockup: { status: "ready", screens: [screen()], outdated: true } });
  assert.equal(s.kind === "ready" && s.outdated, true);
  const fresh = mockupBlockState({ ...base, uiFiles: [tsx], mockup: { status: "ready", screens: [screen()] } });
  assert.equal(fresh.kind === "ready" && fresh.outdated, false);
});
