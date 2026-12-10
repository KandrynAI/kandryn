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
