import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { RANK_FAILURE_AGENT, SynthesisEngine, pickAutoCommit, type EmitEvent } from "./aiService.js";
import { prepareEvent, type EmitInput } from "./runEventCore.js";
import { describeFailure, storedFailures } from "./failureCopy.js";
import { runFailedText } from "./emailService.js";
import type { CodeSuggestion } from "../../../../shared/types/codeSuggestion.js";
import type { StackProfile } from "../stack/detector.js";

/**
 * When ranking fails, say so; never invent a score.
 *
 * The ranking call used to fall back to `score = suggestions.length - i`, so a
 * lone candidate read as 1/10 and was still Recommended. These tests drive the
 * REAL SynthesisEngine with only the provider call stubbed (no network, no
 * database), then pin the pieces around it: auto-commit, the stored failure
 * list across a regeneration, and the run-failed email.
 */

const STACK: StackProfile = {
  language: "typescript",
  frontend: "react",
  backend: "nodejs",
  database: "postgresql",
  testFramework: "node:test",
  packageManager: "pnpm",
};

function sug(agent: CodeSuggestion["agent"]): CodeSuggestion {
  return {
    agent,
    files: [{ seq: 0, op: "create", filePath: `src/${agent}.ts`, content: "export {};\n", resolved: true, applyStatus: "applied", linesAdded: 1, linesRemoved: 0 }],
    valid: true,
    stats: { filesChanged: 1, added: 1, removed: 0 },
    explanation: "",
    language: "typescript",
    coherence: null,
  } as CodeSuggestion;
}

const realCreate = Anthropic.Messages.prototype.create;
let calls = 0;
function rankingThrows(err: Error): void {
  calls = 0;
  (Anthropic.Messages.prototype as { create: unknown }).create = async () => {
    calls++;
    throw err;
  };
}
afterEach(() => {
  (Anthropic.Messages.prototype as { create: unknown }).create = realCreate;
});

function collect(): { events: ReturnType<typeof prepareEvent>[]; onEvent: EmitEvent } {
  const events: ReturnType<typeof prepareEvent>[] = [];
  return { events, onEvent: (e: EmitInput) => events.push(prepareEvent(e)) };
}

const outOfCredit = () =>
  Object.assign(new Error('400 {"type":"error","error":{"message":"Your credit balance is too low"}}'), { status: 400 });

for (const agents of [["claude"], ["claude", "openai"]] as const) {
  test(`ranking failure with ${agents.length} candidate(s): unscored, recorded, stage.failed emitted`, async () => {
    rankingThrows(outOfCredit());
    const { events, onEvent } = collect();
    const engine = new SynthesisEngine({ anthropicApiKey: "sk-test" });
    const { suggestions, failure } = await engine.synthesize(agents.map(sug), STACK, undefined, onEvent);

    // Both the pair breakdown and the simple scoring were tried before giving up.
    assert.equal(calls, agents.length === 2 ? 2 : 1);

    // No number, no recommendation, no breakdown, and agent order kept.
    assert.deepEqual(suggestions.map((s) => s.agent), [...agents]);
    for (const s of suggestions) {
      assert.equal(s.score, undefined);
      assert.equal(s.recommendation, undefined);
      assert.equal(s.scoreBreakdown, null);
      assert.equal(s.scoreNarrative, null);
    }

    // The failure, classified, under ranking's own name.
    assert.equal(failure?.agent, RANK_FAILURE_AGENT);
    assert.equal(failure?.code, "out_of_credit");

    // The timeline says the rank stage failed, with a code and never the message.
    const rank = events.filter((e) => e?.type === "stage.failed");
    assert.equal(rank.length, 1);
    assert.equal(rank[0]?.agent, "synthesia");
    // M-3c: plus safe facts only, the status class and the request size.
    const { requestChars, ...rest } = (rank[0]?.data ?? {}) as Record<string, unknown>;
    assert.deepEqual(rest, { stage: "rank", reason: "out_of_credit", statusClass: "4xx" });
    assert.equal(typeof requestChars, "number");
    assert.ok(!JSON.stringify(events).includes("credit balance"));

    // Auto-commit takes nothing from an unscored list.
    assert.equal(pickAutoCommit(suggestions), null);
  });
}

test("a ranking reply that is not a list counts as a failure, not as score 0", async () => {
  (Anthropic.Messages.prototype as { create: unknown }).create = async () => ({
    content: [{ type: "text", text: '{"score": 9}' }],
  });
  const { suggestions, failure } = await new SynthesisEngine({ anthropicApiKey: "sk-test" }).synthesize([sug("claude")], STACK);
  assert.equal(suggestions[0].score, undefined);
  assert.equal(failure?.code, "format_error");
});

