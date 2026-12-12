import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LEFT_COLUMN_WIDTH,
  HEAD_PADDING_TOP,
  READING_ORDER,
  STICKY_TOP,
  RIGHT_COLUMN_MAX,
  RIGHT_COLUMN_MIN,
  TWO_COLUMN_MIN_WIDTH,
  gridContainerStyle,
  previewLayout,
  slotGridStyle,
} from "./runPageLayout.ts";

test("the breakpoint is the left column at its current width plus a 380px column and a 20px gutter", () => {
  assert.equal(LEFT_COLUMN_WIDTH, 760);
  assert.equal(RIGHT_COLUMN_MIN, 380);
  assert.equal(RIGHT_COLUMN_MAX, 560);
  assert.equal(TWO_COLUMN_MIN_WIDTH, 1160);
});

test("one column below the breakpoint, two at and above it", () => {
  assert.deepEqual(previewLayout(1159, true), { twoColumn: false, rightWidth: null });
  assert.deepEqual(previewLayout(1160, true), { twoColumn: true, rightWidth: 380 });
});

test("the right column grows with the space, between 380 and 560", () => {
  assert.equal(previewLayout(1250, true).rightWidth, 470);
  assert.equal(previewLayout(1340, true).rightWidth, 560);
  assert.equal(previewLayout(2400, true).rightWidth, 560);
});

test("no card means no right column, however wide the page", () => {
  assert.deepEqual(previewLayout(2400, false), { twoColumn: false, rightWidth: null });
  assert.equal(gridContainerStyle(previewLayout(2400, false)), null);
  for (const slot of READING_ORDER) assert.equal(slotGridStyle(slot, previewLayout(2400, false)), null);
});

test("before the first measurement, or with nothing to measure, the page is one column", () => {
  assert.equal(previewLayout(null, true).twoColumn, false);
  assert.equal(previewLayout(Number.NaN, true).twoColumn, false);
});

test("reading order is the head, the suggestions, then Change preview, then the rest", () => {
  assert.deepEqual([...READING_ORDER], ["head", "suggestions", "changePreview", "rest"]);
});

test("in two columns the card starts level with the head, under the info strip, and the left column keeps its order", () => {
  const layout = previewLayout(1400, true);
  const grid = gridContainerStyle(layout);
  assert.equal(grid?.gridTemplateColumns, `760px ${RIGHT_COLUMN_MAX}px`);
  // Only the last row is flexible, so a tall card adds space under the left
  // column, never between the head and the suggestions.
  assert.equal(grid?.gridTemplateRows, "auto auto 1fr");
  const head = slotGridStyle("head", layout);
  const sug = slotGridStyle("suggestions", layout);
  const card = slotGridStyle("changePreview", layout);
  const rest = slotGridStyle("rest", layout);
  assert.equal(head?.gridColumn, 1);
  assert.equal(sug?.gridColumn, 1);
  assert.equal(rest?.gridColumn, 1);
  assert.equal(card?.gridColumn, 2);
  assert.equal(head?.gridRow, "1");
  assert.equal(sug?.gridRow, "2");
  assert.equal(rest?.gridRow, "3");
  // Starts on the head's row and spans to the last one.
  assert.equal(card?.gridRow, "1 / 4");
  // Its top edge is level with the head's first line: the head's padding.
  assert.equal(card?.marginTop, HEAD_PADDING_TOP);
  assert.equal(HEAD_PADDING_TOP, 20);
});

test("in two columns the card sticks 16px from the top and scrolls inside itself when taller than the window", () => {
  const card = slotGridStyle("changePreview", previewLayout(1400, true));
  assert.equal(card?.position, "sticky");
  assert.equal(card?.top, STICKY_TOP);
  assert.equal(STICKY_TOP, 16);
  assert.equal(card?.alignSelf, "start");
  assert.equal(card?.overflowY, "auto");
  // 16px above and 16px below inside the scroll area under the top bar.
  assert.equal(card?.maxHeight, "calc(100vh - var(--topbar-h) - 32px)");
});

test("in one column every slot stays in normal flow, the head included", () => {
  const layout = previewLayout(1000, true);
  assert.equal(layout.twoColumn, false);
  assert.equal(slotGridStyle("head", layout), null);
  assert.equal(gridContainerStyle(layout), null);
});
