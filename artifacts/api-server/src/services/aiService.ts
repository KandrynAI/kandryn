import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { z } from "zod/v4";
import { buildPrompt, buildPlanPrompt } from "../stack/prompts.js";
import { describeStack } from "./stackPromptBuilder.js";
import { logger } from "../lib/logger.js";
import { statsFor, countLines, renderChangeSet } from "./suggestionFilesUtil.js";
import { applyHunks, applyErrorMessage, type Hunk } from "./patchService.js";
import { computeFileDiff } from "./diffService.js";
import type { DevCopilotTask } from "../../../../shared/types/task.js";
import type { CodeSuggestion, SuggestionFile } from "../../../../shared/types/codeSuggestion.js";
import type { ChangePlan } from "../../../../shared/types/changePlan.js";
import type { CoherenceResult } from "../../../../shared/types/coherence.js";
import type { StackProfile } from "../stack/detector.js";
import { timelineAgent, type EmitInput } from "./runEventCore.js";
import { classifyAgentFailure, throwIfDeclined, type FailureCode } from "./failureCopy.js";
import { thinkingOffFor } from "./modelIds.js";
import { getModel, onModelError, resolvePinnedModel } from "./modelSettings.js";

/**
 * Timeline hook (0044). Injected rather than imported so this module keeps
 * knowing nothing about `runId` or the database — `runEventCore` is pure, and a
 * caller with no interest in the timeline passes nothing. Observe-only: a hook
 * that throws would be a caller's bug, and one that is absent changes nothing.
 */
export type EmitEvent = (event: EmitInput) => void;

/**
 * Reads a source file (content + blob SHA) so the orchestrator can apply edit
 * hunks at generation time. Injected by the caller (backed by GitService); when
 * absent, `edit`/`delete` targets cannot be resolved and the suggestion is
 * marked invalid.
 */
export type FileReader = (path: string) => Promise<{ content: string; sha: string } | null>;

// ---------------------------------------------------------------------------
// Language detection
// ---------------------------------------------------------------------------

const EXT_TO_LANGUAGE: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  java: "java",
  cs: "csharp",
  go: "go",
  rs: "rust",
  rb: "ruby",
  php: "php",
  cpp: "cpp",
  c: "c",
  html: "html",
  css: "css",
  scss: "scss",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  xml: "xml",
  sql: "sql",
  sh: "bash",
  bash: "bash",
};

function detectLanguage(filePath: string): string {
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  return EXT_TO_LANGUAGE[ext] ?? ext ?? "plaintext";
}

// ---------------------------------------------------------------------------
// JSON extraction — strips markdown code fences if present
// ---------------------------------------------------------------------------

function extractJson<T>(raw: string): T {
  const stripped = raw
    .replace(/^```(?:json)?\s*/m, "")
    .replace(/\s*```$/m, "")
    .trim();
  return JSON.parse(stripped) as T;
}

// ---------------------------------------------------------------------------
// Suggestion schema from models
// ---------------------------------------------------------------------------

// Operation-based edits (Phase 1). Generation emits one file, but the shape is
// N-file so Phase 2 is additive.
// `deviationReason` (Phase 2 PR2) is set by the model on a file it adds beyond
// the plan; null/absent for a planned file.
const FileOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("create"), path: z.string().min(1), content: z.string(), deviationReason: z.string().optional() }),
  z.object({
    op: z.literal("edit"),
    path: z.string().min(1),
    hunks: z
      .array(z.object({ search: z.string().min(1), replace: z.string() }))
      .min(1),
    deviationReason: z.string().optional(),
  }),
  z.object({ op: z.literal("delete"), path: z.string().min(1), deviationReason: z.string().optional() }),
]);

/**
 * The output contract, in words.
 *
 * Shared by both providers. It previously existed only in the OpenAI call's
 * system message, so Claude was asked for the same JSON with none of the same
 * instruction — an asymmetry that showed up as Claude dropping out of runs
 * with a schema-parse failure while OpenAI answered fine.
 */
export const OUTPUT_CONTRACT =
  "You are an expert software engineer. Respond with a single valid JSON object " +
  'matching: { "explanation": string, "files": FileOp[] } where each FileOp is ' +
  'one of { "op": "create", "path": string, "content": string }, ' +
  '{ "op": "edit", "path": string, "hunks": [{ "search": string, "replace": string }] }, ' +
  'or { "op": "delete", "path": string }. Follow the operation and hunk rules in the user message exactly.';

/** A corrected set of hunks for one file, after a search block failed to match. */
const RepairSchema = z.object({
  hunks: z.array(z.object({ search: z.string().min(1), replace: z.string() })).min(1),
});

export const ModelOutputSchema = z.object({
  explanation: z.string().default(""),
  files: z.array(FileOpSchema).min(1),
});

type FileOp = z.infer<typeof FileOpSchema>;
type ModelOutput = z.infer<typeof ModelOutputSchema>;

/**
 * An agent that threw instead of answering. Persisted on the run (0039) as
 * `{ agent, code }` only: `message` is the raw text, for the server log.
 */
export interface AgentFailure {
  agent: string;
  code: FailureCode;
  message: string;
}

/**
 * The name a RANKING failure is stored under in `runs.agent_failures`, beside
 * the generation agents' failures. It is not a generation agent, so the run
 * page reads this one entry as "not scored" rather than as a Failed tab.
 */
export const RANK_FAILURE_AGENT = "synthesia";

// ---------------------------------------------------------------------------
// Credentials type
// ---------------------------------------------------------------------------

export interface AICreds {
  anthropicApiKey?: string;
  openaiApiKey?: string;
  /** Per-provider generation model overrides (governance item 2). When unset,
   *  generation uses the provider defaults below. */
  claudeModel?: string;
  openaiModel?: string;
}

// Default generation models per provider live in modelIds.ts. A project may pin
// a specific version (projects.pinned_claude_model / pinned_openai_model); when
// unpinned those defaults apply.

// ---------------------------------------------------------------------------
// Mock providers
// ---------------------------------------------------------------------------

function mockExt(stack: StackProfile): string {
  return stack.language === "python" ? "py" : stack.language === "csharp" ? "cs" : stack.language === "java" ? "java" : "ts";
}

