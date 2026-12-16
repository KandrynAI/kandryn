import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FAILURE_CODES,
  FAILURE_COPY,
  DeclinedError,
  classifyAgentFailure,
  classifyRunError,
  describeFailure,
  describePathRepair,
  publicAgentFailures,
  publicRun,
  throwIfDeclined,
  APPLY_REASON_COPY,
  describeApplyReason,
} from "./failureCopy.js";

/** An SDK-shaped error: a status and a class name, like the provider clients throw. */
function sdkError(status: number, message: string, name = "APIError"): Error {
  const e = new Error(message) as Error & { status: number };
  e.status = status;
  e.name = name;
  return e;
}

const SQL_AND_ID =
  'Failed query: update "runs" set "agent_failures" = $1 where "runs"."id" = $2\nparams: [],48 — user_2qXkPz9AbCdEfGhIjKlMnOp';

test("every code has a sentence and an action, both non-empty and fixed", () => {
  assert.ok(FAILURE_CODES.length >= 9);
  for (const code of FAILURE_CODES) {
    const c = describeFailure(code);
    assert.equal(c.code, code);
    assert.ok(c.sentence.length > 10, code);
    assert.ok(c.action.length > 5, code);
    assert.equal(c.sentence, FAILURE_COPY[code].sentence);
  }
});

test("the starting codes carry the agreed sentences", () => {
  const expected: Record<string, string> = {
    no_credentials: "No agent key is available for this run.",
    rate_limited: "The agent service was busy and refused the request.",
    timed_out: "The agent took too long and was stopped.",
    output_too_large: "The change was too large for one response.",
    format_error: "The agent's reply could not be read.",
    did_not_apply: "The proposed edit did not apply cleanly to the file.",
    provider_error: "The agent service returned an error.",
    database_error: "Kandryn could not reach its database.",
    unknown: "The agent stopped for a reason Kandryn could not identify.",
  };
  for (const [code, sentence] of Object.entries(expected)) {
    assert.equal(describeFailure(code).sentence, sentence, code);
  }
});

test("an unknown or missing code reads as unknown", () => {
  for (const v of [undefined, null, "", "nonsense", 42, { code: "rate_limited" }, "__proto__", "toString"]) {
    assert.equal(describeFailure(v).code, "unknown", String(v));
  }
});

test("each agent failure shape maps to its code", () => {
  const cases: Array<[unknown, string]> = [
    [new Error("Could not resolve authentication method. Expected either apiKey or authToken to be set."), "no_credentials"],
    [new Error("The OPENAI_API_KEY environment variable is missing or empty; either provide it, or instantiate the client"), "no_credentials"],
    [sdkError(401, '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}'), "invalid_credentials"],
    [sdkError(401, "401 Incorrect API key provided: sk-proj-****abcd."), "invalid_credentials"],
    [sdkError(400, "400 Your credit balance is too low to access the API."), "out_of_credit"],
    [sdkError(429, "429 You exceeded your current quota, please check your plan and billing details."), "out_of_credit"],
    [sdkError(429, "429 Rate limit reached for requests"), "rate_limited"],
    [sdkError(529, '529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'), "rate_limited"],
    [sdkError(0, "Request timed out.", "APIConnectionTimeoutError"), "timed_out"],
    [new Error("Claude's reply hit the 16384-token ceiling and was cut off mid-JSON."), "output_too_large"],
    [sdkError(400, "400 prompt is too long: 210000 tokens > 200000 maximum"), "input_too_large"],
    [Object.assign(new Error("[{ \"code\": \"too_small\" }]"), { name: "ZodError" }), "format_error"],
    [new SyntaxError("Unexpected token } in JSON at position 12"), "format_error"],
    [new Error("Claude returned non-text block"), "format_error"],
    [sdkError(500, "500 Internal server error"), "provider_error"],
    [new Error("Connection error."), "provider_error"],
    [new Error(SQL_AND_ID), "database_error"],
    [Object.assign(new Error("boom"), { cause: { code: "57P01" } }), "database_error"],
    [new Error("timeout exceeded when trying to connect"), "database_error"],
    [new Error("something nobody has seen before"), "unknown"],
    [undefined, "unknown"],
  ];
  for (const [input, code] of cases) {
    assert.equal(classifyAgentFailure(input), code, String(input instanceof Error ? input.message : input));
  }
});

