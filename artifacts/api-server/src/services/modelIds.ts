/**
 * Every provider model id the server sends, and nothing else.
 *
 * One file because a retired id in a dozen places is how one provider
 * retirement became a dozen broken features at once (run 48: generation,
 * ranking and review all failed on the same id). `modelIds.guard.test.ts`
 * fails the build when an id string appears anywhere else in the server.
 *
 * Ids live in server code and logs only. Nothing here may reach a user-facing
 * string: a failure is described by `failureCopy`, never by naming a model.
 *
 * Pure: no database, no logger, no network.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { parseClaudeId } from "./modelUpdateCore.js";

/** The Sonnet line's current model, which replaced the one retired on 2026-11-30. */
const SONNET = "claude-sonnet-5-5";

/** Raptia's default generation model. A project may pin another (0030). */
export const GENERATION_MODEL = SONNET;
/** Fovea's default generation model. A project may pin another (0030). */
export const OPENAI_GENERATION_MODEL = "gpt-4o";
/** Synthesia: ranks the candidates. */
export const RANKING_MODEL = SONNET;
/** The change planner. */
export const PLANNING_MODEL = SONNET;
/** Veria: the post-commit review and its remediation draft. */
export const REVIEW_MODEL = SONNET;
/** Narratia: the runbook. */
export const RUNBOOK_MODEL = SONNET;
/** Generated tests for a committed change. */
export const TESTS_MODEL = SONNET;
/** Breaking an epic or story into children. */
export const BREAKDOWN_MODEL = SONNET;
/** Domain extraction (0052). */
export const DOMAIN_EXTRACTION_MODEL = SONNET;
/** The Sequence Guard impact narrative. */
export const SEQUENCE_IMPACT_MODEL = SONNET;
/** The screen mockup (PV-1 step 2). */
export const SCREEN_MOCKUP_MODEL = SONNET;
/** The behavior table (change preview step 3). */
export const BEHAVIOR_TABLE_MODEL = SONNET;

/** The model Aegis scans with by default. */
export const AEGIS_MODEL = "claude-fable-5";

/**
 * The model Aegis falls back to for an organisation on zero data retention.
 *
 * The default Aegis model is a Covered Model: it requires 30-day data
 * retention, and an Anthropic organisation configured for zero data retention
 * gets a 400 on every request to it. That is precisely the configuration a
 * regulated customer is most likely to have, so without a fallback the
 * security scan is unavailable to exactly the buyers who need it most. This
 * fallback carries elevated cybersecurity safeguards, is not retention-gated,
 * and costs half as much.
 */
export const AEGIS_ZDR_MODEL = "claude-opus-5";

/**
 * Retired ids and what replaces each. A project's pinned model (0030) is free
 * text saved before the retirement, so a stored pin can still name one; it is
 * mapped here at read time and never rewritten in the database.
 */
export const RETIRED_MODEL_REPLACEMENTS: Readonly<Record<string, string>> = {
  "claude-sonnet-4-5": SONNET,
  "claude-sonnet-4-5-20250929": SONNET,
};

/** The id to send for a stored id: its replacement when it is retired, else itself. */
export function replaceRetiredModel(id: string): { model: string; retired: boolean } {
  const replacement = Object.prototype.hasOwnProperty.call(RETIRED_MODEL_REPLACEMENTS, id)
    ? RETIRED_MODEL_REPLACEMENTS[id]
    : undefined;
  return replacement ? { model: replacement, retired: true } : { model: id, retired: false };
}

/**
 * The request fields that keep a call thinking-off on the model it is sent to.
 *
 * Every caller here was written for a model that did not think unless asked.
 * The current Sonnet thinks by default when `thinking` is omitted, which spends
 * the output budget on thinking and puts a thinking block first in `content`.
 * `{type: "disabled"}` is a 400 on it; `between_tools` is the documented way to
 * turn thinking off there, and every OTHER model rejects that value, so it is
 * sent only for the Sonnet line from the current version on. A pinned model of
 * another kind gets exactly the request it got before. The SDK version in use
 * predates the value, hence the cast, kept to this one place.
 *
 * Keyed on the line and version rather than the exact id, because the model
 * update job (0055) can move a purpose to a Sonnet this code has never seen.
 * For such a model this is a prediction, not a fact: the smoke test sends this
 * exact shape before any switch, so a newer Sonnet that refused it would fail
 * the test and never be switched to.
 */
export function thinkingOffFor(model: string): { thinking?: Anthropic.ThinkingConfigParam } {
  const p = parseClaudeId(model);
  const offSwitch = p != null && p.line === "sonnet" && (p.major > 5 || (p.major === 5 && p.minor >= 5));
  if (!offSwitch) return {};
  return { thinking: { type: "between_tools" } as unknown as Anthropic.ThinkingConfigParam };
}

