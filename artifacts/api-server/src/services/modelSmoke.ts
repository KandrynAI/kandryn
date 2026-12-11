/**
 * One small real call per purpose, run by the scheduled model check (0055)
 * before it moves a purpose to a model, and before it clears a purpose a call
 * flagged as failing.
 *
 * Each test sends the purpose's real request SHAPE (the provider, the
 * thinking setting `thinkingOffFor` would send that model, a system prompt
 * where the purpose uses one, the response format for the OpenAI agent) with a
 * low output ceiling, asks the model to echo a tiny built-in fixture, and parses
 * the reply with the purpose's REAL schema or parser. It passes only if the call
 * succeeds and the reply parses. It does not judge quality: it proves the id is
 * served to this key, the request is accepted, and a reply of the shape the
 * caller expects comes back.
 *
 * Always Kandryn's own key, from `platformModelKey`. Never throws.
 */
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { logger } from "../lib/logger.js";
import { thinkingOffFor, type ModelPurpose } from "./modelIds.js";
import { BreakdownSchema, ModelOutputSchema, OUTPUT_CONTRACT, ScorePairSchema, TestGenSchema } from "./aiService.js";
import { ReviewSchema } from "./veriaService.js";
import { ChangePlanSchema } from "./planningService.js";
import { parseExtraction } from "./domainExtractCore.js";
import { ImpactAnalysisSchema } from "./sequenceImpact.js";
import { ReplySchema as MockupReplySchema } from "./preview/mockupCore.js";
import { parseFileScan } from "./aegisService.js";
import { checkBehaviorRows, parseBehaviorReply } from "./preview/behaviorTableCore.js";

/** Per call. Several may run inside one dispatcher tick, which has 300 s in all. */
export const SMOKE_TIMEOUT_MS = 20_000;

const dim = { score: 80, weight: 1, verdict: "adequate", reason: "" };
const breakdown = { correctness: dim, readability: dim, minimalDiff: dim, conventions: dim, acCoverage: dim };

interface SmokeSpec {
  /** The fixture the model is asked to return verbatim. A string means plain text. */
  fixture: unknown;
  /** The purpose's own parser. Throws, or returns false, when the reply is not usable. */
  parse: (raw: string) => boolean;
  /** Whether the purpose sends a system prompt, and which. */
  system?: string;
  /** Whether the purpose's real calls send `thinkingOffFor(model)`. The security scans do not. */
  thinkingOff: boolean;
  maxTokens: number;
}

/** The JSON between the first `{` and the last `}`, the tolerant reading most callers use. */
function json(raw: string): unknown {
  const stripped = raw.replace(/^```(?:json)?\s*/m, "").replace(/\s*```$/m, "").trim();
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  return JSON.parse(start >= 0 && end > start ? stripped.slice(start, end + 1) : stripped);
}

const generation: SmokeSpec = {
  fixture: { explanation: "ok", files: [{ op: "create", path: "smoke.txt", content: "ok" }] },
  parse: (raw) => ModelOutputSchema.safeParse(json(raw)).success,
  system: OUTPUT_CONTRACT,
  thinkingOff: true,
  maxTokens: 512,
};

const securityScan: SmokeSpec = {
  fixture: { summary: "ok", findings: [], gateReason: "" },
  // The scan schema defaults every field, so any JSON object parses; the echoed
  // summary is what shows the model actually answered the request.
  parse: (raw) => parseFileScan(raw, "smoke.ts").summary === "ok",
  thinkingOff: false,
  // The real scan's own ceiling: the security models think on every call, so
  // a lower one can leave no room for the reply at all.
  maxTokens: 2000,
};

