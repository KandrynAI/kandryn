/**
 * The behavior table, service half (change preview step 3).
 *
 * ONE agent call, made only when a reviewer presses "Prepare behavior table",
 * in its own route and never inside a run. The table never blocks a commit and
 * has no effect on ranking. Nothing is executed: every value is the agent's
 * reading of the change, and the pure half (`behaviorTableCore.ts`) holds
 * every check the reply must pass before it is stored.
 *
 * One of the two files under services/preview/ allowed to reach a model, with
 * `mockupService.ts` (`preview.guard.test.ts` names both).
 *
 * Serverless: the call is awaited inside the request that claimed it, nothing
 * starts after a response, and the call and its one retry share a budget that
 * ends before the claim can go stale.
 */

import Anthropic from "@anthropic-ai/sdk";
import { and, eq } from "drizzle-orm";
import { db, runsTable, suggestionsTable, tasksTable } from "@workspace/db";
import { logger } from "../../lib/logger.js";
import type { BehaviorTable, BehaviorTableStatus, ChangePreviewKind } from "../../../../../shared/types/changePreview.js";
import { classifyAgentFailure, describeFailure, forKeySource, throwIfDeclined, type FailureCode, type FailureCopy } from "../failureCopy.js";
import { thinkingOffFor } from "../modelIds.js";
import { getModel, onModelError } from "../modelSettings.js";
import { credentialProjectForRun, resolveProjectCredential } from "../projectCredentials.js";
import { loadSuggestionFiles } from "../suggestionFiles.js";
import {
  BEHAVIOR_CALL_BUDGET_MS,
  BEHAVIOR_MAX_TOKENS,
  MIN_RETRY_MS,
  PREPARING_STALE_MS,
  buildBehaviorPrompt,
  checkBehaviorRows,
  chooseBehaviorFiles,
  emptyTable,
  parseBehaviorReply,
  splitCriteria,
  type TestCaseInput,
} from "./behaviorTableCore.js";
import { claimDetailSql, completeDetailSql, rowCount } from "./detailClaim.js";
import { canPrepareBehaviorTable } from "./entitlement.js";
import { suggestionApplied, type ChangedFile } from "./mockupCore.js";

const KIND = "behavior";
const KEY = "table";
const BUSY = "preparing";

export function claimTableSql(suggestionId: number, requestedAt: string, redo: boolean, staleBefore: string) {
  return claimDetailSql({
    suggestionId,
    kind: KIND,
    key: KEY,
    busy: BUSY,
    record: emptyTable("preparing", requestedAt),
    redo,
    staleBefore,
  });
}

export function completeTableSql(suggestionId: number, requestedAt: string, record: BehaviorTable) {
  return completeDetailSql({ suggestionId, kind: KIND, key: KEY, busy: BUSY, requestedAt, record });
}

// ---------------------------------------------------------------------------
// Reading the stored state
// ---------------------------------------------------------------------------

const STATUSES: readonly BehaviorTableStatus[] = ["none", "preparing", "ready", "failed", "too_large"];

export function behaviorKindOf(preview: unknown): ChangePreviewKind | null {
  const kinds = (preview as { kinds?: unknown })?.kinds;
  if (!Array.isArray(kinds)) return null;
  return (kinds.find((k) => (k as { kind?: unknown })?.kind === KIND) as ChangePreviewKind | undefined) ?? null;
}

export function storedTable(preview: unknown): BehaviorTable | null {
  const t = behaviorKindOf(preview)?.detail?.table;
  if (!t || typeof t !== "object" || !STATUSES.includes((t as BehaviorTable).status)) return null;
  return t;
}

function isFreshPreparing(t: BehaviorTable | null, now: Date): boolean {
  if (t?.status !== "preparing" || !t.requestedAt) return false;
  return t.requestedAt >= new Date(now.getTime() - PREPARING_STALE_MS).toISOString();
}

export type PublicBehaviorTable = Omit<BehaviorTable, "failure"> & { failure?: FailureCopy };

/**
 * A stored table as it leaves the server. The failure code becomes the fixed
 * sentence and action, and a "preparing" claim that went stale reads as a
 * timed-out failure, so a page never waits on a request that died.
 */
export function publicTable(t: BehaviorTable, now: Date = new Date()): PublicBehaviorTable {
  if (t.status === "preparing" && !isFreshPreparing(t, now)) {
    return { ...t, status: "failed", failure: describeFailure("behavior_timed_out") };
  }
  const { failure, ...rest } = t;
  return failure ? { ...rest, failure: describeFailure(failure.code) } : rest;
}

