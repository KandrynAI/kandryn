/**
 * M-3a hard rule: every other language takes exactly the path it took before.
 * The generation, planning, ranking, review and runbook prompts for every
 * stack Kandryn supported before M generation must equal, byte for byte, what
 * they were before M-3a (`__fixtures__/otherStackPrompts.json`, captured on
 * the earlier code). A failure here means an M change leaked.
 */
process.env.DATABASE_URL ??= "postgres://unused@127.0.0.1:1/unused";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { otherStackPrompts } = await import("./otherStackPrompts.js");
const before = JSON.parse(readFileSync(new URL("./__fixtures__/otherStackPrompts.json", import.meta.url), "utf8")) as Record<string, string>;

test("every prompt for every other stack is byte-identical to before M-3a", () => {
  const now = otherStackPrompts();
  assert.deepEqual(Object.keys(now).sort(), Object.keys(before).sort());
  for (const [key, text] of Object.entries(before)) {
    assert.ok(now[key] === text, `${key} changed (first difference at character ${firstDiff(now[key] ?? "", text)})`);
  }
});

function firstDiff(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}