function mockAntiGravity(stack: StackProfile): ModelOutput {
  const lang = stack.language === "typescript" ? "TypeScript" : stack.language;
  return {
    explanation: `AntiGravity AI mock suggestion for ${lang} stack.`,
    files: [
      {
        op: "create",
        path: `src/suggestions/antiGravity.${mockExt(stack)}`,
        content: `// AntiGravity suggestion\n// Stack: ${stack.frontend}/${stack.backend}\nexport function antiGravitySuggestion(): void {\n  console.log('AntiGravity: ${lang} implementation');\n}`,
      },
    ],
  };
}

function mockCopilot(stack: StackProfile): ModelOutput {
  const lang = stack.language === "typescript" ? "TypeScript" : stack.language;
  return {
    explanation: `GitHub Copilot mock suggestion for ${lang} stack.`,
    files: [
      {
        op: "create",
        path: `src/suggestions/copilot.${mockExt(stack)}`,
        content: `// GitHub Copilot suggestion\n// Stack: ${stack.frontend}/${stack.backend}\nexport function copilotSuggestion(): void {\n  console.log('Copilot: ${lang} implementation');\n}`,
      },
    ],
  };
}

/**
 * Turn a model's file operations into a resolved change set (Phase 1): create
 * files carry full content; edits are applied against the current source (fetched
 * via the reader) and store the resolved content + source blob SHA; deletes carry
 * the source SHA for staleness. A suggestion is invalid if any file fails to
 * apply — invalid suggestions never reach Synthesia.
 */
/**
 * One corrective attempt for an edit whose search block did not match: given
 * the path, the real content and the text that was not found, return hunks
 * that do match, or null to give up.
 */
export type HunkRepair = (path: string, content: string, failedSearch: string) => Promise<Hunk[] | null>;

/**
 * Exported for the repair tests: this module imports no database, and the
 * retry is the one piece of generation whose behaviour is worth pinning
 * without a model in the loop.
 */
export async function resolveFileOps(
  ops: FileOp[],
  reader?: FileReader,
  planPaths?: Set<string>,
  repair?: HunkRepair,
): Promise<{ files: SuggestionFile[]; valid: boolean }> {
  const files: SuggestionFile[] = [];
  let valid = true;
  let seq = 0;

  for (const op of ops) {
    // A file is a deviation when the model flagged it, or (with a plan) when its
    // path is not among the planned files. Null for a planned file.
    const deviationReason =
      op.deviationReason ?? (planPaths && !planPaths.has(op.path) ? "Added outside the plan." : null);

    if (op.op === "create") {
      const d = computeFileDiff("", op.content);
      files.push({
        seq: seq++,
        op: "create",
        filePath: op.path,
        content: op.content,
        hunks: null,
        sourceBlobSha: null,
        diff: d.hunks,
        resolved: true,
        applyStatus: "applied",
        applyError: null,
        deviationReason,
        linesAdded: d.linesAdded,
        linesRemoved: d.linesRemoved,
      });
      continue;
    }

    const src = reader ? await reader(op.path) : null;

    if (op.op === "delete") {
      files.push({
        seq: seq++,
        op: "delete",
        filePath: op.path,
        content: "",
        hunks: null,
        sourceBlobSha: src?.sha ?? null,
        diff: null,
        resolved: true,
        applyStatus: "applied",
        applyError: null,
        deviationReason,
        linesAdded: 0,
        linesRemoved: src ? countLines(src.content) : 0,
      });
      continue;
    }

    // edit
    if (!src) {
      valid = false;
      files.push({
        seq: seq++,
        op: "edit",
        filePath: op.path,
        content: "",
        hunks: op.hunks,
        sourceBlobSha: null,
        diff: null,
        resolved: false,
        applyStatus: "failed",
        applyError: `File not found in the repository: ${op.path}. An edit must target an existing file.`,
        deviationReason,
        linesAdded: 0,
        linesRemoved: 0,
      });
      continue;
    }

    let res = applyHunks(src.content, op.hunks);
    let hunks = op.hunks;

    // A search block that is not in the file is the common generation error,
    // and it is recoverable: we hold the real content and know exactly which
    // text was missing, so the model can be told what it got wrong. Only
    // `no_match` is retried — `multiple_matches` and `overlap` mean the model
    // saw the file correctly and needs more context or fewer hunks, which a
    // re-ask of the same question does not supply.
    if (!res.ok && res.reason === "no_match" && repair) {
      const corrected = await repair(op.path, src.content, res.search);
      if (corrected) {
        const retry = applyHunks(src.content, corrected);
        if (retry.ok) {
          logger.info({ path: op.path }, "Edit repaired after a failed search block");
          res = retry;
          hunks = corrected;
        }
      }
    }

    if (res.ok) {
      const d = computeFileDiff(src.content, res.content);
      files.push({
        seq: seq++,
        op: "edit",
        filePath: op.path,
        content: res.content,
        hunks,
        sourceBlobSha: src.sha,
        diff: d.hunks,
        resolved: true,
        applyStatus: "applied",
        applyError: null,
        deviationReason,
        linesAdded: d.linesAdded,
        linesRemoved: d.linesRemoved,
      });
    } else {
      valid = false;
      files.push({
        seq: seq++,
        op: "edit",
        filePath: op.path,
        content: "",
        hunks: op.hunks,
        sourceBlobSha: src.sha,
        diff: null,
        resolved: false,
        applyStatus: "failed",
        applyError: applyErrorMessage(res, op.path),
        deviationReason,
        linesAdded: 0,
        linesRemoved: 0,
      });
    }
  }

  return { files, valid };
}

// ---------------------------------------------------------------------------
// AIOrchestrator
// ---------------------------------------------------------------------------

export class AIOrchestrator {
  private readonly anthropicApiKey: string | undefined;
  private readonly openaiApiKey: string | undefined;
  private readonly claudePin: string | undefined;
  private readonly openaiPin: string | undefined;
  /** Set by `models()`, once per orchestrator, so every call in a run uses the same pair. */
  private claudeModel = "";
  private openaiModel = "";
  private resolved: Promise<void> | null = null;

