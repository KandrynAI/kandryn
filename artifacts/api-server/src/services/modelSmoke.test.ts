import { test } from "node:test";
import assert from "node:assert/strict";

// modelSmoke imports planningService, which imports @workspace/db; nothing here connects.
process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/test";

const { SMOKE_SPECS, smokePrompt } = await import("./modelSmoke.js");
const { MODEL_PURPOSES } = await import("./modelIds.js");

test("every purpose has a smoke test", () => {
  assert.deepEqual(Object.keys(SMOKE_SPECS).sort(), [...MODEL_PURPOSES].sort());
});

test("each fixture, returned verbatim, passes the purpose's own parser", () => {
  // The smoke test asks the model to echo its fixture. If the fixture did not
  // satisfy the real schema, every candidate would fail and no switch could
  // ever happen; this proves the bar is the parser, not the fixture.
  for (const purpose of MODEL_PURPOSES) {
    const spec = SMOKE_SPECS[purpose];
    const reply = typeof spec.fixture === "string" ? spec.fixture : JSON.stringify(spec.fixture);
    assert.equal(spec.parse(reply), true, purpose);
    // And inside the code fence a model often adds anyway.
    if (typeof spec.fixture !== "string") assert.equal(spec.parse("```json\n" + reply + "\n```"), true, `${purpose} fenced`);
  }
});

test("a reply that does not parse fails the test", () => {
  for (const purpose of MODEL_PURPOSES) {
    const spec = SMOKE_SPECS[purpose];
    if (typeof spec.fixture === "string") {
      assert.equal(spec.parse("   "), false, purpose);
      continue;
    }
    let passed: boolean;
    try {
      passed = spec.parse('{"unexpected": true}');
    } catch {
      passed = false;
    }
    assert.equal(passed, false, purpose);
  }
});

test("the prompt carries the fixture", () => {
  assert.match(smokePrompt({ fixture: { a: 1 } }), /\{"a":1\}/);
  assert.match(smokePrompt({ fixture: "ok" }), /word ok/);
});