test("each run-level error written by Kandryn maps to its code", () => {
  const cases: Array<[string, string]> = [
    ["No agent produced a suggestion.\n\nclaude: rate_limited", "no_agent_output"],
    ["No suggestion could be applied to the repository.\n\nsearch block not found", "did_not_apply"],
    ["Work item not found", "work_item_missing"],
    ["No repository is connected to this run's project.", "no_repository"],
    ["Repository needs reconfiguration — no URL is set.", "repo_unconfigured"],
    ["Kandryn could not read acme/app. Check that the saved credentials still have access to it.", "repo_unreadable"],
    ["No GitHub credentials are available for this repository. Ask an admin.", "git_no_credentials"],
    ["No Azure Repos credentials are available for this repository.", "git_no_credentials"],
    ["Bad credentials - https://docs.github.com/rest", "git_auth"],
    ["The branch changed while this run was in progress. src/a.ts moved (sha).", "stale_branch"],
    ["Run timed out (no result recorded within 20 minutes).", "run_timed_out"],
    ["Run was never started (the browser closed before execution began). Run it again.", "never_started"],
    ["Item closed in Jira", "item_closed"],
    [SQL_AND_ID, "database_error"],
    ["Regeneration failed", "unknown"],
  ];
  for (const [input, code] of cases) assert.equal(classifyRunError(input), code, input);
  assert.equal(classifyRunError(null), "unknown");
});

test("no output ever contains the raw input string", () => {
  const inputs = [
    SQL_AND_ID,
    "401 Incorrect API key provided: sk-proj-****abcd.",
    "No agent produced a suggestion.\n\nclaude: 400 Your credit balance is too low",
    "a wholly novel failure text 7f3a",
  ];
  for (const raw of inputs) {
    for (const copy of [describeFailure(classifyRunError(raw)), describeFailure(classifyAgentFailure(new Error(raw)))]) {
      const shown = `${copy.code} ${copy.sentence} ${copy.action}`;
      assert.ok(!shown.includes(raw), raw);
    }
  }
});

test("SQL text and a user id in an error never reach the sentence or the action", () => {
  const run = publicRun({ id: 48, error: SQL_AND_ID, agentFailures: null });
  const shown = JSON.stringify({ error: run.error, failure: run.failure, agentFailures: run.agentFailures });
  for (const fragment of ["Failed query", "update", '"runs"', "$1", "params", "user_2qXkPz9AbCdEfGhIjKlMnOp"]) {
    assert.ok(!shown.includes(fragment), fragment);
  }
  assert.equal(run.error, "Kandryn could not reach its database.");
  assert.equal(run.failure?.code, "database_error");
});

test("publicRun keeps every other field and clears a null error", () => {
  const run = publicRun({ id: 7, status: "succeeded", error: null, agentFailures: null });
  assert.equal(run.id, 7);
  assert.equal(run.status, "succeeded");
  assert.equal(run.error, null);
  assert.equal(run.failure, null);
  assert.equal(run.agentFailures, null);
});

test("old agent-failure rows show unknown and never their message", () => {
  const out = publicAgentFailures([
    { agent: "claude", message: SQL_AND_ID },
    { agent: "openai", code: "rate_limited" },
    { agent: "<script>", code: "rate_limited" },
    "garbage",
  ]);
  assert.deepEqual(
    out?.map((f) => [f.agent, f.code]),
    [
      ["claude", "unknown"],
      ["openai", "rate_limited"],
    ],
  );
  assert.ok(!JSON.stringify(out).includes("Failed query"));
  assert.ok(!JSON.stringify(out).includes("message"));
  assert.equal(publicAgentFailures(null), null);
});

test("a model the provider does not know reads as model_unavailable, never a transient error", () => {
  const copy = describeFailure("model_unavailable");
  assert.equal(copy.sentence, "The agent model for this step is no longer available.");
  assert.equal(copy.action, "Contact Kandryn support.");
  const cases: unknown[] = [
    // What the Anthropic SDK throws for a retired id: NotFoundError, status 404.
    sdkError(404, '404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-x"}}', "NotFoundError"),
    // OpenAI's shape for the same thing.
    sdkError(404, "404 The model `gpt-x` does not exist or you do not have access to it.", "NotFoundError"),
    // A stored message with no status left on it.
    new Error('404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-x"}}'),
    new Error("Error code: model_not_found"),
    // OpenAI's SDK puts the code on the error, not always in the message.
    Object.assign(sdkError(404, "404 The requested resource was not found"), { code: "model_not_found" }),
  ];
  for (const err of cases) assert.equal(classifyAgentFailure(err), "model_unavailable", String(err));
  // The copy names no model and no vendor, whatever the error said.
  assert.doesNotMatch(`${copy.sentence} ${copy.action}`, /claude|gpt|anthropic|openai/i);
  // A 404 that is not about a model (a git read, a page push) is not this.
  assert.equal(classifyAgentFailure(sdkError(404, "Not Found - https://docs.github.com/rest/repos/contents", "HttpError")), "provider_error");
  // Other provider errors are unchanged.
  assert.equal(classifyAgentFailure(sdkError(500, "500 Internal server error")), "provider_error");
  assert.equal(classifyAgentFailure(sdkError(400, "400 invalid_request_error")), "provider_error");
});

