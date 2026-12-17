import { test } from "node:test";
import assert from "node:assert/strict";
import { graphFailureText } from "./graphStatusView.ts";

test("a failed index reads as the sentence, the action and the reference", () => {
  assert.equal(
    graphFailureText({
      error: "The indexing service could not build an index for this repository.",
      failure: { code: "graph_extract_failed", sentence: "The indexing service could not build an index for this repository.", action: "Rebuild the index." },
      reference: "a1b2c3d4e5f6",
    }),
    "The indexing service could not build an index for this repository. Rebuild the index. Reference a1b2c3d4e5f6.",
  );
});

test("nothing stored reads as nothing", () => {
  assert.equal(graphFailureText(null), null);
  assert.equal(graphFailureText({ error: null, failure: null, reference: null }), null);
});