  constructor(creds?: AICreds) {
    this.anthropicApiKey = creds?.anthropicApiKey;
    this.openaiApiKey = creds?.openaiApiKey;
    this.claudePin = creds?.claudeModel;
    this.openaiPin = creds?.openaiModel;
  }

  /**
   * The two generation models: a project's pin (0030) when it has one, else
   * the purpose's current setting (0055). A retired or no-longer-listed pin
   * resolves to its replacement in `resolvePinnedModel`, which logs it; the
   * stored pin is left as it is. Never throws.
   */
  private models(): Promise<void> {
    this.resolved ??= Promise.all([
      resolvePinnedModel("generation", this.claudePin),
      resolvePinnedModel("openai_generation", this.openaiPin),
    ]).then(([claude, openai]) => {
      this.claudeModel = claude;
      this.openaiModel = openai;
    });
    return this.resolved;
  }

  /**
   * Ask every agent, and report both what came back and who did not answer.
   *
   * The failures are returned rather than only logged: a run that quietly
   * falls from two candidates to one loses the redundancy that covers a single
   * bad reply, and nobody downstream could previously tell that had happened.
   */
  async generateSuggestions(
    task: DevCopilotTask,
    codeContext: string,
    stack: StackProfile,
    fileReader?: FileReader,
    planInput?: { plan: ChangePlan; context: string },
    contextPack?: string | null,
    styleGuide?: string | null,
    onEvent?: EmitEvent,
  ): Promise<{ suggestions: CodeSuggestion[]; failures: AgentFailure[] }> {
    const taskFields = {
      title: task.title,
      description: task.description,
      acceptanceCriteria: task.acceptanceCriteria.join("\n"),
      contextPack,
      styleGuide,
    };
    // With a ready plan both agents implement the SAME plan (§2.1) — they compete
    // on implementation quality, not file selection. Without one, fall back to the
    // Phase 1 single-file prompt.
    const prompt = planInput
      ? buildPlanPrompt(taskFields, planInput.plan, planInput.context, stack)
      : buildPrompt(taskFields, codeContext, stack);
    const planPaths = planInput ? new Set(planInput.plan.files.map((f) => f.path)) : undefined;

    // Real agents. The AntiGravity/Copilot mocks return canned code, so they
    // are gated behind ENABLE_DEMO_AGENTS (default OFF) — persisted runs must
    // not let users commit canned suggestions (decision §10.3).
    await this.models();
    const jobs: Array<[Promise<ModelOutput>, CodeSuggestion["agent"]]> = [
      [this.callClaude(prompt), "claude"],
      [this.callOpenAI(prompt), "openai"],
    ];
    if (process.env.ENABLE_DEMO_AGENTS === "true") {
      jobs.push([Promise.resolve(mockAntiGravity(stack)), "antigravity"]);
      jobs.push([Promise.resolve(mockCopilot(stack)), "copilot"]);
    }

    // Both agents are already in flight, so "started" is emitted for both here
    // rather than per result — by the time `allSettled` resolves, the parallel
    // phase is over and a start event would be a lie about when it began.
    const modelOf = (agent: CodeSuggestion["agent"]): string | undefined =>
      agent === "claude" ? this.claudeModel : agent === "openai" ? this.openaiModel : undefined;
    for (const [, agent] of jobs) {
      onEvent?.({
        agent: timelineAgent(agent),
        type: "stage.started",
        data: { stage: "generate", model: modelOf(agent) },
      });
    }

    // Per-agent elapsed time. `.finally` preserves the value and the rejection,
    // so this only stamps a clock: without it both durations would read as the
    // slowest agent's, because every result is handled after allSettled.
    const startedAt = Date.now();
    const elapsed: number[] = [];
    const results = await Promise.allSettled(
      jobs.map(([p], i) => p.finally(() => { elapsed[i] = Date.now() - startedAt; })),
    );
    const suggestions: CodeSuggestion[] = [];
    const failures: AgentFailure[] = [];

    const mapped: Array<[(typeof results)[number], CodeSuggestion["agent"], number]> = results.map(
      (result, i) => [result, jobs[i][1], elapsed[i] ?? 0],
    );

    for (const [result, agent, durationMs] of mapped) {
      if (result.status === "fulfilled") {
        const output = result.value;
        // Resolve the model's operations into a change set: create files carry
        // content; edits are applied against current source. With a plan, files
        // outside it are flagged as deviations (§2.4).
        const { files, valid } = await resolveFileOps(output.files, fileReader, planPaths, (path, content, failedSearch) =>
          this.repairHunks(agent, path, content, failedSearch, styleGuide),
        );
        const primaryPath = files[0]?.filePath ?? "";
        // Record the exact model that generated this suggestion. Real agents map
        // to their provider's resolved (possibly pinned) model; mocks have none.
        const model =
          agent === "claude" ? this.claudeModel : agent === "openai" ? this.openaiModel : null;
        suggestions.push({
          agent,
          files,
          valid,
          stats: statsFor(files),
          explanation: output.explanation,
          language: detectLanguage(primaryPath),
          model,
        });

        // One event per file in the change set, then the stage. Paths, ops and
        // line counts only — never `content`, `hunks` or `diff`.
        for (const f of files) {
          onEvent?.({
            agent: timelineAgent(agent),
            type: "file.write",
            status: f.applyStatus === "failed" ? "warn" : "ok",
            data: {
              path: f.filePath,
              action: f.op === "create" ? "create" : f.op === "delete" ? "delete" : "modify",
              linesAdded: f.linesAdded,
              linesRemoved: f.linesRemoved,
              applyStatus: f.applyStatus,
            },
          });
        }
        onEvent?.({
          agent: timelineAgent(agent),
          type: valid ? "stage.completed" : "stage.failed",
          data: valid
            ? { stage: "generate", model: model ?? undefined }
            : { stage: "generate", reason: "changes_not_applicable" },
          durationMs,
        });
      } else {
        const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
        logger.error({ agent, err: result.reason }, `${agent} produced no suggestion`);
        failures.push({ agent, code: classifyAgentFailure(result.reason), message: message.slice(0, 500) });
        // A code, never `message`: a provider error can quote the prompt back.
        onEvent?.({
          agent: timelineAgent(agent),
          type: "stage.failed",
          data: { stage: "generate", reason: "model_error" },
          durationMs,
        });
      }
    }

    return { suggestions, failures };
  }

