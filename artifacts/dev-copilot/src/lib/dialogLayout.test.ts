import { test } from "node:test";
import assert from "node:assert/strict";
import { SCROLLING_DIALOG_BODY, SCROLLING_DIALOG_CONTENT } from "./dialogLayout.ts";

test("A6: the dialog box is capped and never scrolls itself, so the header and close button stay put", () => {
  assert.equal(SCROLLING_DIALOG_CONTENT.maxHeight, "90vh");
  assert.equal(SCROLLING_DIALOG_CONTENT.display, "flex");
  assert.equal(SCROLLING_DIALOG_CONTENT.flexDirection, "column");
  assert.equal(SCROLLING_DIALOG_CONTENT.overflow, "hidden");
});

test("A6: only the body scrolls, and it may shrink below its content", () => {
  assert.equal(SCROLLING_DIALOG_BODY.overflowY, "auto");
  assert.equal(SCROLLING_DIALOG_BODY.minHeight, 0);
  assert.equal(SCROLLING_DIALOG_BODY.flex, "1 1 auto");
});

test("the screen mockup's large view uses most of the window and keeps its header fixed", async () => {
  const { LARGE_VIEW_DIALOG_CONTENT } = await import("./dialogLayout.ts");
  assert.equal(LARGE_VIEW_DIALOG_CONTENT.width, "95vw");
  assert.equal(LARGE_VIEW_DIALOG_CONTENT.maxWidth, "95vw");
  assert.equal(LARGE_VIEW_DIALOG_CONTENT.height, "90vh");
  assert.equal(LARGE_VIEW_DIALOG_CONTENT.overflow, "hidden");
  assert.equal(LARGE_VIEW_DIALOG_CONTENT.flexDirection, "column");
});
