import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LEFT_COLUMN_WIDTH,
  READING_ORDER,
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

test("reading order is suggestions, then Change preview, then the rest", () => {
  assert.deepEqual([...READING_ORDER], ["suggestions", "changePreview", "rest"]);
});

test("in two columns the card starts level with the suggestions and the rest follows them on the left", () => {
  const layout = previewLayout(1400, true);
  const grid = gridContainerStyle(layout);
  assert.equal(grid?.gridTemplateColumns, `760px ${RIGHT_COLUMN_MAX}px`);
  assert.equal(grid?.gridTemplateRows, "auto 1fr");
  const sug = slotGridStyle("suggestions", layout);
  const card = slotGridStyle("changePreview", layout);
  const rest = slotGridStyle("rest", layout);
  assert.equal(sug?.gridColumn, 1);
  assert.equal(rest?.gridColumn, 1);
  assert.equal(card?.gridColumn, 2);
  // Same first row as the suggestions, spanning into the rest's row.
  assert.equal(sug?.gridRow, "1");
  assert.equal(card?.gridRow, "1 / 3");
  assert.equal(rest?.gridRow, "2");
  assert.equal(card?.position, "sticky");
  assert.equal(card?.overflowY, "auto");
  assert.ok(card?.maxHeight?.includes("100vh"));
});