  private async callClaude(prompt: string): Promise<ModelOutput> {
    await this.models();
    const client = new Anthropic({ apiKey: this.anthropicApiKey });
    const message = await client.messages
      .create({
        model: this.claudeModel,
        ...thinkingOffFor(this.claudeModel),
        max_tokens: 16384,
        system: OUTPUT_CONTRACT,
        messages: [{ role: "user", content: prompt }],
      })
      .catch(onModelError(this.claudeModel));
    throwIfDeclined(message);

    // A truncated reply is unparseable JSON, and "invalid JSON" is a useless
    // thing to read in a log when the real cause is a change too large for the
    // token ceiling. Say which it was.
    if (message.stop_reason === "max_tokens") {
      throw new Error(
        `Claude's reply hit the ${16384}-token ceiling and was cut off mid-JSON. The change is probably too large for one response; plan fewer files.`,
      );
    }

    const block = message.content.find((b) => b.type === "text");
    if (!block || block.type !== "text") throw new Error("Claude returned non-text block");
    return ModelOutputSchema.parse(extractJson<unknown>(block.text));
  }

  /**
   * One corrective attempt after an edit's search block did not match.
   *
   * The model is told exactly what it got wrong and handed the real file, so
   * this is a different question from the one it already answered badly.
   * Bounded to a single attempt by the caller: a model that cannot anchor
   * against the file in front of it twice will not manage it on a third go,
   * and the failure is more useful than the latency.
   */
  private async repairHunks(
    agent: CodeSuggestion["agent"],
    path: string,
    content: string,
    failedSearch: string,
    styleGuide?: string | null,
  ): Promise<Hunk[] | null> {
    const style = styleGuide?.trim() ? `${styleGuide.trim()}\n\n` : "";
    const instruction =
      style +
      `An edit to ${path} could not be applied. This search block was not found in the file:\n\n` +
      `${failedSearch}\n\n` +
      `The file's current contents follow between the markers. Re-express the same intended change as ` +
      `hunks whose "search" text is copied EXACTLY from between those markers, each occurring exactly once.\n\n` +
      `<<<FILE ${path}>>>\n${content}\n<<<END FILE>>>\n\n` +
      `Respond with a single JSON object: { "hunks": [{ "search": string, "replace": string }] }`;

    try {
      await this.models();
      if (agent === "claude") {
        const message = await new Anthropic({ apiKey: this.anthropicApiKey }).messages.create({
          model: this.claudeModel,
          ...thinkingOffFor(this.claudeModel),
          max_tokens: 4096,
          system: "You correct a failed search/replace edit. Reply with JSON only.",
          messages: [{ role: "user", content: instruction }],
        });
        const block = message.content.find((b) => b.type === "text");
        if (!block || block.type !== "text") return null;
        return RepairSchema.parse(extractJson<unknown>(block.text)).hunks;
      }
      if (agent === "openai") {
        const res = await new OpenAI({ apiKey: this.openaiApiKey }).chat.completions.create({
          model: this.openaiModel,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: "You correct a failed search/replace edit. Reply with JSON only." },
            { role: "user", content: instruction },
          ],
        });
        return RepairSchema.parse(extractJson<unknown>(res.choices[0]?.message?.content ?? "{}")).hunks;
      }
      return null;
    } catch (err) {
      logger.warn({ agent, path, err }, "Edit repair attempt failed");
      return null;
    }
  }

  private async callOpenAI(prompt: string): Promise<ModelOutput> {
    await this.models();
    const client = new OpenAI({ apiKey: this.openaiApiKey });
    const response = await client.chat.completions.create({
      model: this.openaiModel,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You are an expert software engineer. Respond with a single valid JSON object " +
            'matching: { "explanation": string, "files": FileOp[] } where each FileOp is ' +
            'one of { "op": "create", "path": string, "content": string }, ' +
            '{ "op": "edit", "path": string, "hunks": [{ "search": string, "replace": string }] }, ' +
            'or { "op": "delete", "path": string }. Follow the operation and hunk rules in the user message exactly.',
        },
        { role: "user", content: prompt },
      ],
    }).catch(onModelError(this.openaiModel));
    throwIfDeclined(response);

    const text = response.choices[0]?.message?.content ?? "{}";
    return ModelOutputSchema.parse(extractJson<unknown>(text));
  }
}

// ---------------------------------------------------------------------------
// SynthesisEngine
// ---------------------------------------------------------------------------

interface ScoredEntry {
  score: number;
  recommendation: string;
}

export interface SynthesisContext {
  title: string;
  acceptanceCriteria: string[];
}

const ScoreDimensionSchema = z.object({
  score: z.number(),
  weight: z.number(),
  verdict: z.enum(["strong", "adequate", "weak"]),
  reason: z.string().default(""),
});
const ScoreBreakdownSchema = z.object({
  correctness: ScoreDimensionSchema,
  readability: ScoreDimensionSchema,
  minimalDiff: ScoreDimensionSchema,
  conventions: ScoreDimensionSchema,
  acCoverage: ScoreDimensionSchema,
  // Static cross-file coherence (Phase 3). Not model-scored — injected
  // server-side from the mechanical checker. Optional so model output parses.
  coherence: ScoreDimensionSchema.optional(),
  // Behaviour signals (weight 0 — informational, do not affect the overall
  // score). Optional so a model omission or an older run still parses.
  ambiguityHandling: ScoreDimensionSchema.optional(),
  surgicalPrecision: ScoreDimensionSchema.optional(),
  overallNarrative: z.string().default(""),
  recommendation: z.enum(["Recommended", "Alternative"]).default("Alternative"),
  confidence: z.number().default(50),
  confidenceReason: z.string().default(""),
});
export const ScorePairSchema = z.object({
  suggestionA: ScoreBreakdownSchema,
  suggestionB: ScoreBreakdownSchema,
});
export type ScoreBreakdownOut = z.infer<typeof ScoreBreakdownSchema>;