test("a model the provider would not serve: support for Kandryn's key, the admin for the customer's own", async () => {
  const { forKeySource, publicRun, publicAgentFailures, describeFailure } = await import("./failureCopy.js");
  assert.equal(forKeySource("model_unavailable", "kandryn"), "model_unavailable");
  assert.equal(forKeySource("model_unavailable", "personal"), "model_no_access");
  assert.equal(forKeySource("model_unavailable", "workspace"), "model_no_access");
  // A run from before the source was recorded keeps the general sentence.
  assert.equal(forKeySource("model_unavailable", null), "model_unavailable");
  // Every other code is untouched.
  assert.equal(forKeySource("rate_limited", "personal"), "rate_limited");

  const copy = describeFailure("model_no_access");
  assert.match(copy.action, /workspace admin/);
  assert.doesNotMatch(`${copy.sentence} ${copy.action}`, /support|anthropic|openai|claude|gpt/i);

  const agents = publicAgentFailures([{ agent: "claude", code: "model_unavailable" }], "workspace");
  assert.equal(agents?.[0].code, "model_no_access");
  const run = publicRun({ error: null, agentFailures: [{ agent: "claude", code: "model_unavailable" }], agentKeySource: "kandryn" });
  assert.equal(run.agentFailures?.[0].code, "model_unavailable");
});

// ---------------------------------------------------------------------------
// B5: a declined reply, in each SDK's real shape
// ---------------------------------------------------------------------------

/** An Anthropic Messages API reply that declined: HTTP 200, empty content. */
const ANTHROPIC_DECLINED = {
  id: "msg_013Zva2CMHLNnXjNJJKqJ2EF",
  type: "message",
  role: "assistant",
  model: "a-model",
  content: [],
  stop_reason: "refusal",
  stop_sequence: null,
  stop_details: { type: "refusal", category: "cyber", explanation: null },
  usage: { input_tokens: 2095, output_tokens: 0 },
};

/** An OpenAI chat completion stopped by its content filter. */
const OPENAI_FILTERED = {
  id: "chatcmpl-1",
  object: "chat.completion",
  created: 1765400000,
  model: "a-model",
  choices: [{ index: 0, message: { role: "assistant", content: null, refusal: null }, logprobs: null, finish_reason: "content_filter" }],
  usage: { prompt_tokens: 10, completion_tokens: 0, total_tokens: 10 },
};

test("declined: both SDKs' declined replies throw, and classify as declined with its own copy", () => {
  for (const reply of [ANTHROPIC_DECLINED, OPENAI_FILTERED]) {
    let thrown: unknown;
    try {
      throwIfDeclined(reply);
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof DeclinedError);
    assert.equal(classifyAgentFailure(thrown), "declined");
  }
  assert.deepEqual(describeFailure("declined"), {
    code: "declined",
    sentence: "The agent declined this request.",
    action: "Review the wording of the work item, then re-run.",
  });
});

test("declined: a normal reply, or one cut off at the ceiling, is not a decline", () => {
  throwIfDeclined({ ...ANTHROPIC_DECLINED, stop_reason: "end_turn", content: [{ type: "text", text: "{}" }] });
  throwIfDeclined({ ...ANTHROPIC_DECLINED, stop_reason: "max_tokens" });
  throwIfDeclined({ ...OPENAI_FILTERED, choices: [{ ...OPENAI_FILTERED.choices[0], finish_reason: "stop" }] });
  throwIfDeclined(null);
  throwIfDeclined(undefined);
});

test("declined: the thrown message names the stop reason only, never reply text", () => {
  try {
    throwIfDeclined(ANTHROPIC_DECLINED);
  } catch (err) {
    assert.equal((err as Error).message, "The provider declined the request (stop reason refusal).");
  }
});

// --- why one file did not apply (0058) --------------------------------------

test("each stored apply reason has its agreed sentence and the re-run action", () => {
  const expected: Record<string, string> = {
    no_match: "The agent's edit quoted text that is not in the file.",
    multiple_matches: "The agent's edit quoted text that appears more than once in the file.",
    overlap: "Two parts of the agent's edit touched the same lines.",
    missing_file: "The agent tried to change a file that does not exist.",
    create_exists: "The agent tried to create a file that already exists.",
    repair_failed: "The agent's edit did not match the file, and one automatic correction did not fix it.",
  };
  assert.deepEqual(Object.keys(APPLY_REASON_COPY).sort(), Object.keys(expected).sort());
  for (const [reason, sentence] of Object.entries(expected)) {
    assert.deepEqual(describeApplyReason(reason), { reason, sentence, action: "Re-run this item." });
  }
});