test("a scored ranking reports no failure and keeps its recommendation", async () => {
  (Anthropic.Messages.prototype as { create: unknown }).create = async () => ({
    content: [{ type: "text", text: '[{"score": 8, "recommendation": "fine"}]' }],
  });
  const { suggestions, failure } = await new SynthesisEngine({ anthropicApiKey: "sk-test" }).synthesize([sug("claude")], STACK);
  assert.equal(failure, null);
  assert.equal(suggestions[0].score, 8);
  assert.equal(suggestions[0].recommendation, "Recommended");
  assert.equal(pickAutoCommit(suggestions)?.agent, "claude");
});

test("auto-commit refuses an unscored suggestion even if it is marked Recommended", () => {
  const unscored = { ...sug("claude"), recommendation: "Recommended" };
  assert.equal(pickAutoCommit([unscored]), null);
  const scored = { ...sug("claude"), score: 7, recommendation: "Recommended" };
  assert.equal(pickAutoCommit([scored]), scored);
  const incoherent = { ...scored, coherence: { findings: [], skipped: [], score: 0.4, status: "failed" as const } };
  assert.equal(pickAutoCommit([incoherent]), null);
});

// ---------------------------------------------------------------------------
// Agent failures across a regeneration
// ---------------------------------------------------------------------------

test("stored failures are replaced on each generation: saved, then cleared, then the new one", () => {
  // First attempt: Raptia failed, the rank did not run.
  const first = storedFailures([{ agent: "claude", code: "timed_out" }]);
  assert.deepEqual(first, [{ agent: "claude", code: "timed_out" }]);
  // Regeneration where every agent succeeded: the column is cleared.
  assert.equal(storedFailures([]), null);
  // Regeneration where Fovea failed and ranking failed: only this attempt's.
  assert.deepEqual(
    storedFailures([
      { agent: "openai", code: "rate_limited" },
      { agent: RANK_FAILURE_AGENT, code: "provider_error" },
    ]),
    [
      { agent: "openai", code: "rate_limited" },
      { agent: RANK_FAILURE_AGENT, code: "provider_error" },
    ],
  );
  // Never the message.
  const withMessage = storedFailures([{ agent: "claude", code: "unknown", message: "SELECT * FROM users" } as never]);
  assert.deepEqual(withMessage, [{ agent: "claude", code: "unknown" }]);
});

test("failures are written in the one function both generation paths call, and nowhere else", () => {
  const src = readFileSync(new URL("./runService.ts", import.meta.url), "utf8");
  const writes = [...src.matchAll(/agentFailures:/g)].map((m) => m.index ?? -1);
  assert.equal(writes.length, 1, "exactly one write of runs.agent_failures");

  const start = src.indexOf("async function generateAndPersistSuggestions(");
  const end = src.indexOf("\nexport async function executeRun(");
  assert.ok(start >= 0 && end > start);
  assert.ok(writes[0] > start && writes[0] < end, "the write is inside generateAndPersistSuggestions");

  // And it is unconditional, so a clean regeneration clears the old list.
  assert.match(src, /await db\.update\(runsTable\)\.set\(\{ agentFailures: storedFailures\(allFailures\) \}\)/);
  // Both generation paths go through it.
  assert.equal([...src.matchAll(/await generateAndPersistSuggestions\(\{/g)].length, 2);
});

// ---------------------------------------------------------------------------
// The run-failed email
// ---------------------------------------------------------------------------

test("the run-failed email for a database error carries no SQL, no id and no raw message", () => {
  const raw =
    'Failed query: select "id", "user_id" from "runs" where "user_id" = $1\nparams: user_2xQ9AbCdEfGh — relation "runs" does not exist';
  const failure = describeFailure("database_error");
  const text = runFailedText({ itemTitle: "Check the policy exists", runId: 48, failure });

  assert.ok(text.includes(`Reason: ${failure.sentence}`));
  assert.ok(text.includes(`What to do: ${failure.action}`));
  assert.match(text, /\/runs\/48$/m);
  for (const needle of ["Failed query", "select", "user_id", "user_2xQ9AbCdEfGh", "params", "relation", raw]) {
    assert.ok(!text.includes(needle), `email must not contain ${JSON.stringify(needle)}`);
  }
});