/**
 * Weighted average of the 0–100 dimensions → an integer 0–10 overall.
 * Coherence (Phase 3) is mechanical and carries 15%; when a suggestion has no
 * coherence result (single-file / non-C# / older run) it defaults to a neutral
 * 100 so the check neither penalises nor rewards a change it cannot evaluate.
 */
export function weightedScore10(b: ScoreBreakdownOut): number {
  const raw =
    b.correctness.score * 0.3 +
    (b.coherence?.score ?? 100) * 0.15 +
    b.conventions.score * 0.15 +
    b.acCoverage.score * 0.15 +
    b.readability.score * 0.15 +
    b.minimalDiff.score * 0.1;
  return Math.round(Math.max(0, Math.min(100, raw)) / 10);
}

/**
 * Turn the mechanical coherence result into a score dimension so it feeds the
 * weighted overall score. Score is the checker's 0–1 value scaled to 0–100.
 */
export function coherenceDimension(result: CoherenceResult): NonNullable<ScoreBreakdownOut["coherence"]> {
  const score = Math.round(Math.max(0, Math.min(1, result.score)) * 100);
  const verdict = result.status === "failed" ? "weak" : result.status === "warnings" ? "adequate" : "strong";
  const errors = result.findings.filter((f) => f.severity === "error").length;
  const warnings = result.findings.filter((f) => f.severity === "warning").length;
  const reason =
    result.findings.length === 0
      ? "No cross-file coherence issues detected."
      : `${errors} error(s), ${warnings} warning(s) across the change set.`;
  return { score, weight: 15, verdict, reason };
}

/**
 * Assign Recommended to the highest-scoring suggestion that did NOT fail the
 * coherence check (Phase 3 exclusion rule). A coherence-failed suggestion is
 * never Recommended — even the sole suggestion in a run; if every suggestion
 * failed, none is recommended and all are surfaced as Alternatives. Expects the
 * list already sorted by score descending.
 */
export function assignRecommendation(sorted: CodeSuggestion[]): void {
  const winner = sorted.find((s) => s.coherence?.status !== "failed");
  for (const s of sorted) {
    const rec = s === winner ? "Recommended" : "Alternative";
    s.recommendation = rec;
    if (s.scoreBreakdown) s.scoreBreakdown.recommendation = rec;
  }
}

/**
 * The suggestion auto-commit may commit, or null. Only a Recommended one that
 * was actually SCORED and did not fail the coherence check: an unscored
 * suggestion (ranking failed) is never committed unattended, so the run stops
 * with its suggestions for a person to review.
 */
export function pickAutoCommit(ranked: CodeSuggestion[]): CodeSuggestion | null {
  const top = ranked.find((s) => s.recommendation === "Recommended");
  if (!top || top.score == null || top.coherence?.status === "failed") return null;
  return top;
}

/**
 * Emit one `score.dimension` event per scored dimension, attributed to the
 * suggestion's own agent (0044).
 *
 * Exported for its test, like `validateFindingPaths` in veriaService: the
 * filtering is the part worth proving. `scoreBreakdown` also carries
 * `overallNarrative` and `recommendation`, both model prose, and each dimension
 * carries `verdict` and `reason`, also model prose. Only `score` and `weight`
 * leave this function.
 */
export function emitScoreDimensions(suggestions: CodeSuggestion[], onEvent: EmitEvent): void {
  for (const s of suggestions) {
    for (const [dimension, dim] of Object.entries(s.scoreBreakdown ?? {})) {
      if (!dim || typeof dim !== "object" || !("score" in dim)) continue;
      const d = dim as { score: number; weight?: number };
      onEvent({
        agent: timelineAgent(s.agent),
        type: "score.dimension",
        data: { dimension, value: d.score, weight: d.weight },
      });
    }
  }
}

export class SynthesisEngine {
  private readonly anthropicApiKey: string | undefined;

  constructor(creds?: Pick<AICreds, "anthropicApiKey">) {
    this.anthropicApiKey = creds?.anthropicApiKey;
  }

  async synthesize(
    suggestions: CodeSuggestion[],
    stack: StackProfile,
    context?: SynthesisContext,
    onEvent?: EmitEvent,
  ): Promise<{ suggestions: CodeSuggestion[]; failure: AgentFailure | null }> {
    if (suggestions.length === 0) return { suggestions: [], failure: null };
    const rankStart = Date.now();

    const client = new Anthropic({ apiKey: this.anthropicApiKey });
    const rankingModel = await getModel("ranking");

    // Rich per-dimension breakdown for the two-agent pair (A = first, B = second).
    if (suggestions.length >= 2) {
      try {
        const message = await client.messages
          .create({
            model: rankingModel,
            ...thinkingOffFor(rankingModel),
            max_tokens: 8192,
            messages: [{ role: "user", content: buildScoreAnalysisPrompt(suggestions[0], suggestions[1], stack, context) }],
          })
          .catch(onModelError(rankingModel));
        const block = message.content.find((b) => b.type === "text");
        if (!block || block.type !== "text") throw new Error("Claude returned non-text block");
        const pair = ScorePairSchema.parse(extractJson(block.text));

        const breakdowns = [pair.suggestionA, pair.suggestionB];
        const result: CodeSuggestion[] = suggestions.map((s, i) => {
          const b = breakdowns[i];
          if (!b) return { ...s, score: 0, recommendation: "Alternative", scoreBreakdown: null, scoreNarrative: null };
          // Inject the mechanical coherence dimension so it feeds the weighted
          // score alongside the model-scored dimensions (Phase 3).
          if (s.coherence) b.coherence = coherenceDimension(s.coherence);
          return {
            ...s,
            score: weightedScore10(b),
            recommendation: b.recommendation,
            scoreBreakdown: b,
            scoreNarrative: b.overallNarrative,
          };
        });

        result.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
        assignRecommendation(result);
        if (onEvent) emitScoreDimensions(result, onEvent);
        return { suggestions: result, failure: null };
      } catch (err) {
        logger.warn({ err }, "SynthesisEngine: breakdown scoring failed — falling back to simple scoring");
      }
    }

    // Fallback: simple 0–10 scoring (also used when there is a single suggestion).
    const synthesisPrompt = buildSynthesisPrompt(suggestions, stack);
    let scored: ScoredEntry[];
    try {
      const message = await client.messages
        .create({
          model: rankingModel,
          ...thinkingOffFor(rankingModel),
          max_tokens: 8192,
          messages: [{ role: "user", content: synthesisPrompt }],
        })
        .catch(onModelError(rankingModel));
      const block = message.content.find((b) => b.type === "text");
      if (!block || block.type !== "text") throw new Error("Claude returned non-text block");
      scored = extractJson<ScoredEntry[]>(block.text);
      if (!Array.isArray(scored)) throw new SyntaxError("Ranking reply was not a JSON array");
    } catch (err) {
      // Ranking failed: the suggestions go back UNSCORED, with no number, no
      // recommendation and no breakdown. This used to invent a rank position
      // (`suggestions.length - i`), so a lone candidate read as 1/10 and was
      // still Recommended, and nothing on screen said ranking had failed.
      logger.warn({ err }, "SynthesisEngine: ranking failed — suggestions left unscored");
      const code = classifyAgentFailure(err);
      // A code, never the message: a provider error can quote the prompt back.
      onEvent?.({
        agent: "synthesia",
        type: "stage.failed",
        data: { stage: "rank", reason: code },
        durationMs: Date.now() - rankStart,
      });
      const message = err instanceof Error ? err.message : String(err);
      return {
        suggestions: suggestions.map((s) => ({
          ...s,
          score: undefined,
          recommendation: undefined,
          scoreBreakdown: null,
          scoreNarrative: null,
        })),
        failure: { agent: RANK_FAILURE_AGENT, code, message: message.slice(0, 500) },
      };
    }

    const result: CodeSuggestion[] = suggestions.map((s, i) => ({
      ...s,
      score: scored[i]?.score ?? 0,
      recommendation: scored[i]?.recommendation ?? "",
    }));
    result.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    // Exclusion rule holds here too — a coherence-failed suggestion is never
    // Recommended, even when it is the only suggestion in the run (Phase 3).
    assignRecommendation(result);
    return { suggestions: result, failure: null };
  }
}