/**
 * Every purpose a model is chosen for. The settings row, the environment
 * override (`MODEL_<PURPOSE>`, upper case) and the default below are all keyed
 * on these names.
 */
export const MODEL_PURPOSES = [
  "generation",
  "openai_generation",
  "ranking",
  "planning",
  "review",
  "runbook",
  "tests",
  "breakdown",
  "domain_extraction",
  "sequence_impact",
  "screen_mockup",
  "behavior_table",
  "aegis",
  "aegis_zdr",
] as const;
export type ModelPurpose = (typeof MODEL_PURPOSES)[number];

export interface ModelDefault {
  provider: "anthropic" | "openai";
  modelId: string;
  /** Seeded into `model_settings.fallback_ids`. Ordered. */
  fallbackIds: string[];
  /** Seeded into `model_settings.auto_update`. */
  autoUpdate: boolean;
}

const anthropic = (modelId: string, autoUpdate = true, fallbackIds: string[] = []): ModelDefault => ({
  provider: "anthropic",
  modelId,
  fallbackIds,
  autoUpdate,
});

/**
 * The default for each purpose: what getModel returns with no environment
 * override and no settings row, and what the model update job seeds the table
 * from on its first run. The ONLY model ids left in code.
 *
 * Fallbacks are seeded empty for every Claude purpose on purpose. A fallback is
 * a judgement a person should make (it may change cost, retention and
 * behaviour); the first change the job makes puts the previous id at the front
 * automatically, and a retirement on the Sonnet line is covered by the update
 * rule, since a newer Sonnet exists by the time an old one retires. The OpenAI
 * purpose gets one, because its update rule can never fire (see
 * modelUpdateCore) and failover is its only automatic route.
 *
 * The two security scan purposes never update automatically: a different model
 * changes what the gate blocks, and the zero-retention one must stay a model a
 * zero-retention organisation can call, which a check run with Kandryn's own
 * key cannot verify.
 */
export const MODEL_DEFAULTS: Readonly<Record<ModelPurpose, ModelDefault>> = {
  generation: anthropic(GENERATION_MODEL),
  openai_generation: { provider: "openai", modelId: OPENAI_GENERATION_MODEL, fallbackIds: ["gpt-4.1"], autoUpdate: true },
  ranking: anthropic(RANKING_MODEL),
  planning: anthropic(PLANNING_MODEL),
  review: anthropic(REVIEW_MODEL),
  runbook: anthropic(RUNBOOK_MODEL),
  tests: anthropic(TESTS_MODEL),
  breakdown: anthropic(BREAKDOWN_MODEL),
  domain_extraction: anthropic(DOMAIN_EXTRACTION_MODEL),
  sequence_impact: anthropic(SEQUENCE_IMPACT_MODEL),
  screen_mockup: anthropic(SCREEN_MOCKUP_MODEL),
  behavior_table: anthropic(BEHAVIOR_TABLE_MODEL),
  aegis: anthropic(AEGIS_MODEL, false),
  aegis_zdr: anthropic(AEGIS_ZDR_MODEL, false),
};

/**
 * The purposes whose model must never move to a newer one on its own, whatever
 * their settings row says. Both security purposes (SEC-1): a scan's findings
 * are compared with earlier scans and with the baseline scan, and a model that
 * changed underneath them would make that comparison mean nothing. Before
 * SEC-1 only the zero-retention one was locked; the default was merely seeded
 * with auto-update off, which a settings row could turn back on.
 */
export const NEVER_AUTO_UPDATE: ReadonlySet<ModelPurpose> = new Set(["aegis", "aegis_zdr"]);

/** The ids in use, for the health output an admin reads in logs. No network call. */
export function modelIdsInUse(): Record<string, string> {
  return {
    generation: GENERATION_MODEL,
    openaiGeneration: OPENAI_GENERATION_MODEL,
    ranking: RANKING_MODEL,
    planning: PLANNING_MODEL,
    review: REVIEW_MODEL,
    runbook: RUNBOOK_MODEL,
    tests: TESTS_MODEL,
    breakdown: BREAKDOWN_MODEL,
    domainExtraction: DOMAIN_EXTRACTION_MODEL,
    sequenceImpact: SEQUENCE_IMPACT_MODEL,
    screenMockup: SCREEN_MOCKUP_MODEL,
    behaviorTable: BEHAVIOR_TABLE_MODEL,
    aegis: AEGIS_MODEL,
    aegisZdr: AEGIS_ZDR_MODEL,
  };
}
