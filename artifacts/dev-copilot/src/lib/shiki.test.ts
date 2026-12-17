// M-1: an M routine is shown as plain text. `.m` has no grammar entry, so the
// diff viewer renders it unhighlighted rather than guessing Objective-C or
// MATLAB. Everything else keeps its grammar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { langForPath } from "./shiki.ts";

test("an M routine is plain text", () => {
  assert.equal(langForPath("Packages/Sample/Routines/ZZA.m"), null);
  assert.equal(langForPath("_ZZA.m"), null);
});

test("other languages keep their grammar", () => {
  assert.equal(langForPath("src/a.ts"), "typescript");
  assert.equal(langForPath("Program.cs"), "csharp");
  assert.equal(langForPath("main.go"), "go");
});
