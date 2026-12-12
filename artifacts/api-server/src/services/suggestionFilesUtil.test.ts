import { test } from "node:test";
import assert from "node:assert/strict";
import { renderChangeSet } from "./suggestionFilesUtil.js";
import type { SuggestionFile } from "../../../../shared/types/codeSuggestion.js";

const file = (over: Partial<SuggestionFile>): SuggestionFile => ({
  seq: 0,
  op: "edit",
  filePath: "web/src/Header.js",
  content: "export const Header = 1;",
  hunks: null,
  sourceBlobSha: "s",
  diff: null,
  resolved: true,
  applyStatus: "applied",
  applyError: null,
  linesAdded: 1,
  linesRemoved: 1,
  ...over,
});

test("ranking is told, as a fact, when an edit was applied to a different real path", () => {
  const text = renderChangeSet([
    file({ applyDetail: { originalPath: "src/Header.js", chosenPath: "web/src/Header.js", repairKind: "path", repairOutcome: "fixed" } }),
  ]);
  assert.match(text, /^--- edit web\/src\/Header\.js ---\n\(Kandryn note: the agent aimed at src\/Header\.js, which does not exist\. This edit was applied to web\/src\/Header\.js, where it matched exactly\.\)\n/);
});

test("no note when the path was not repaired", () => {
  assert.equal(renderChangeSet([file({})]), "--- edit web/src/Header.js ---\nexport const Header = 1;");
  assert.doesNotMatch(renderChangeSet([file({ applyDetail: { originalPath: "a", pathCandidates: ["b"] } })]), /Kandryn note/);
});
