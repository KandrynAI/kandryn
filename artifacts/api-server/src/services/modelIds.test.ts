import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GENERATION_MODEL,
  RETIRED_MODEL_REPLACEMENTS,
  modelIdsInUse,
  replaceRetiredModel,
  thinkingOffFor,
} from "./modelIds.js";
import Anthropic from "@anthropic-ai/sdk";
import { AIOrchestrator } from "./aiService.js";

const RETIRED = "claude-sonnet-4-5";
const REPLACEMENT = "claude-sonnet-5-5";

test("no id in use is a retired one", () => {
  for (const [purpose, id] of Object.entries(modelIdsInUse())) {
    assert.ok(!(id in RETIRED_MODEL_REPLACEMENTS), `${purpose} uses retired ${id}`);
  }
  assert.equal(GENERATION_MODEL, REPLACEMENT);
});

test("a stored retired id maps to its replacement", () => {
  assert.deepEqual(replaceRetiredModel(RETIRED), { model: REPLACEMENT, retired: true });
  assert.deepEqual(replaceRetiredModel("claude-sonnet-4-5-20250929"), { model: REPLACEMENT, retired: true });
});

test("a current id, or an unknown one, is sent as it is", () => {
  for (const id of [REPLACEMENT, "claude-opus-5-5", "gpt-4o", "something-else"]) {
    assert.deepEqual(replaceRetiredModel(id), { model: id, retired: false });
  }
  // An inherited property name is not a mapping.
  assert.deepEqual(replaceRetiredModel("toString"), { model: "toString", retired: false });
});

test("a project pinned to the retired id generates with its replacement, thinking off", async (t) => {
  // Capture the request the real orchestrator sends, with the SDK's create
  // stubbed. The reply opens with a thinking block, the shape the current
  // model can return, so this also proves the text is read by block type.
  const sent: Array<Record<string, unknown>> = [];
  const original = Anthropic.Messages.prototype.create;
  t.after(() => {
    Anthropic.Messages.prototype.create = original;
  });
  Anthropic.Messages.prototype.create = (async (params: Record<string, unknown>) => {
    sent.push(params);
    return {
      stop_reason: "end_turn",
      content: [
        { type: "thinking", thinking: "", signature: "s" },
        { type: "text", text: '{"explanation":"x","files":[{"op":"create","path":"a.ts","content":"1"}]}' },
      ],
    };
  }) as unknown as typeof original;

  const orch = new AIOrchestrator({ anthropicApiKey: "k", claudeModel: RETIRED });
  const callClaude = (orch as unknown as { callClaude: (p: string) => Promise<{ explanation: string }> }).callClaude.bind(orch);
  const out = await callClaude("prompt");

  assert.equal(out.explanation, "x");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].model, REPLACEMENT);
  assert.deepEqual(sent[0].thinking, { type: "between_tools" });
  assert.equal("temperature" in sent[0], false);

  const pinnedOther = new AIOrchestrator({ anthropicApiKey: "k", claudeModel: "claude-opus-5-5" });
  await (pinnedOther as unknown as { callClaude: (p: string) => Promise<unknown> }).callClaude("prompt");
  assert.equal(sent[1].model, "claude-opus-5-5");
  assert.equal("thinking" in sent[1], false);
});

test("thinking is turned off only on the model that accepts the off switch", () => {
  assert.deepEqual(thinkingOffFor(REPLACEMENT), { thinking: { type: "between_tools" } });
  // Every other model rejects `between_tools`; a pinned one gets the request it got before.
  for (const id of ["claude-opus-5-5", "claude-fable-5", "claude-sonnet-5"]) {
    assert.deepEqual(thinkingOffFor(id), {});
  }
});

test("the thinking-off switch follows the Sonnet line from the current version on", () => {
  // A newer Sonnet the job may move to gets the same switch; whether it really
  // accepts it is what the smoke test proves before any move.
  assert.deepEqual(thinkingOffFor("claude-sonnet-6"), { thinking: { type: "between_tools" } });
  assert.deepEqual(thinkingOffFor("claude-sonnet-5-6"), { thinking: { type: "between_tools" } });
  for (const id of ["claude-sonnet-5", "claude-sonnet-4-6", "claude-opus-6", "gpt-4o", "anything"]) {
    assert.deepEqual(thinkingOffFor(id), {}, id);
  }
});

test("every purpose has a default; the two security purposes never auto-update", async () => {
  const { MODEL_DEFAULTS, MODEL_PURPOSES, NEVER_AUTO_UPDATE } = await import("./modelIds.js");
  assert.deepEqual(Object.keys(MODEL_DEFAULTS).sort(), [...MODEL_PURPOSES].sort());
  assert.equal(MODEL_DEFAULTS.aegis.autoUpdate, false);
  assert.equal(MODEL_DEFAULTS.aegis_zdr.autoUpdate, false);
  assert.ok(NEVER_AUTO_UPDATE.has("aegis_zdr"));
  for (const p of MODEL_PURPOSES) {
    if (p !== "aegis" && p !== "aegis_zdr") assert.equal(MODEL_DEFAULTS[p].autoUpdate, true, p);
  }
  assert.equal(MODEL_DEFAULTS.generation.modelId, GENERATION_MODEL);
});

test("a provider call's error is rethrown unchanged after the flag check", async () => {
  const { onModelError } = await import("./modelSettings.js");
  const err = Object.assign(new Error("overloaded"), { status: 529 });
  await assert.rejects(Promise.reject(err).catch(onModelError("m")), (e) => e === err);
});
