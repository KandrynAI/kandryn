import { test } from "node:test";
import assert from "node:assert/strict";
import { retrievalModeLabel } from "./retrievalMode.ts";

test("every stored retrieval mode reads as words, never the raw value", () => {
  assert.equal(retrievalModeLabel("graph"), "repository graph");
  assert.equal(retrievalModeLabel("keyword"), "keyword search");
  assert.equal(retrievalModeLabel("code_index"), "routine index");
  for (const odd of [undefined, null, "", "something_else", 3]) assert.equal(retrievalModeLabel(odd), "not recorded");
});
