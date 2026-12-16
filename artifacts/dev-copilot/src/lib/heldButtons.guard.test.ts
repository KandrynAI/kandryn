/**
 * When someone else holds the review, the security scan or the runbook on a
 * run, the run page shows "<name> is doing this now" above a still, disabled
 * button, the same as commit. A spinner there would say the viewer's own
 * request is running, which it is not. A `.tsx` cannot be imported by this
 * runner, so the source is read as text: the held state must travel as its
 * own `held` prop and never be folded into a section's spinner flag.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { busyReason } from "./capabilities.ts";

const here = dirname(fileURLToPath(import.meta.url));
const page = readFileSync(join(here, "..", "pages", "run-detail.tsx"), "utf8");
const diff = readFileSync(join(here, "..", "components", "diff", "DiffViewer.tsx"), "utf8");

test("the held text names the holder, as commit does", () => {
  for (const action of ["review", "security", "runbook"] as const) {
    assert.equal(busyReason({ [action]: { by: "Dana Lee", byMe: false, since: "x" } }, action), "Dana Lee is doing this now.");
    assert.equal(busyReason({ [action]: { by: "Dana Lee", byMe: true, since: "x" } }, action), null);
  }
});

test("each section gets the hold as its own prop, never as its spinner flag", () => {
  assert.match(page, /<HeldNote text=\{heldBy\("review"\)\} \/>/);
  assert.match(page, /<HeldNote text=\{heldBy\("security"\)\} \/>/);
  assert.match(page, /<HeldNote text=\{heldBy\("runbook"\)\} \/>/);
  assert.match(page, /reviewing=\{reviewing\} held=\{heldBy\("review"\) != null\}/);
  assert.match(page, /scanning=\{aegisLoading\} held=\{heldBy\("security"\) != null\}/);
  assert.match(page, /loading=\{narratiaLoading\} held=\{heldBy\("runbook"\) != null\}/);
  assert.match(page, /reviewHeld=\{heldBy\("review"\) != null\}/);
  assert.doesNotMatch(page, /(reviewing|scanning|loading)=\{[^}]*heldBy\(/);
});

test("a held button is disabled and its branch draws no spinner", () => {
  for (const held of page.matchAll(/if \(held\) \{[\s\S]*?\n {4}\}/g)) {
    assert.match(held[0], /disabled/);
    assert.doesNotMatch(held[0], /animate-spin|bmblink/);
  }
  const aegisHeld = page.match(/held \? \(\s*<button className="bm-ghost" disabled>[^]*?<\/button>\s*\)/);
  assert.ok(aegisHeld, "the Aegis running state shows a still button when held");
  assert.doesNotMatch(aegisHeld[0], /animate-spin|bmblink/);
  assert.equal((page.match(/if \(held\) \{/g) ?? []).length, 2, "Veria and Narratia each have a held branch");
  for (const flag of ["reviewing || held", "scanning || held", "loading || held"]) {
    assert.ok(page.includes(`disabled={${flag}}`), flag);
  }
  assert.ok(diff.includes("disabled={reviewing || reviewHeld}"));
});
