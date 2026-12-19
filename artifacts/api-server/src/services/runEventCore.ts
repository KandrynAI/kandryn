/**
 * The live run timeline's pure half (0044): validation, the per-type data
 * allowlist, and the summary templates.
 *
 * No database, no clock, no logger — so the rules that keep the timeline
 * content-free can be tested exhaustively without standing anything up. The
 * db-backed emitter is `runEvents.ts`.
 *
 * TWO RULES, ENFORCED HERE
 *
 * 1. `data` is filtered to an allowlist PER EVENT TYPE, and every surviving
 *    value is coerced to a declared KIND. Unknown keys are dropped silently —
 *    an emit site cannot widen what an event carries by passing more.
 * 2. `summary` is BUILT from a template over those coerced values. It is never
 *    assembled from caller-supplied text, so no work item title, document
 *    passage, diff, prompt or model sentence can reach it.
 *
 * Why kinds rather than "string, truncated": several fields look like metadata
 * and are a hair away from being model prose. `stage.failed.reason` would
 * happily accept `err.message`; `gate.result.reason` would accept a sentence.
 * Declaring them `code` means anything that is not a lowercase identifier is
 * dropped rather than shortened, so prose cannot arrive in a field at all.
 * The leak vectors this closes are listed in
 * docs/investigations/live-run-timeline.md §8.2.
 */

import {
  RUN_EVENT_AGENTS,
  RUN_EVENT_STATUSES,
  RUN_EVENT_TYPES,
  RUN_EVENT_ARRAY_MAX,
  RUN_EVENT_DATA_MAX_BYTES,
  RUN_EVENT_STRING_MAX,
  RUN_EVENT_SUMMARY_MAX,
  RUNBOOK_SECTIONS,
  type RunEventAgent,
  type RunEventStatus,
  type RunEventType,
  type RunFailureReason,
  type RunStage,
  type RunbookSectionCode,
} from "../../../../shared/types/runEvent.js";
import { FAILURE_COPY, classifyRunError, type FailureCode } from "./failureCopy.js";

// ---------------------------------------------------------------------------
// Field kinds
// ---------------------------------------------------------------------------

type FieldKind = "num" | "bool" | "code" | "token" | "path" | "url" | "refs";

/** A lowercase identifier: our own enum values and nothing else. */
const CODE_RE = /^[a-z0-9_.:-]{1,40}$/;
/**
 * An identifier that may carry case, slashes, colons or a leading `#`: a model
 * id, an OWASP category, a tracker key, a `#<id>`, a `<sourceId>:<chunkId>`.
 * No spaces, which is what keeps a sentence out.
 */