function buildScoreAnalysisPrompt(
  a: CodeSuggestion,
  b: CodeSuggestion,
  stack: StackProfile,
  context?: SynthesisContext,
): string {
  const ac = context?.acceptanceCriteria?.length
    ? context.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")
    : "(none provided)";
  return `You are the Synthesis engine for Kandryn. You evaluate two code
suggestions for the same work item and explain your reasoning clearly.

Work item: ${context?.title ?? "(untitled)"}
Acceptance criteria:
${ac}

Repository stack: ${describeStack(stack) || "not detected"}

Suggestion A (Raptia) — ${a.files.length} file(s):
\`\`\`${a.language}
${renderChangeSet(a.files)}
\`\`\`

Suggestion B (Fovea) — ${b.files.length} file(s):
\`\`\`${b.language}
${renderChangeSet(b.files)}
\`\`\`

Score each suggestion on five dimensions. For each dimension give:
- score: 0–100
- weight: the percentage weight this dimension carries (use the exact weights below)
- verdict: "strong" (>=80), "adequate" (50–79), or "weak" (<50)
- reason: one specific sentence referencing actual code details

Dimensions and weights (a separate static coherence dimension carries the
remaining 15% and is scored mechanically, not by you):
- correctness (30%): Does the code correctly solve the stated problem? Reference specific logic, conditions, or return values.
- conventions (15%): Does it follow the conventions of a ${describeStack(stack) || "generic"} codebase? Check framework-specific patterns (${stack.backend || "general"} conventions, naming, structure) for the detected stack.
- acCoverage (15%): How completely does it address the acceptance criteria? Reference which criteria are and are not covered.
- readability (15%): Is the code clear and maintainable? Reference naming, structure, or complexity.
- minimalDiff (10%): Diff proportionality — is the change set proportionate to what the plan requires? Penalise files or edits beyond the plan's scope; do NOT penalise a change simply for spanning several files when the plan calls for them.

Also score two behaviour signals (weight 0 — informational only, they do NOT affect the overall ranking):
- ambiguityHandling (0%): Did the suggestion acknowledge any ambiguity in the acceptance criteria, or did it silently assume? Score 0-100: 100 = explicitly flagged ambiguity with reasoning; 70 = addressed all criteria without obvious ambiguity; 40 = silently picked one interpretation of an unclear criterion; 10 = ignored criteria that could not be addressed by this change. In the reason, name the ambiguity (or state there was none).
- surgicalPrecision (0%): Does the suggestion change only what the work item requires, or does it include unrequested additions? Score 0-100: 100 = every changed line maps to a criterion; 70 = minor unrequested additions (a comment, a type tightening); 40 = moderate scope creep (unrequested refactor or abstraction); 10 = significant unrequested changes unrelated to the work item. In the reason, name any unrequested change (or state there was none).

Then write:
- overallNarrative: 2-3 sentences explaining the ranking decision in plain English, referencing actual code details.
- recommendation: "Recommended" for the higher-scoring suggestion, "Alternative" for the other.
- confidence: 0–100. 90+ = clearly better, 70-89 = probably better, 50-69 = marginal, <50 = too close to call.
- confidenceReason: one sentence explaining the confidence level.

Return ONLY a JSON object, no markdown fences, with this exact structure:
{
  "suggestionA": {
    "correctness": { "score": N, "weight": 30, "verdict": "...", "reason": "..." },
    "conventions": { "score": N, "weight": 15, "verdict": "...", "reason": "..." },
    "acCoverage":  { "score": N, "weight": 15, "verdict": "...", "reason": "..." },
    "readability": { "score": N, "weight": 15, "verdict": "...", "reason": "..." },
    "minimalDiff": { "score": N, "weight": 10, "verdict": "...", "reason": "..." },
    "ambiguityHandling": { "score": N, "weight": 0, "verdict": "...", "reason": "..." },
    "surgicalPrecision": { "score": N, "weight": 0, "verdict": "...", "reason": "..." },
    "overallNarrative": "...",
    "recommendation": "Recommended" | "Alternative",
    "confidence": N,
    "confidenceReason": "..."
  },
  "suggestionB": { ...same shape... }
}`;
}