export const SMOKE_SPECS: Readonly<Record<ModelPurpose, SmokeSpec>> = {
  generation,
  openai_generation: generation,
  ranking: {
    fixture: { suggestionA: breakdown, suggestionB: breakdown },
    parse: (raw) => ScorePairSchema.safeParse(json(raw)).success,
    thinkingOff: true,
    maxTokens: 1024,
  },
  planning: {
    fixture: { files: [{ op: "edit", path: "smoke.ts", rationale: "ok" }] },
    parse: (raw) => ChangePlanSchema.safeParse(json(raw)).success,
    thinkingOff: true,
    maxTokens: 512,
  },
  review: {
    fixture: { summary: "ok", acCoverage: { covered: [], missed: [], partial: [] }, findings: [] },
    parse: (raw) => ReviewSchema.safeParse(json(raw)).success,
    thinkingOff: true,
    maxTokens: 512,
  },
  runbook: {
    fixture: "ok",
    parse: (raw) => raw.trim().length > 0,
    thinkingOff: true,
    maxTokens: 256,
  },
  tests: {
    fixture: { testCases: [{ title: "ok" }], testScript: { filePath: "smoke.test.ts", code: "ok" } },
    parse: (raw) => TestGenSchema.safeParse(json(raw)).success,
    thinkingOff: true,
    maxTokens: 512,
  },
  breakdown: {
    fixture: { children: [{ itemType: "task", title: "ok" }] },
    parse: (raw) => BreakdownSchema.safeParse(json(raw)).success,
    thinkingOff: true,
    maxTokens: 512,
  },
  domain_extraction: {
    fixture: { statements: [{ kind: "rule", statement: "ok", cites: ["T1"] }] },
    parse: (raw) => parseExtraction(raw, new Set(["T1"])).rules.length === 1,
    thinkingOff: true,
    maxTokens: 512,
  },
  sequence_impact: {
    fixture: { summary: "ok", risks: [], affectedItems: [], affectedFiles: [], alternative: "ok" },
    parse: (raw) => ImpactAnalysisSchema.safeParse(json(raw)).success,
    system: "You explain the likely consequences of running a work item early. Reply with JSON only.",
    thinkingOff: true,
    maxTokens: 512,
  },
  screen_mockup: {
    fixture: { screens: [{ path: "smoke.html", before: null, after: { bodyHtml: "<p>ok</p>" } }] },
    parse: (raw) => MockupReplySchema.safeParse(json(raw)).success,
    thinkingOff: true,
    maxTokens: 512,
  },
  behavior_table: {
    fixture: {
      rows: [
        {
          scenario: "ok",
          before: { value: "ok", basis: "expected" },
          after: { value: "ok", basis: "expected" },
          criterion: 1,
          files: ["smoke.ts"],
        },
      ],
      assumptions: [],
    },
    // The real parser and the real row checks: the row survives only if the
    // shape, the criterion and the cited path all came back intact.
    parse: (raw) =>
      checkBehaviorRows(parseBehaviorReply(raw), [{ n: 1, text: "ok" }], ["smoke.ts"]).rows[0]?.criterion === 1,
    thinkingOff: true,
    maxTokens: 512,
  },
  aegis: securityScan,
  aegis_zdr: securityScan,
};

export function smokePrompt(spec: Pick<SmokeSpec, "fixture">): string {
  return typeof spec.fixture === "string"
    ? `This is a connectivity check. Reply with exactly the word ${spec.fixture} and nothing else.`
    : `This is a connectivity check. Reply with exactly this JSON object and nothing else, no code fence:\n${JSON.stringify(spec.fixture)}`;
}

/** Run one purpose's smoke test against one model id. True only on a successful call whose reply parsed. */
export async function smokeTest(purpose: ModelPurpose, modelId: string, apiKey: string): Promise<boolean> {
  const spec = SMOKE_SPECS[purpose];
  const prompt = smokePrompt(spec);
  try {
    let text: string;
    if (purpose === "openai_generation") {
      const client = new OpenAI({ apiKey, timeout: SMOKE_TIMEOUT_MS, maxRetries: 0 });
      const res = await client.chat.completions.create({
        model: modelId,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: OUTPUT_CONTRACT },
          { role: "user", content: prompt },
        ],
      });
      text = res.choices[0]?.message?.content ?? "";
    } else {
      const client = new Anthropic({ apiKey, timeout: SMOKE_TIMEOUT_MS, maxRetries: 0 });
      const message = await client.messages.create({
        model: modelId,
        ...(spec.thinkingOff ? thinkingOffFor(modelId) : {}),
        max_tokens: spec.maxTokens,
        ...(spec.system ? { system: spec.system } : {}),
        messages: [{ role: "user", content: prompt }],
      });
      if (message.stop_reason === "refusal" || message.stop_reason === "max_tokens") return false;
      text = message.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
    }
    const passed = spec.parse(text);
    if (!passed) logger.warn({ purpose, model: modelId }, "Model smoke test: reply did not parse");
    return passed;
  } catch (err) {
    logger.warn({ purpose, model: modelId, err }, "Model smoke test failed");
    return false;
  }
}