/** The run page's preview with its behavior table made public. Leaves every other kind as it is. */
export function publicBehaviorPreview<T extends { kinds: Array<{ kind: string; detail?: unknown }> }>(
  preview: T | null,
  now: Date = new Date(),
): T | null {
  if (!preview) return preview;
  return {
    ...preview,
    kinds: preview.kinds.map((k) => {
      const d = k.detail as { table?: BehaviorTable } | null | undefined;
      if (k.kind !== KIND || !d?.table) return k;
      return { ...k, detail: { ...d, table: publicTable(d.table, now) } };
    }),
  };
}

// ---------------------------------------------------------------------------
// Preparing
// ---------------------------------------------------------------------------

type RunRow = typeof runsTable.$inferSelect;

/** The key a preview step spends, or why there is none (TA-3). */
export interface ResolvedKey {
  key: string | undefined;
  refusal: FailureCopy | null;
}

export interface BehaviorSuggestion {
  id: number;
  preview: unknown;
  testCases: unknown;
}

export interface BehaviorDeps {
  now: () => Date;
  loadRun: (runId: number) => Promise<RunRow | null>;
  loadSuggestion: (runId: number, suggestionId: number) => Promise<BehaviorSuggestion | null>;
  loadFiles: (suggestionId: number) => Promise<ChangedFile[]>;
  /** The run's work item: its title and acceptance criteria. */
  loadWorkItem: (run: RunRow) => Promise<{ title: string; acceptanceCriteria: string | null } | null>;
  claim: (suggestionId: number, requestedAt: string, redo: boolean, staleBefore: string) => Promise<boolean>;
  complete: (suggestionId: number, requestedAt: string, record: BehaviorTable) => Promise<boolean>;
  canPrepare: (userId: string) => Promise<boolean>;
  /** The run's PROJECT's key (TA-3), or the refusal to show the actor. */
  resolveKey: (run: { userId: string; projectId: number }, actorUserId: string) => Promise<ResolvedKey>;
  callModel: (apiKey: string, prompt: string, timeoutMs: number) => Promise<{ text: string; stopReason: string | null }>;
}

async function callModelDefault(
  apiKey: string,
  prompt: string,
  timeoutMs: number,
): Promise<{ text: string; stopReason: string | null }> {
  const client = new Anthropic({ apiKey });
  const model = await getModel("behavior_table");
  const message = await client.messages
    .create(
      {
        model,
        ...thinkingOffFor(model),
        max_tokens: BEHAVIOR_MAX_TOKENS,
        messages: [{ role: "user", content: prompt }],
      },
      { timeout: timeoutMs, maxRetries: 0 },
    )
    .catch(onModelError(model));
  throwIfDeclined(message);
  const block = message.content.find((b) => b.type === "text");
  return { text: block?.type === "text" ? block.text : "", stopReason: message.stop_reason ?? null };
}

export const defaultBehaviorDeps: BehaviorDeps = {
  now: () => new Date(),
  loadRun: async (runId) => {
    const [run] = await db.select().from(runsTable).where(eq(runsTable.id, runId));
    return run ?? null;
  },
  loadSuggestion: async (runId, suggestionId) => {
    const [s] = await db
      .select({ id: suggestionsTable.id, preview: suggestionsTable.preview, testCases: suggestionsTable.testCases })
      .from(suggestionsTable)
      .where(and(eq(suggestionsTable.id, suggestionId), eq(suggestionsTable.runId, runId)));
    return s ?? null;
  },
  loadFiles: async (suggestionId) =>
    (await loadSuggestionFiles(suggestionId)).map((f) => ({
      path: f.filePath,
      op: f.op,
      content: f.content,
      diff: f.diff,
      applyStatus: f.applyStatus,
    })),
  // Scoped through the run, which the caller already owns: the item must be
  // the run's own item in the run's own project.
  loadWorkItem: async (run) => {
    const [t] = await db
      .select({ title: tasksTable.title, acceptanceCriteria: tasksTable.acceptanceCriteria })
      .from(tasksTable)
      .where(and(eq(tasksTable.id, run.workItemId), eq(tasksTable.projectId, run.projectId)));
    return t ?? null;
  },
  claim: async (id, requestedAt, redo, staleBefore) =>
    rowCount(await db.execute(claimTableSql(id, requestedAt, redo, staleBefore))) === 1,
  complete: async (id, requestedAt, record) => rowCount(await db.execute(completeTableSql(id, requestedAt, record))) === 1,
  canPrepare: canPrepareBehaviorTable,
  resolveKey: async (run, actorUserId) => {
    const k = await resolveProjectCredential(
      await credentialProjectForRun(run),
      { kind: "model", need: "anthropic" },
      { userId: actorUserId },
    );
    return { key: k.anthropic, refusal: k.refusal };
  },
  callModel: callModelDefault,
};