// ---------------------------------------------------------------------------
// Synthesis prompt builder
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// AI work-item breakdown (spec §3.2 POST /work-items/:id/breakdown)
// ---------------------------------------------------------------------------

/** Thrown when the model's breakdown JSON can't be validated (route → 422). */
export class AIFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AIFormatError";
  }
}

const BreakdownChildSchema = z.object({
  itemType: z.enum(["story", "task", "bug"]),
  title: z.string().min(1).max(200),
  description: z.string().default(""),
  acceptanceCriteria: z.array(z.string()).default([]),
});
export const BreakdownSchema = z.object({
  children: z.array(BreakdownChildSchema).min(1).max(15),
});
export type BreakdownChild = z.infer<typeof BreakdownChildSchema>;

export interface BreakdownInput {
  itemType: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
}

function buildBreakdownPrompt(item: BreakdownInput, stack: StackProfile | null, strict: boolean): string {
  const childType = item.itemType === "epic" ? "stories" : "tasks";
  const stackLine = stack
    ? `The codebase stack is ${stack.frontend}/${stack.backend} (${stack.language}). Keep the breakdown grounded in that stack.`
    : "";
  return `You are a senior engineering lead decomposing a ${item.itemType} into concrete, independently deliverable ${childType}.

## Parent ${item.itemType}
Title: ${item.title}
Description: ${item.description || "(none)"}
Acceptance criteria:
${item.acceptanceCriteria.length ? item.acceptanceCriteria.map((c) => `- ${c}`).join("\n") : "(none)"}

${stackLine}

## Task
Propose 3–8 child work items that together deliver the parent. Each child must be small enough for one engineer to complete, with a clear title and 1–4 acceptance criteria. Use itemType "story" for sizeable sub-features, "task" for implementation work, "bug" only for defects.

## Output format
Respond with ONLY a JSON object, no prose, no markdown fences:
{
  "children": [
    { "itemType": "task", "title": "...", "description": "...", "acceptanceCriteria": ["...", "..."] }
  ]
}
${strict ? "\nIMPORTANT: Your previous response was not valid JSON matching this schema. Return ONLY the raw JSON object with the exact keys shown." : ""}`;
}

/**
 * Ask Claude to decompose a work item into child proposals. Validates with zod,
 * retries once with a stricter instruction, then throws AIFormatError.
 * Proposals are NOT persisted — the caller reviews/edits/approves first.
 */
export async function generateBreakdown(
  item: BreakdownInput,
  creds: Pick<AICreds, "anthropicApiKey">,
  stack: StackProfile | null = null,
): Promise<BreakdownChild[]> {
  const client = new Anthropic({ apiKey: creds.anthropicApiKey });
  const model = await getModel("breakdown");

  for (let attempt = 0; attempt < 2; attempt++) {
    const message = await client.messages
      .create({
        model,
        ...thinkingOffFor(model),
        max_tokens: 4096,
        messages: [{ role: "user", content: buildBreakdownPrompt(item, stack, attempt > 0) }],
      })
      .catch(onModelError(model));
    const block = message.content.find((b) => b.type === "text");
    if (!block || block.type !== "text") throw new AIFormatError("Model returned a non-text block.");

    try {
      const parsed = BreakdownSchema.parse(extractJson(block.text));
      return parsed.children;
    } catch (err) {
      logger.warn({ attempt, err }, "Breakdown parse failed");
      if (attempt === 1) throw new AIFormatError("The AI breakdown could not be parsed. Please try again.");
    }
  }
  throw new AIFormatError("The AI breakdown could not be parsed. Please try again.");
}

// ---------------------------------------------------------------------------
// AI test generation (spec §6 / §3.4 POST /work-items/:id/tests/generate)
// ---------------------------------------------------------------------------

const TestCaseSchema = z.object({
  id: z.string().default(""),
  title: z.string().min(1).max(200),
  priority: z.enum(["high", "medium", "low"]).default("medium"),
  type: z.enum(["happy-path", "edge-case", "failure"]).default("happy-path"),
  given: z.string().default(""),
  when: z.string().default(""),
  then: z.string().default(""),
  assertion: z.string().default(""),
  tags: z.array(z.string()).default([]),
});
const TestScriptSchema = z.object({
  filePath: z.string().min(1).max(300),
  code: z.string().min(1),
  framework: z.string().default(""),
});
export const TestGenSchema = z.object({
  testCases: z.array(TestCaseSchema).min(1).max(30),
  testScript: TestScriptSchema,
});
export type GeneratedTestCase = z.infer<typeof TestCaseSchema>;
export type GeneratedTestScript = z.infer<typeof TestScriptSchema>;
export type GeneratedTests = z.infer<typeof TestGenSchema>;

/** One file in the committed change set the tests exercise. */
export interface TestGenFile {
  filePath: string;
  op: "create" | "edit" | "delete";
  code: string;
}

export interface TestGenInput {
  title: string;
  acceptanceCriteria: string[];
  /** The whole committed change set — tests exercise the behaviour it implements. */
  files: TestGenFile[];
  suggestionExplanation: string;
  framework: string;
}

function renderTestFiles(files: TestGenFile[]): string {
  if (files.length === 0) return "(no files)";
  return files
    .map((f) => (f.op === "delete" ? `--- delete ${f.filePath} ---\n(file deleted)` : `--- ${f.op} ${f.filePath} ---\n${f.code.slice(0, 4000)}`))
    .join("\n\n");
}

