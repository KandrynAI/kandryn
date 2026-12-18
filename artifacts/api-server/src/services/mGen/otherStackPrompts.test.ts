/**
 * M-3a hard rule: every other language takes exactly the path it took before.
 * The generation, planning, ranking, review and runbook prompts for every
 * stack Kandryn supported before M generation must equal, byte for byte, what
 * they were before M-3a (`__fixtures__/otherStackPrompts.json`: the SHA-256
 * and length of each, captured on the earlier code). A failure here means an
 * M change leaked into another stack.
 */
process.env.DATABASE_URL ??= "postgres://unused@127.0.0.1:1/unused";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { fingerprint, otherStackPrompts, repairPrompts } = await import("./otherStackPrompts.build.test.js");
const before = JSON.parse(readFileSync(new URL("./__fixtures__/otherStackPrompts.json", import.meta.url), "utf8")) as Record<
  string,
  { sha256: string; length: number }
>;

test("every prompt for every other stack is byte-identical to before M-3a", () => {
  const now = otherStackPrompts();
  assert.deepEqual(Object.keys(now).sort(), Object.keys(before).sort());
  const changed = Object.keys(before).filter((k) => JSON.stringify(fingerprint(now[k])) !== JSON.stringify(before[k]));
  assert.deepEqual(changed, [], `changed: ${changed.join(", ")}`);
});

test("the fixture covers generation, planning, ranking, review and the runbook for every stack", () => {
  const stacks = new Set(Object.keys(before).map((k) => k.split("/")[0]));
  for (const s of stacks) {
    if (s === "contract" || s === "any") continue;
    for (const p of ["generation", "plan_generation", "planner", "planner_retry", "ranking_pair", "ranking_list", "runbook"]) {
      assert.ok(before[`${s}/${p}`], `${s}/${p}`);
    }
  }
  assert.ok(stacks.size >= 13);
  assert.ok(before["any/review"] && before["contract/output"]);
});

test("the edit and path repair prompts outside M are byte-identical to before the M repair variant", () => {
  const pinned = JSON.parse(readFileSync(new URL("./__fixtures__/repairPrompts.json", import.meta.url), "utf8")) as Record<
    string,
    { sha256: string; length: number }
  >;
  const now = repairPrompts();
  assert.deepEqual(Object.keys(now).sort(), Object.keys(pinned).sort());
  const changed = Object.keys(pinned).filter((k) => JSON.stringify(fingerprint(now[k])) !== JSON.stringify(pinned[k]));
  assert.deepEqual(changed, [], `changed: ${changed.join(", ")}`);
});