const TOKEN_RE = /^[A-Za-z0-9._:/#-]{1,64}$/;

function coerce(kind: FieldKind, value: unknown): unknown | undefined {
  switch (kind) {
    case "num": {
      const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
      if (!Number.isFinite(n)) return undefined;
      // Rounded to 3dp so a float score does not arrive as 0.8300000000000001,
      // and clamped so a nonsense value cannot bloat the row.
      return Math.max(-1e9, Math.min(1e9, Math.round(n * 1000) / 1000));
    }
    case "bool":
      return typeof value === "boolean" ? value : undefined;
    case "code":
      return typeof value === "string" && CODE_RE.test(value) ? value : undefined;
    case "token":
      return typeof value === "string" && TOKEN_RE.test(value) ? value : undefined;
    case "path": {
      if (typeof value !== "string" || value.length === 0) return undefined;
      // A path must contain no whitespace. That is the whole guard, and it is
      // the second hole the structural leak test found: `path` is interpolated
      // into the summary, so accepting free text here put a work item title one
      // emit site away from the feed. A sentence always has spaces; a path
      // essentially never does. The cost is a repository with spaces in a
      // filename, whose event still fires and whose summary reads "a file"
      // instead of naming it. Worth it.
      if (/\s/.test(value)) return undefined;
      // Long paths are legitimate. Clip from the LEFT: the tail is the
      // informative end.
      return value.length <= RUN_EVENT_STRING_MAX
        ? value
        : `…${value.slice(value.length - (RUN_EVENT_STRING_MAX - 1))}`;
    }
    case "url":
      return typeof value === "string" && /^https:\/\/\S{1,190}$/.test(value) ? value : undefined;
    case "refs": {
      if (!Array.isArray(value)) return undefined;
      // Each ref must be identifier-shaped and is DROPPED otherwise, never
      // truncated. Truncating was the first version, and the structural leak
      // test caught it: 64 characters of a document passage is still 64
      // characters of a document passage. Every ref 0040 and 0041 produce is a
      // tracker key, a `#<id>` or a `<sourceId>:<chunkId>`, so nothing
      // legitimate is lost.
      const out = value
        .filter((v): v is string => typeof v === "string" && TOKEN_RE.test(v))
        .slice(0, RUN_EVENT_ARRAY_MAX);
      return out.length > 0 ? out : undefined;
    }
  }
}

// ---------------------------------------------------------------------------
// The allowlist
// ---------------------------------------------------------------------------

/**
 * Which keys each event type may carry, and as what. Adding a key here is the
 * only way to widen an event, which is the point: a reviewer sees the whole
 * surface of what the timeline can hold in one screen.
 */
export const DATA_ALLOWLIST: Record<RunEventType, Readonly<Record<string, FieldKind>>> = {
  "run.started": { trigger: "code", triggerContext: "code", autoCommit: "bool" },
  "run.completed": {
    // M-3c: the run finished with no code change proposed.
    declined: "bool",
    suggestions: "num",
    topScore: "num",
    committed: "bool",
    prUrl: "url",
    commitHash: "token",
  },
  "run.failed": { reason: "code", stage: "code", agentsAttempted: "num", agentsFailed: "num" },
  "stage.started": { stage: "code", model: "token" },
  // M-3c: `outcome` is `declined` when an M planner or agent proposed no change.
  "stage.completed": { stage: "code", model: "token", outcome: "code" },
  // M-3c: safe facts about a failed model call (failureDetail.ts), never text.
  "stage.failed": {
    stage: "code",
    reason: "code",
    statusClass: "code",
    errorType: "code",
    stopReason: "code",
    parseKind: "code",
    requestChars: "num",
    inputTokens: "num",
    replyChars: "num",
    outputTokens: "num",
  },
  "context.read": {
    kind: "code",
    included: "num",
    available: "num",
    truncated: "bool",
    refs: "refs",
    retrievalMode: "code",
    revision: "num",
  },
  "plan.step": { index: "num", total: "num", op: "code", path: "path" },
  "file.write": {
    path: "path",
    // The file's own name (M-3f): a path with a space (every VistA routine
    // folder has one) is dropped by the `path` kind, and the line then read
    // "a file". The name is checked by the same kind.
    name: "path",
    action: "code",
    linesAdded: "num",
    linesRemoved: "num",
    applyStatus: "code",
  },
  "check.result": {
    check: "code",
    path: "path",
    category: "token",
    outcome: "code",
    findings: "num",
    critical: "num",
    high: "num",
    medium: "num",
    low: "num",
  },
  "score.dimension": { dimension: "token", value: "num", weight: "num" },
  "runbook.section": { section: "code", index: "num" },
  "gate.result": { gate: "code", outcome: "code", blocking: "num", reason: "code" },
};

/**
 * Filter and coerce. Unknown keys are dropped; a key whose value fails its
 * kind is dropped rather than mangled. If the result still exceeds the byte
 * ceiling (only reachable via `refs`), entries are shed from the end until it
 * fits, so a pathological payload degrades instead of failing the insert.
 */
export function sanitizeData(type: RunEventType, raw: unknown): Record<string, unknown> {
  const allow = DATA_ALLOWLIST[type];
  if (!allow || typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};

  const out: Record<string, unknown> = {};
  for (const [key, kind] of Object.entries(allow)) {
    const v = coerce(kind, (raw as Record<string, unknown>)[key]);
    if (v !== undefined) out[key] = v;
  }

  let keys = Object.keys(out);
  while (keys.length > 0 && Buffer.byteLength(JSON.stringify(out), "utf8") > RUN_EVENT_DATA_MAX_BYTES) {
    delete out[keys[keys.length - 1]];
    keys = Object.keys(out);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

const STAGE_LABEL: Record<RunStage, string> = {
  context: "Context",
  plan: "Planning",
  generate: "Generation",
  coherence: "Coherence check",
  rank: "Ranking",
  commit: "Commit",
  review: "Review",
  security: "Security scan",
  runbook: "Runbook",
};

const CONTEXT_LABEL: Record<string, string> = {
  work_item: "work item",
  parent: "parent item",
  document: "document passage",
  repo_graph: "repository graph",
  stack_profile: "stack profile",
  ui_style: "UI style profile",
  routine_index: "routine index",
};

const FAILURE_LABEL: Record<string, string> = {
  no_agent_output: "no agent produced a suggestion",
  no_applicable_suggestion: "no suggestion could be applied",
  stale_branch: "the branch moved under the change",
  no_repository: "no repository is connected",
  repo_unconfigured: "the repository needs reconfiguration",
  work_item_missing: "the work item was not found",
  git_auth: "the git credential was rejected",
  commit_create_exists: "a file this change creates now exists in the repository, so nothing was committed",
  commit_head_moved: "the default branch changed while the commit was being prepared, so nothing was written",
  repo_unreadable: "Kandryn could not read the repository",
  connection_missing: "a model or repository connection this project needs is not set up",
  git_no_credentials: "no repository credential was available for the automatic commit",
  git_refused: "the repository host refused the automatic commit",
  model_failed: "a model provider did not return a usable answer",
  database_error: "Kandryn could not reach its database",
  m_generation_refused: "Kandryn does not generate code for this M repository yet",
  m_plan_failed: "planning did not produce a plan, so no routine was changed",
  m_index_not_ready: "the routine index for this repository is not ready",
  unknown: "see the run error for detail",
};

/**
 * Runs the dispatcher stops (TA-6). Their event reads exactly the sentence
 * already on the run page and in the email, with no "Run failed" prefix: a
 * held run did not fail, it was not started.
 */
const DISPATCHER_REASONS = new Set<string>([
  "held_item_busy",
  "held_starter_left",
  "decision_never_started",
  "never_started",
  "run_timed_out",
]);

/** Model and provider failures, as `classifyAgentFailure` names them. */
const MODEL_FAILURE_CODES = new Set<FailureCode>([
  "invalid_credentials",
  "out_of_credit",
  "rate_limited",
  "timed_out",
  "output_too_large",
  "input_too_large",
  "format_error",
  "provider_error",
  "model_unavailable",
  "model_no_access",
  "declined",
]);

/** A failed stage's reply kind (M-3c), as a few words. */
const PARSE_LABEL: Record<string, string> = {
  empty: "reply was empty",
  cut_off: "reply cut off at the output limit",
  wrong_shape: "reply not in the expected shape",
  invalid_characters: "reply not valid JSON",
};

const SECTION_LABEL: Record<RunbookSectionCode, string> = {
  summary: "Summary",
  what_changed: "What changed",
  deployment: "Deployment steps",
  rollback: "Rollback procedure",
  validation: "Validation",
  test_cases: "Test cases",
  security_notes: "Security notes",
  references: "References",
  other: "an unrecognised section",
};

/** `12.4s` / `840ms`. */
function durationLabel(ms: number): string {
  return ms >= 1000 ? `${Math.round(ms / 100) / 10}s` : `${Math.round(ms)}ms`;
}

const stageLabel = (code: unknown): string =>
  typeof code === "string" && code in STAGE_LABEL ? STAGE_LABEL[code as RunStage] : "Stage";

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------------------
// Narratia section codes
// ---------------------------------------------------------------------------

/**
 * Map one of Narratia's `## ` headings to a code.
 *
 * The heading is model output (narratiaService.ts:131), so it is matched, never
 * passed through. An unrecognised heading becomes `other`, which is itself
 * worth seeing: it means the model drifted off the template.
 */
export function runbookSectionCode(heading: unknown): RunbookSectionCode {
  if (typeof heading !== "string") return "other";
  const key = heading.toLowerCase().replace(/[^a-z]/g, "");
  const map: Record<string, RunbookSectionCode> = {
    summary: "summary",
    whatchanged: "what_changed",
    deploymentsteps: "deployment",
    deployment: "deployment",
    rollbackprocedure: "rollback",
    rollback: "rollback",
    validation: "validation",
    testcases: "test_cases",
    securitynotes: "security_notes",
    references: "references",
  };
  return map[key] ?? "other";
}

/**
 * Classify a run failure into one of the closed reason codes.
 *
 * Matches on OUR OWN thrown message prefixes — every string below is written in
 * runService.ts or commitResolver.ts, not by a model — and returns a code. The
 * message itself never reaches an event: `runs.error` already holds it, and it
 * concatenates `suggestion_files.apply_error`, which embeds the model's own
 * failed search text. One GitHub string is matched too ("Bad credentials"),
 * because an expired PAT is the most common real failure and naming it as
 * `git_auth` is worth more than `unknown`.
 */
export function failureReason(err: unknown, opts: { duringCommit?: boolean } = {}): RunFailureReason {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (msg.startsWith("Work item not found")) return "work_item_missing";
  if (msg.startsWith("No repository is connected")) return "no_repository";
  if (msg.startsWith("Repository needs reconfiguration")) return "repo_unconfigured";
  if (msg.startsWith("No agent produced a suggestion")) return "no_agent_output";
  if (msg.startsWith("No suggestion could be applied")) return "no_applicable_suggestion";
  if (msg.startsWith("The branch changed while this run was in progress")) return "stale_branch";
  if (/bad credentials|401 unauthorized|authentication failed/i.test(msg)) return "git_auth";
  // An auto commit refused by commitAtHead throws its failureCopy sentence.
  if (msg.startsWith(FAILURE_COPY.commit_create_exists.sentence)) return "commit_create_exists";
  if (msg.startsWith(FAILURE_COPY.commit_head_moved.sentence)) return "commit_head_moved";
  // The rest through the run-error classifier, which already knows our own
  // refusals and the provider and database shapes (TA-6).
  const code = classifyRunError(err);
  if (code === "repo_unreadable") return "repo_unreadable";
  if (code === "git_no_credentials") return "git_no_credentials";
  if (code === "no_credentials" || code === "personal_connection_missing" || code.startsWith("workspace_")) {
    return "connection_missing";
  }
  if (code === "database_error") return "database_error";
  if (code === "m_not_enabled" || code === "m_generation_unavailable") return "m_generation_refused";
  if (code === "m_plan_failed") return "m_plan_failed";
  if (code === "m_index_building" || code === "m_index_failed" || code === "m_index_partial") return "m_index_not_ready";
  // Anything else thrown while writing the automatic commit is the host's answer.
  if (opts.duringCommit) return "git_refused";
  if (MODEL_FAILURE_CODES.has(code)) return "model_failed";
  return "unknown";
}

/**
 * `suggestions.agent` → the timeline's agent name. Mirrors the app's
 * AGENT_DISPLAY (src/lib/agents.ts), where the two mock agents stand in for
 * the two real ones. Anything unrecognised is attributed to `system` rather
 * than guessed.
 */
export function timelineAgent(agent: string): RunEventAgent {
  switch (agent) {
    case "claude":
    case "antigravity":
      return "raptia";
    case "openai":
    case "copilot":
      return "fovea";
    default:
      return RUN_EVENT_AGENTS.includes(agent as RunEventAgent) ? (agent as RunEventAgent) : "system";
  }
}

// ---------------------------------------------------------------------------
// Summary templates
// ---------------------------------------------------------------------------

function template(type: RunEventType, d: Record<string, unknown>, durationMs: number | null): string {
  const n = (k: string): number | null => (typeof d[k] === "number" ? (d[k] as number) : null);
  const s = (k: string): string | null => (typeof d[k] === "string" ? (d[k] as string) : null);
  const took = durationMs != null ? ` in ${durationLabel(durationMs)}` : "";

  switch (type) {
    case "run.started": {
      const how = s("triggerContext") === "remediation" ? "remediation" : (s("trigger") ?? "manual");
      return `Run started (${how})`;
    }
    case "run.completed": {
      if (d.declined === true) return `No code change proposed${took}`;
      const parts = ["Run succeeded"];
      const count = n("suggestions");
      if (count != null) parts.push(plural(count, "suggestion"));
      const top = n("topScore");
      if (top != null) parts.push(`top score ${top}`);
      if (d.committed === true) parts.push("committed");
      return parts.join(" · ") + took;
    }
    case "run.failed": {
      const reason = s("reason");
      if (reason != null && DISPATCHER_REASONS.has(reason)) return FAILURE_COPY[reason as FailureCode].sentence;
      const why = FAILURE_LABEL[s("reason") ?? "unknown"] ?? FAILURE_LABEL.unknown;
      const at = d.stage != null ? ` at ${stageLabel(d.stage).toLowerCase()}` : "";
      return `Run failed${at}: ${why}`;
    }
    case "stage.started":
      return `${stageLabel(d.stage)} started`;
    case "stage.completed":
      if (s("outcome") === "declined") return `${stageLabel(d.stage)} completed: no routine change proposed${took}`;
      return `${stageLabel(d.stage)} completed${took}`;
    case "stage.failed": {
      const why = s("reason");
      const kind = s("parseKind");
      const what = kind && kind in PARSE_LABEL ? `, ${PARSE_LABEL[kind]}` : "";
      return `${stageLabel(d.stage)} failed${why ? ` (${why})` : ""}${what}${took}`;
    }
    case "context.read": {
      const included = n("included");
      // M-1: the agents saw no file from the repository.
      if (s("kind") === "repo_files" && included === 0) return "Read no file from this repository";
      const what = CONTEXT_LABEL[s("kind") ?? ""] ?? "context";
      const available = n("available");
      if (included == null) return `Read the ${what}`;
      const of = available != null && available > included ? ` of ${available}` : "";
      return `Read ${plural(included, what)}${of}`;
    }
    case "plan.step": {
      const i = n("index");
      const total = n("total");
      const where = s("path") ? `: ${s("path")}` : "";
      const op = s("op");
      const label = i != null && total != null ? `Plan step ${i} of ${total}` : "Plan step";
      return `${label}${op ? ` (${op})` : ""}${where}`;
    }
    case "file.write": {
      const action = s("action");
      const where = s("path") ?? s("name") ?? "a file";
      // A file that did not apply changed nothing, so it gets no line counts (M-3f).
      if (s("applyStatus") === "failed") {
        return `Could not ${action === "create" ? "create" : action === "delete" ? "delete" : "change"} ${where}`;
      }
      const verb = action === "create" ? "Created" : action === "delete" ? "Deleted" : "Modified";
      const added = n("linesAdded");
      const removed = n("linesRemoved");
      const diff = added != null || removed != null ? ` (+${added ?? 0} -${removed ?? 0})` : "";
      return `${verb} ${where}${diff}`;
    }
    case "check.result": {
      const which = s("check");
      const who = which === "aegis" ? "Aegis" : which === "veria" ? "Veria" : "Coherence";
      const where = s("path") ? ` ${s("path")}` : "";
      const counts = (["critical", "high", "medium", "low"] as const)
        .map((k) => [k, n(k)] as const)
        .filter(([, v]) => v != null && v > 0)
        .map(([k, v]) => `${v} ${k}`);
      if (counts.length > 0) return `${who}${where}: ${counts.join(", ")}`;
      const findings = n("findings");
      if (findings != null) return `${who}${where}: ${plural(findings, "finding")}`;
      return `${who}${where}: ${s("outcome") ?? "checked"}`;
    }
    case "score.dimension": {
      const v = n("value");
      return `${s("dimension") ?? "Dimension"} ${v != null ? v : "scored"}`;
    }
    case "runbook.section": {
      const code = (s("section") ?? "other") as RunbookSectionCode;
      return `Runbook section: ${SECTION_LABEL[code] ?? SECTION_LABEL.other}`;
    }
    case "gate.result": {
      const gate = s("gate");
      const which = gate === "security" ? "Security gate" : gate === "confidence" ? "Confidence gate" : "Coherence gate";
      const outcome = s("outcome") ?? "reported";
      const blocking = n("blocking");
      const why = blocking != null && blocking > 0 ? ` (${plural(blocking, "blocking finding")})` : "";
      return `${which} ${outcome}${why}`;
    }
  }
}

/** Default status for a type, when an emit site does not state one. */
function defaultStatus(type: RunEventType): RunEventStatus {
  if (type.endsWith(".failed")) return "failed";
  if (type.endsWith(".started")) return "started";
  if (type === "plan.step" || type === "context.read" || type === "runbook.section") return "info";
  return "ok";
}

// ---------------------------------------------------------------------------
// prepareEvent
// ---------------------------------------------------------------------------

export interface EmitInput {
  agent: RunEventAgent;
  type: RunEventType;
  status?: RunEventStatus;
  data?: unknown;
  durationMs?: number | null;
}

export interface PreparedEvent {
  agent: RunEventAgent;
  type: RunEventType;
  status: RunEventStatus;
  summary: string;
  data: Record<string, unknown>;
  durationMs: number | null;
}

/**
 * Validate, filter, template. Returns null for an event that cannot be stored
 * — an unknown type, agent or status — so a bad emit site drops its event
 * rather than failing an insert the run is waiting on.
 */
export function prepareEvent(input: EmitInput): PreparedEvent | null {
  if (!RUN_EVENT_TYPES.includes(input.type)) return null;
  if (!RUN_EVENT_AGENTS.includes(input.agent)) return null;
  const status = input.status ?? defaultStatus(input.type);
  if (!RUN_EVENT_STATUSES.includes(status)) return null;

  const data = sanitizeData(input.type, input.data);
  const durationMs =
    typeof input.durationMs === "number" && Number.isFinite(input.durationMs) && input.durationMs >= 0
      ? Math.round(input.durationMs)
      : null;

  const summary = template(input.type, data, durationMs).slice(0, RUN_EVENT_SUMMARY_MAX);
  return { agent: input.agent, type: input.type, status, summary, data, durationMs };
}