/** Map a thrown call to a table failure code. Only codes whose action fits a table survive. */
function failureFor(err: unknown, keySource: string | null): FailureCode {
  const name = (err as { name?: unknown })?.name;
  if (name === "APIConnectionTimeoutError" || name === "AbortError") return "behavior_timed_out";
  const code = forKeySource(classifyAgentFailure(err), keySource);
  if (code === "timed_out") return "behavior_timed_out";
  if (code === "declined") return "behavior_declined";
  if (
    code === "invalid_credentials" ||
    code === "out_of_credit" ||
    code === "no_credentials" ||
    code === "model_unavailable" ||
    code === "model_no_access"
  ) {
    return code;
  }
  return "behavior_failed";
}

function testCasesOf(value: unknown): TestCaseInput[] {
  return Array.isArray(value) ? (value.filter((t) => t && typeof t === "object") as TestCaseInput[]) : [];
}

/** Prepare the table. Never throws: every failure is a stored status with a failureCopy code. */
export async function prepareTable(
  run: RunRow,
  input: {
    kindFiles: ChangePreviewKind["files"];
    files: ChangedFile[];
    workItem: { title: string; acceptanceCriteria: string | null } | null;
    testCases: unknown;
  },
  apiKey: string,
  requestedAt: string,
  deps: Pick<BehaviorDeps, "now" | "callModel">,
): Promise<BehaviorTable> {
  const done = () => deps.now().toISOString();
  const { criteria, capped } = splitCriteria(input.workItem?.acceptanceCriteria ?? null);
  const known = { criteria, ...(capped ? { criteriaCapped: true } : {}) };
  const fail = (code: FailureCode, extra: Partial<BehaviorTable> = {}) =>
    emptyTable(code === "behavior_too_large" ? "too_large" : "failed", requestedAt, {
      completedAt: done(),
      ...known,
      failure: { code },
      ...extra,
    });
  try {
    const choice = chooseBehaviorFiles(input.kindFiles, input.files);
    // No call is spent on a change with nothing to read.
    if (choice.files.length === 0) return fail("behavior_no_source", { notRead: choice.notRead });
    const filesRead = choice.files.map((f) => f.path);
    const read = { filesRead, notRead: choice.notRead };

    const started = deps.now().getTime();
    let reply = null;
    for (let attempt = 0; attempt < 2 && !reply; attempt++) {
      const left = BEHAVIOR_CALL_BUDGET_MS - (deps.now().getTime() - started);
      if (attempt > 0 && left < MIN_RETRY_MS) break;
      const prompt = buildBehaviorPrompt({
        title: input.workItem?.title ?? "",
        criteria,
        files: choice.files,
        testCases: testCasesOf(input.testCases),
        retry: attempt > 0,
      });
      const res = await deps.callModel(apiKey, prompt, left);
      // A reply cut off at the ceiling is never stored in part, and a retry
      // would reproduce the same cut: the guard generateTests carries.
      if (res.stopReason === "max_tokens") {
        logger.warn({ runId: run.id, files: filesRead.length, maxTokens: BEHAVIOR_MAX_TOKENS }, "Behavior table hit the output token limit — truncated");
        return fail("behavior_too_large", read);
      }
      try {
        reply = parseBehaviorReply(res.text);
      } catch (err) {
        logger.warn({ runId: run.id, attempt, err: (err as Error)?.message }, "Behavior table reply did not parse");
      }
    }
    if (!reply) return fail("behavior_unreadable", read);

    const checked = checkBehaviorRows(
      reply,
      criteria,
      filesRead,
      choice.files.filter((f) => f.created).map((f) => f.path),
    );
    logger.info(
      {
        runId: run.id,
        rows: checked.rows.length,
        dropped: checked.dropped,
        concerns: checked.concerns.length,
        droppedConcerns: checked.droppedConcerns,
        criterionCleared: checked.criterionCleared,
        filesRemoved: checked.filesRemoved,
        newBefore: checked.newBefore,
      },
      "Behavior table checked",
    );
    if (checked.rows.length === 0) return fail("behavior_no_rows", read);

    return {
      status: "ready",
      requestedAt,
      completedAt: done(),
      ...known,
      rows: checked.rows,
      uncovered: checked.uncovered,
      assumptions: checked.assumptions,
      concerns: checked.concerns,
      ...(checked.trimmed ? { trimmed: true } : {}),
      ...read,
    };
  } catch (err) {
    logger.warn({ runId: run.id, err }, "Behavior table could not be prepared");
    return fail(failureFor(err, run.agentKeySource ?? null));
  }
}

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