test("other, null and unknown reasons give no copy, so the page keeps its generic wording", () => {
  assert.equal(describeApplyReason("other"), null);
  assert.equal(describeApplyReason(null), null);
  assert.equal(describeApplyReason(undefined), null);
  assert.equal(describeApplyReason("toString"), null);
  assert.equal(describeApplyReason("no such reason"), null);
});

test("the apply reason copy names no model or vendor and has no em dash", () => {
  for (const { sentence, action } of Object.values(APPLY_REASON_COPY)) {
    assert.doesNotMatch(`${sentence} ${action}`, /claude|anthropic|openai|gpt|sonnet|—/i);
  }
});

test("describePathRepair: the moved line on an applied file", () => {
  const copy = describePathRepair(
    { originalPath: "src/components/Header.js", chosenPath: "eligibility-ui/src/components/Header.js", pathCandidates: ["eligibility-ui/src/components/Header.js"] },
    null,
  );
  assert.equal(
    copy.moved,
    "The agent aimed at src/components/Header.js. That file does not exist. The edit was applied to eligibility-ui/src/components/Header.js, where it matched.",
  );
  assert.equal(copy.similar, null, "no similar-files line on an applied file");
});

test("describePathRepair: the similar-files line under missing_file, only when there are candidates", () => {
  assert.deepEqual(describePathRepair({ originalPath: "a.js", pathCandidates: ["x/a.js", "y/a.jsx"] }, "missing_file"), {
    moved: null,
    similar: "Similar files: x/a.js, y/a.jsx",
  });
  assert.deepEqual(describePathRepair({ pathCandidates: [] }, "missing_file"), { moved: null, similar: null });
  assert.deepEqual(describePathRepair({ pathCandidates: ["x"] }, "no_match"), { moved: null, similar: null });
});

test("describePathRepair tolerates old and malformed details", () => {
  for (const d of [null, undefined, "x", 3, [], { originalPath: 1, chosenPath: {} }, { pathCandidates: "x" }]) {
    assert.deepEqual(describePathRepair(d, "missing_file"), { moved: null, similar: null });
  }
  const text = JSON.stringify(describePathRepair({ originalPath: "a", chosenPath: "b", pathCandidates: ["c"] }, "missing_file"));
  assert.doesNotMatch(text, /Claude|OpenAI|Anthropic|GPT|\u2014/i);
});

test("a run's stored security scan leaves the server normalized: info is an observation, the claim time is dropped (SEC-1)", () => {
  const stored = {
    summary: "",
    findings: [
      { id: "aegis-001", severity: "info", owasp: "Other", filePath: "a.css", title: "Uses a variable", detail: "", remediation: "" },
      { id: "aegis-002", severity: "info", owasp: "Other", filePath: "a.css", title: "Uses a token", detail: "", remediation: "" },
    ],
    criticalCount: 0,
    highCount: 0,
    mediumCount: 0,
    lowCount: 0,
    gateDecision: "approved",
    gateReason: "2 finding(s) across 1 file(s), none critical/high.",
    claimedAt: "2026-12-01T00:00:00Z",
    generatedAt: "2026-12-01T00:00:00Z",
  };
  const out = publicRun({ error: null, agentFailures: null, securityScan: stored }) as unknown as {
    securityScan: { findings: unknown[]; observations: unknown[]; gateReason: string; claimedAt?: string };
  };
  assert.equal(out.securityScan.findings.length, 0);
  assert.equal(out.securityScan.observations.length, 2);
  assert.equal(out.securityScan.gateReason, "Approved: no new findings.");
  assert.equal(out.securityScan.claimedAt, undefined);
  assert.equal(stored.findings.length, 2, "the stored row is not rewritten");
  // A run with no scan is untouched.
  assert.equal("securityScan" in publicRun({ error: null, agentFailures: null }), false);
});

test("commit_file_changed: plain words, offers Regenerate, and carries no path or patch text", () => {
  const f = describeFailure("commit_file_changed");
  assert.equal(f.code, "commit_file_changed");
  assert.match(f.sentence, /changed or removed in the repository after the run read it/);
  assert.match(f.sentence, /Nothing was committed/);
  assert.match(f.action, /^Regenerate/);
  assert.doesNotMatch(f.sentence + f.action, /sha|search block|moved \(/i);
});

test("stale_branch: a stored auto-commit refusal reads in plain words, never the raw reason", () => {
  const f = describeFailure(classifyRunError("The branch changed while this run was in progress. src/a.ts moved (search block not found)."));
  assert.equal(f.code, "stale_branch");
  assert.doesNotMatch(f.sentence, /src\/a\.ts|search block/);
});