function buildTestPrompt(input: TestGenInput, stack: StackProfile | null, strict: boolean): string {
  const fw = input.framework || stack?.testFramework || "the project's test framework";
  const lang = stack?.language ?? "the implementation language";
  return `You are a senior QA engineer writing test cases for a code change.

Work item: ${input.title}
Acceptance criteria:
${input.acceptanceCriteria.length ? input.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n") : "(none provided)"}

## Implemented change (${input.files.length} file(s))
${input.suggestionExplanation}

${renderTestFiles(input.files)}

## Task
Generate DETAILED test cases. For each acceptance criterion, write at minimum one
happy-path case and one edge/failure case. The change may span several files (e.g.
a controller, a service, an interface, and a DTO) — test the BEHAVIOUR they
implement together (the endpoint / service method), not each file in isolation;
a DTO or interface has nothing to test on its own. Then write one runnable
automated test file using ${fw} in ${lang}, matching the project's conventions,
at a sensible filePath next to the code under test (prefer the entry point — the
controller or service that ties the change together).

Rules:
- Each test case must be specific and executable — not generic.
- Reference actual values from the code (function names, error types, status codes,
  field names) — not abstract descriptions.
- Happy path: normal successful execution.
- Edge cases: boundary values, empty inputs, concurrent calls.
- Failure cases: invalid input, missing data, downstream errors.
- For each case, identify the exact assertion (what to assert and why).
- id runs "tc-001", "tc-002", … in order.
- priority is "high" | "medium" | "low"; type is "happy-path" | "edge-case" | "failure".
- tags reference which acceptance criterion a case covers, e.g. "acceptance-criteria-2",
  plus "regression" where relevant.

## Output format
Respond with ONLY a JSON object, no prose, no markdown fences:
{
  "testCases": [
    {
      "id": "tc-001",
      "title": "Short descriptive title (max 8 words)",
      "priority": "high",
      "type": "happy-path",
      "given": "The specific precondition — name real setup steps",
      "when": "The exact action — name the function, endpoint, or event",
      "then": "The precise assertion — what value, status, or state to check",
      "assertion": "The exact code assertion, e.g. expect(result.status).toBe(201)",
      "tags": ["acceptance-criteria-1", "regression"]
    }
  ],
  "testScript": { "filePath": "...", "code": "...", "framework": "${fw}" }
}
${strict ? "\nIMPORTANT: Your previous response was not valid JSON matching this schema. Return ONLY the raw JSON object with the exact keys shown." : ""}`;
}

/**
 * Generate Given/When/Then cases + a runnable test script for a committed
 * change. Validates with zod, retries once with a stricter instruction, then
 * throws AIFormatError (route → 422). Nothing is persisted here.
 */
/**
 * Matching the generation agents' 16384 (0039). Test generation emits the cases
 * AND a complete runnable script for the whole committed change set, as one
 * JSON string with every newline escaped, so its output scales with the file
 * count exactly as generation's does. It was left on 8192 when generation was
 * raised, and a ten-file change overran it.
 */
const TEST_GEN_MAX_TOKENS = 16384;

export async function generateTests(
  input: TestGenInput,
  creds: Pick<AICreds, "anthropicApiKey">,
  stack: StackProfile | null = null,
): Promise<GeneratedTests> {
  const client = new Anthropic({ apiKey: creds.anthropicApiKey });
  const model = await getModel("tests");

  for (let attempt = 0; attempt < 2; attempt++) {
    const message = await client.messages
      .create({
        model,
        ...thinkingOffFor(model),
        max_tokens: TEST_GEN_MAX_TOKENS,
        messages: [{ role: "user", content: buildTestPrompt(input, stack, attempt > 0) }],
      })
      .catch(onModelError(model));
    throwIfDeclined(message);

    // A reply cut off at the ceiling is unparseable JSON, and the retry below
    // reproduces the identical truncation, so the caller waits for a second
    // call to fail the same way and is then told the tests "could not be
    // parsed" — the model's formatting blamed for a budget problem, with a
    // retry suggested that cannot succeed. Confirmed on run #46, a ten-file
    // change. The same guard generation (0039) and Veria already carry.
    if (message.stop_reason === "max_tokens") {
      logger.warn(
        { files: input.files.length, maxTokens: TEST_GEN_MAX_TOKENS },
        "Test generation hit the output token limit — truncated",
      );
      throw new AIFormatError(
        `The generated tests were cut off at the ${TEST_GEN_MAX_TOKENS}-token ceiling. ` +
          `The committed change is too large to test in one pass.`,
      );
    }

    const block = message.content.find((b) => b.type === "text");
    if (!block || block.type !== "text") throw new AIFormatError("Model returned a non-text block.");
    try {
      const parsed = TestGenSchema.parse(extractJson(block.text));
      // Guarantee stable ids even if the model omitted or duplicated them.
      const seen = new Set<string>();
      parsed.testCases.forEach((tc, i) => {
        if (!tc.id || seen.has(tc.id)) tc.id = `tc-${String(i + 1).padStart(3, "0")}`;
        seen.add(tc.id);
      });
      return parsed;
    } catch (err) {
      logger.warn({ attempt, err }, "Test generation parse failed");
      if (attempt === 1) throw new AIFormatError("The generated tests could not be parsed. Please try again.");
    }
  }
  throw new AIFormatError("The generated tests could not be parsed. Please try again.");
}

function buildSynthesisPrompt(suggestions: CodeSuggestion[], stack: StackProfile): string {
  const suggestionDocs = suggestions
    .map(
      (s, i) => `
### Suggestion ${i + 1} (${s.agent}) — ${s.files.length} file(s)
**Language:** ${s.language}
**Explanation:** ${s.explanation}
\`\`\`${s.language}
${renderChangeSet(s.files)}
\`\`\``,
    )
    .join("\n");

  return `You are a senior code reviewer evaluating AI-generated code suggestions.

## Repository stack
${describeStack(stack) || "not detected"}

## Stack Profile
\`\`\`json
${JSON.stringify(stack, null, 2)}
\`\`\`

## Suggestions to Evaluate
${suggestionDocs}

## Scoring Criteria (each out of 10)
Score each suggestion on the following dimensions, then produce an overall score out of 10:

1. **Correctness** — Does the code correctly solve the likely task? No obvious bugs?
2. **Readability** — Is it clean, well-named, and easy to follow?
3. **Minimal Diff** — Does it avoid unnecessary changes? Is the change targeted?
4. **Convention Adherence** — Does it follow the conventions of the detected stack (${stack.frontend}/${stack.backend}/${stack.language})?

## Output Format
Return a JSON array with exactly ${suggestions.length} entries — one per suggestion in the same order:

\`\`\`json
[
  { "score": <number 0-10>, "recommendation": "<brief one-line review>" },
  ...
]
\`\`\`

Respond ONLY with the JSON array. No additional text.`;
}