export interface BehaviorRequest {
  runId: number;
  suggestionId: number;
  userId: string;
  /**
   * Whether the caller works on the run's project (TA-5), decided by the
   * route through `requireRunWork`'s rule. Anyone else is told the run does
   * not exist.
   */
  mayAct: boolean;
  redo: boolean;
}

export interface BehaviorResponse {
  status: 200 | 202 | 403 | 404 | 409 | 424;
  body: { table: PublicBehaviorTable } | { error: string; failure?: FailureCopy };
}

function refused(code: FailureCode): BehaviorResponse {
  const failure = describeFailure(code);
  return { status: 409, body: { error: failure.sentence, failure } };
}

/**
 * POST /runs/:runId/suggestions/:suggestionId/behavior-table, minus Express.
 *
 * Anyone who works on the run's project (TA-5); it spends the project's key. 200 with a stored
 * table, 202 while one is being prepared elsewhere; the table itself is
 * awaited here, so the request that claimed it answers 200 with the result.
 */
export async function requestBehaviorTable(req: BehaviorRequest, deps: BehaviorDeps = defaultBehaviorDeps): Promise<BehaviorResponse> {
  const run = await deps.loadRun(req.runId);
  if (!run) return { status: 404, body: { error: "Run not found." } };
  if (!req.mayAct) return { status: 404, body: { error: "Run not found." } };
  const suggestion = await deps.loadSuggestion(req.runId, req.suggestionId);
  if (!suggestion) return { status: 404, body: { error: "Suggestion not found." } };

  // A suggestion that did not apply is stored with empty files: nothing to
  // read. Refused before anything else. No claim, no call.
  const files = await deps.loadFiles(suggestion.id);
  if (!suggestionApplied(files)) return refused("behavior_not_applicable");
  const kind = behaviorKindOf(suggestion.preview);
  if (!kind || !Array.isArray(kind.files) || kind.files.length === 0) return refused("behavior_no_kind");

  const now = deps.now();
  const current = storedTable(suggestion.preview);
  if (current?.status === "ready" && !req.redo) return { status: 200, body: { table: publicTable(current, now) } };
  if (current && isFreshPreparing(current, now)) return { status: 202, body: { table: publicTable(current, now) } };

  if (!(await deps.canPrepare(req.userId))) {
    return { status: 403, body: { error: "Behavior tables are not available for this account." } };
  }
  // The run's project's key (TA-3), the key this run used. No key, no claim and no call.
  const resolved = await deps.resolveKey(run, req.userId);
  const apiKey = resolved.key;
  if (resolved.refusal || !apiKey) {
    const failure = resolved.refusal ?? describeFailure("no_credentials");
    return { status: 424, body: { error: failure.sentence, failure } };
  }

  const requestedAt = now.toISOString();
  const staleBefore = new Date(now.getTime() - PREPARING_STALE_MS).toISOString();
  const settled = async (): Promise<BehaviorResponse> => {
    const again = await deps.loadSuggestion(req.runId, req.suggestionId);
    const t = again ? storedTable(again.preview) : null;
    if (t?.status === "ready" || t?.status === "failed" || t?.status === "too_large") {
      return { status: 200, body: { table: publicTable(t, deps.now()) } };
    }
    return { status: 202, body: { table: publicTable(t ?? emptyTable("preparing", requestedAt), deps.now()) } };
  };
  // Someone else holds the claim, or finished a moment ago.
  if (!(await deps.claim(suggestion.id, requestedAt, req.redo, staleBefore))) return settled();

  const workItem = await deps.loadWorkItem(run).catch(() => null);
  const record = await prepareTable(
    run,
    { kindFiles: kind.files, files, workItem, testCases: suggestion.testCases },
    apiKey,
    requestedAt,
    deps,
  );
  let stored = false;
  try {
    stored = await deps.complete(suggestion.id, requestedAt, record);
  } catch (err) {
    logger.warn({ runId: run.id, err }, "Behavior table could not be stored");
  }
  // Our claim was taken (it went stale) or the write failed: report what is stored.
  if (!stored) return settled();
  return { status: 200, body: { table: publicTable(record, deps.now()) } };
}
