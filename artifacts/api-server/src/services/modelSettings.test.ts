import { test } from "node:test";
import assert from "node:assert/strict";
import { createModelResolver, envKey, MODEL_CACHE_MS, type ModelResolverDeps } from "./modelSettings.js";
import { MODEL_DEFAULTS } from "./modelIds.js";

// Opaque strings, not real ids: these tests are about the ORDER of the three
// sources, not about any model.

function deps(over: Partial<ModelResolverDeps> & { clock?: { t: number } } = {}) {
  const clock = over.clock ?? { t: 0 };
  const calls = { rows: 0, listed: 0 };
  const d: ModelResolverDeps = {
    loadRows: async () => {
      calls.rows++;
      return [{ purpose: "ranking", modelId: "row-model" }];
    },
    loadListed: async () => {
      calls.listed++;
      return ["listed-pin"];
    },
    env: () => ({}),
    now: () => clock.t,
    ...over,
  };
  return { d, calls, clock };
}

test("getModel: the environment override wins, then the row, then the default", async () => {
  const { d } = deps({ env: () => ({ [envKey("ranking")]: " env-model " }) });
  assert.equal(await createModelResolver(d).getModel("ranking"), "env-model");

  const { d: d2 } = deps();
  const r2 = createModelResolver(d2);
  assert.equal(await r2.getModel("ranking"), "row-model");
  // No row for this purpose: its default from modelIds.ts.
  assert.equal(await r2.getModel("review"), MODEL_DEFAULTS.review.modelId);
});

test("the environment key is MODEL_ and the purpose in upper case", () => {
  assert.equal(envKey("aegis_zdr"), "MODEL_AEGIS_ZDR");
  assert.equal(envKey("openai_generation"), "MODEL_OPENAI_GENERATION");
});

test("rows are read once per 60 seconds per instance", async () => {
  const { d, calls, clock } = deps();
  const r = createModelResolver(d);
  await r.getModel("ranking");
  await r.getModel("review");
  clock.t = MODEL_CACHE_MS - 1;
  await r.getModel("planning");
  assert.equal(calls.rows, 1);
  clock.t = MODEL_CACHE_MS;
  await r.getModel("ranking");
  assert.equal(calls.rows, 2);
  // An explicit invalidation reads again at once.
  r.invalidate();
  await r.getModel("ranking");
  assert.equal(calls.rows, 3);
});

test("a database error returns the defaults and never throws", async () => {
  const { d, calls, clock } = deps({
    loadRows: async () => {
      calls.rows++;
      throw new Error("connection refused");
    },
  });
  const r = createModelResolver(d);
  assert.equal(await r.getModel("ranking"), MODEL_DEFAULTS.ranking.modelId);
  // The failure is cached too, so a dead database is not hit on every call.
  assert.equal(await r.getModel("ranking"), MODEL_DEFAULTS.ranking.modelId);
  assert.equal(calls.rows, 1);
  clock.t = MODEL_CACHE_MS;
  assert.equal(await r.getModel("ranking"), MODEL_DEFAULTS.ranking.modelId);
  assert.equal(calls.rows, 2);
});

test("a blank row value is ignored and the default used", async () => {
  const { d } = deps({ loadRows: async () => [{ purpose: "ranking", modelId: "  " }] });
  assert.equal(await createModelResolver(d).getModel("ranking"), MODEL_DEFAULTS.ranking.modelId);
});

test("a pin the provider still lists is used as it is", async () => {
  const { d } = deps();
  assert.equal(await createModelResolver(d).resolvePinned("generation", "listed-pin"), "listed-pin");
});

test("a pin the provider no longer lists resolves to the purpose's current model", async () => {
  const { d } = deps({ loadRows: async () => [{ purpose: "generation", modelId: "row-model" }] });
  assert.equal(await createModelResolver(d).resolvePinned("generation", "gone-pin"), "row-model");
});

test("with no list yet, or a list that cannot be read, a pin is trusted", async () => {
  const { d } = deps({ loadListed: async () => null });
  assert.equal(await createModelResolver(d).resolvePinned("generation", "any-pin"), "any-pin");
  const { d: d2 } = deps({
    loadListed: async () => {
      throw new Error("down");
    },
  });
  assert.equal(await createModelResolver(d2).resolvePinned("generation", "any-pin"), "any-pin");
});

test("no pin resolves to the purpose's model", async () => {
  const { d } = deps({ loadRows: async () => [{ purpose: "generation", modelId: "row-model" }] });
  const r = createModelResolver(d);
  assert.equal(await r.resolvePinned("generation", null), "row-model");
  assert.equal(await r.resolvePinned("generation", " "), "row-model");
});
