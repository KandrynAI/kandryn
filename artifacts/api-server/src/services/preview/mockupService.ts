/**
 * The screen mockup, service half (change preview, screen mockup step, part B).
 *
 * ONE agent call, made only when a reviewer presses "Draw screen mockup", in
 * its own route and never inside a run. The drawing is an illustration: it
 * never blocks a commit and has no effect on ranking.
 *
 * This is the ONLY file under services/preview/ allowed to reach a model
 * (`preview.guard.test.ts` holds that line). Everything with a right answer
 * lives in the pure `mockupCore.ts`.
 *
 * Serverless: the draw is awaited inside the request that claimed it. Nothing
 * is started after a response (the rule `backgroundWork.guard.test.ts`
 * enforces for runs), and the call is abandoned at 170 s so a claim never
 * outlives the three minutes after which another request may take it.
 */

import Anthropic from "@anthropic-ai/sdk";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { db, runsTable, suggestionsTable } from "@workspace/db";
import { logger } from "../../lib/logger.js";
import type {
  ChangePreviewKind,
  MockupStatus,
  ScreenMockup,
} from "../../../../../shared/types/changePreview.js";
import { classifyAgentFailure, describeFailure, forKeySource, type FailureCode, type FailureCopy } from "../failureCopy.js";
import { GitService } from "../gitService.js";
import { resolveGitCreds } from "../gitToken.js";
import { thinkingOffFor } from "../modelIds.js";
import { getModel, onModelError } from "../modelSettings.js";
import { noModelKeyMessage, resolveModelKey } from "../modelKey.js";
import { getRunRepository } from "../repoResolver.js";
import { loadSuggestionFiles } from "../suggestionFiles.js";
import { buildStyleGuideBlock } from "../uiStyle/styleGuide.js";
import { loadProfileForRun } from "../uiStyleService.js";
import { canDrawScreenMockup } from "./entitlement.js";
import {
  DRAWING_STALE_MS,
  MOCKUP_CALL_TIMEOUT_MS,
  MOCKUP_CHAR_BUDGET,
  MOCKUP_MAX_TOKENS,
  angularSiblings,
  buildMockupPrompt,
  chooseScreens,
  contextCandidates,
  emptyMockup,
  fitContext,
  gateMockup,
  overLimits,
  parseMockupReply,
  screenChars,
  screenProblem,
  screenSource,
  suggestionApplied,
  type ChangedFile,
  type ScreenChoice,
  type ScreenSource,
} from "./mockupCore.js";

// ---------------------------------------------------------------------------
// The claim. One conditional UPDATE inside the preview jsonb, no new column.
//
// The ui kind sits at a different index in `kinds` from one suggestion to the
// next, so the array is rebuilt with the ui entry's `detail.mockup` replaced.
// The WHERE clause is what makes it a claim: Postgres re-checks it against
// the committed row when two requests race on the same suggestion (READ
// COMMITTED re-evaluation), so exactly one of them updates a row.
// ---------------------------------------------------------------------------

/** The preview with the ui kind's `detail.mockup` replaced. Exported for the data-layer race check. */
export function withMockup(mockup: ScreenMockup): SQL {
  return sql`jsonb_set(s.preview, '{kinds}', (
    SELECT jsonb_agg(
      CASE WHEN e.k->>'kind' = 'ui'
        THEN jsonb_set(e.k, '{detail}',
          COALESCE(NULLIF(e.k->'detail', 'null'::jsonb), '{}'::jsonb)
            || jsonb_build_object('mockup', ${JSON.stringify(mockup)}::jsonb))
        ELSE e.k END
      ORDER BY e.ord)
    FROM jsonb_array_elements(s.preview->'kinds') WITH ORDINALITY AS e(k, ord)))`;
}

/**
 * Claim the drawing. Succeeds only when the suggestion has a Screens area and
 * no fresh drawing is in progress; without `redraw`, a ready drawing also
 * refuses. Timestamps are ISO strings written only by this file, so comparing
 * them as text orders them correctly and a hand-edited value cannot make the
 * cast fail.
 */
export function claimMockupSql(suggestionId: number, requestedAt: string, redraw: boolean, staleBefore: string): SQL {
  const drawing = emptyMockup("drawing", requestedAt);
  return sql`UPDATE suggestions s SET preview = ${withMockup(drawing)}
    WHERE s.id = ${suggestionId}
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.preview->'kinds') u WHERE u->>'kind' = 'ui')
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(s.preview->'kinds') u
        WHERE u->>'kind' = 'ui' AND (
          (u#>>'{detail,mockup,status}' = 'drawing'
             AND COALESCE(u#>>'{detail,mockup,requestedAt}', '') >= ${staleBefore})
          OR (${redraw}::boolean IS FALSE AND u#>>'{detail,mockup,status}' = 'ready')))
    RETURNING s.id`;
}

/** Store the finished drawing, but only over OUR claim: a stale claim someone else took is left alone. */
export function completeMockupSql(suggestionId: number, requestedAt: string, record: ScreenMockup): SQL {
  return sql`UPDATE suggestions s SET preview = ${withMockup(record)}
    WHERE s.id = ${suggestionId}
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(s.preview->'kinds') u
        WHERE u->>'kind' = 'ui'
          AND u#>>'{detail,mockup,status}' = 'drawing'
          AND u#>>'{detail,mockup,requestedAt}' = ${requestedAt})
    RETURNING s.id`;
}

function rowCount(res: unknown): number {
  const rows = Array.isArray(res) ? res : ((res as { rows?: unknown[] })?.rows ?? []);
  return rows.length;
}

// ---------------------------------------------------------------------------
// Reading the stored state
// ---------------------------------------------------------------------------

const STATUSES: readonly MockupStatus[] = ["none", "drawing", "ready", "failed", "too_large"];

export function uiKindOf(preview: unknown): ChangePreviewKind | null {
  const kinds = (preview as { kinds?: unknown })?.kinds;
  if (!Array.isArray(kinds)) return null;
  return (kinds.find((k) => (k as { kind?: unknown })?.kind === "ui") as ChangePreviewKind | undefined) ?? null;
}

export function storedMockup(preview: unknown): ScreenMockup | null {
  const m = uiKindOf(preview)?.detail?.mockup;
  if (!m || typeof m !== "object" || !STATUSES.includes((m as ScreenMockup).status)) return null;
  return m;
}

function isFreshDrawing(m: ScreenMockup | null, now: Date): boolean {
  if (m?.status !== "drawing" || !m.requestedAt) return false;
  return m.requestedAt >= new Date(now.getTime() - DRAWING_STALE_MS).toISOString();
}

export type PublicMockup = Omit<ScreenMockup, "failure"> & { failure?: FailureCopy };

/**
 * A stored mockup as it leaves the server. The failure code becomes the fixed
 * sentence and action, and a "drawing" claim that went stale reads as a
 * timed-out failure, so a page never waits on a request that died.
 */
export function publicMockup(m: ScreenMockup, now: Date = new Date()): PublicMockup {
  if (m.status === "drawing" && !isFreshDrawing(m, now)) {
    return { ...m, status: "failed", failure: describeFailure("mockup_timed_out") };
  }
  const { failure, ...rest } = m;
  return failure ? { ...rest, failure: describeFailure(failure.code) } : rest;
}

/** The run page's preview with its mockup made public. Leaves every other kind as it is. */
export function publicPreviewDetail<T extends { kinds: Array<{ kind: string; detail?: unknown }> }>(
  preview: T | null,
  now: Date = new Date(),
): T | null {
  if (!preview) return preview;
  return {
    ...preview,
    kinds: preview.kinds.map((k) => {
      const d = k.detail as { mockup?: ScreenMockup } | null | undefined;
      if (k.kind !== "ui" || !d?.mockup) return k;
      return { ...k, detail: { ...d, mockup: publicMockup(d.mockup, now) } };
    }),
  };
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

type RunRow = typeof runsTable.$inferSelect;

export interface RepoReader {
  fetchFilePaths(): Promise<string[]>;
  fetchFileWithSha(path: string): Promise<{ content: string; sha: string } | null>;
}

export interface MockupDeps {
  now: () => Date;
  loadRun: (runId: number) => Promise<RunRow | null>;
  loadSuggestion: (runId: number, suggestionId: number) => Promise<{ id: number; preview: unknown } | null>;
  loadFiles: (suggestionId: number) => Promise<ChangedFile[]>;
  claim: (suggestionId: number, requestedAt: string, redraw: boolean, staleBefore: string) => Promise<boolean>;
  complete: (suggestionId: number, requestedAt: string, record: ScreenMockup) => Promise<boolean>;
  canDraw: (userId: string) => Promise<boolean>;
  resolveKey: (ownerUserId: string) => Promise<string | undefined>;
  loadProfile: (projectId: number, ownerUserId: string) => Promise<Awaited<ReturnType<typeof loadProfileForRun>>>;
  openRepo: (run: RunRow) => Promise<RepoReader | null>;
  callModel: (apiKey: string, prompt: string) => Promise<{ text: string; stopReason: string | null }>;
}

async function callModelDefault(apiKey: string, prompt: string): Promise<{ text: string; stopReason: string | null }> {
  const client = new Anthropic({ apiKey });
  const model = await getModel("screen_mockup");
  const message = await client.messages
    .create(
      {
        model,
        ...thinkingOffFor(model),
        max_tokens: MOCKUP_MAX_TOKENS,
        messages: [{ role: "user", content: prompt }],
      },
      { timeout: MOCKUP_CALL_TIMEOUT_MS, maxRetries: 0 },
    )
    .catch(onModelError(model));
  const block = message.content.find((b) => b.type === "text");
  return { text: block?.type === "text" ? block.text : "", stopReason: message.stop_reason ?? null };
}

export const defaultMockupDeps: MockupDeps = {
  now: () => new Date(),
  loadRun: async (runId) => {
    const [run] = await db.select().from(runsTable).where(eq(runsTable.id, runId));
    return run ?? null;
  },
  loadSuggestion: async (runId, suggestionId) => {
    const [s] = await db
      .select({ id: suggestionsTable.id, preview: suggestionsTable.preview })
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
  claim: async (id, requestedAt, redraw, staleBefore) =>
    rowCount(await db.execute(claimMockupSql(id, requestedAt, redraw, staleBefore))) === 1,
  complete: async (id, requestedAt, record) => rowCount(await db.execute(completeMockupSql(id, requestedAt, record))) === 1,
  canDraw: canDrawScreenMockup,
  resolveKey: async (owner) => (await resolveModelKey(owner, "anthropic")).key,
  loadProfile: loadProfileForRun,
  openRepo: async (run) => {
    const repo = await getRunRepository(run);
    if (!repo?.url) return null;
    const creds = await resolveGitCreds(run.userId);
    return GitService.forRepo(repo.id, { githubToken: creds.githubToken, azureReposToken: creds.azureReposToken });
  },
  callModel: callModelDefault,
};

/** Map a thrown call to a mockup failure code. Only codes whose action fits a drawing survive. */
function failureFor(err: unknown, keySource: string | null): FailureCode {
  const name = (err as { name?: unknown })?.name;
  if (name === "APIConnectionTimeoutError" || name === "AbortError") return "mockup_timed_out";
  const code = forKeySource(classifyAgentFailure(err), keySource);
  if (code === "timed_out") return "mockup_timed_out";
  if (
    code === "invalid_credentials" ||
    code === "out_of_credit" ||
    code === "no_credentials" ||
    code === "model_unavailable" ||
    code === "model_no_access"
  ) {
    return code;
  }
  return "mockup_failed";
}

function tokenNamesOf(profile: Awaited<ReturnType<typeof loadProfileForRun>>): string[] {
  const t = profile?.tokens;
  if (!t) return [];
  const all = [...t.colors, ...t.typography, ...t.radius, ...t.spacing, ...t.shadows, ...t.other];
  return [...new Set(all.map((x) => x.name).filter((n) => typeof n === "string" && n.startsWith("--")))];
}

async function readText(repo: RepoReader | null, path: string): Promise<string | null> {
  if (!repo) return null;
  try {
    return (await repo.fetchFileWithSha(path))?.content ?? null;
  } catch {
    return null;
  }
}

/** Draw the screens. Never throws: every failure is a stored status with a failureCopy code. */
export async function drawMockup(
  run: RunRow,
  choice: ScreenChoice,
  apiKey: string,
  requestedAt: string,
  deps: Pick<MockupDeps, "now" | "loadProfile" | "openRepo" | "callModel">,
): Promise<ScreenMockup> {
  const done = () => deps.now().toISOString();
  const fail = (code: FailureCode, extra: Partial<ScreenMockup> = {}) =>
    emptyMockup(code === "mockup_too_large" ? "too_large" : "failed", requestedAt, {
      completedAt: done(),
      failure: { code },
      ...extra,
    });
  try {
    const repo = await deps.openRepo(run).catch(() => null);
    const tree = repo ? await repo.fetchFilePaths().catch(() => null) : null;
    const profile = await deps.loadProfile(run.projectId, run.userId).catch(() => null);

    // Each screen's files. An Angular sibling that cannot be read is simply absent.
    const sources: ScreenSource[] = [];
    for (const plan of choice.screens) {
      const siblings: Array<{ path: string; content: string }> = [];
      for (const group of angularSiblings(plan)) {
        for (const p of group) {
          const content = await readText(repo, p);
          if (content !== null) {
            siblings.push({ path: p, content });
            break;
          }
        }
      }
      sources.push(screenSource(plan, siblings));
    }

    // A screen with nothing to draw from is listed, never sent: no call is
    // spent drawing an empty file, and an edit is never drawn as new.
    const notDrawn = [...choice.notDrawn];
    const drawable: ScreenSource[] = [];
    for (const s of sources) {
      const problem = screenProblem(s);
      if (problem) notDrawn.push({ path: s.path, reason: problem });
      else drawable.push(s);
    }
    if (drawable.length === 0) return fail("mockup_no_source", { notDrawn });

    // The screens' own source counts first against the budget.
    const kept: ScreenSource[] = [];
    let used = 0;
    for (const s of drawable) {
      const n = screenChars(s);
      if (used + n > MOCKUP_CHAR_BUDGET) notDrawn.push({ path: s.path, reason: "too_large" });
      else {
        kept.push(s);
        used += n;
      }
    }
    if (kept.length === 0) return fail("mockup_too_large");

    const candidates = contextCandidates(profile, kept, tree);
    const read: Array<{ path: string; content: string }> = [];
    for (const p of candidates) {
      const content = await readText(repo, p);
      if (content !== null) read.push({ path: p, content });
    }
    const context = fitContext(read, MOCKUP_CHAR_BUDGET - used);
    const tokenNames = tokenNamesOf(profile);
    const styleGuide = profile
      ? buildStyleGuideBlock({
          framework: profile.framework,
          tokens: profile.tokens,
          components: profile.components,
          conventions: profile.conventions,
          exemplars: profile.exemplars,
        }).text || null
      : null;

    let screens = null;
    for (let attempt = 0; attempt < 2 && !screens; attempt++) {
      const prompt = buildMockupPrompt({ screens: kept, context, styleGuide, tokenNames, retry: attempt > 0 });
      const reply = await deps.callModel(apiKey, prompt);
      // A reply cut off at the ceiling is unparseable, and a retry reproduces
      // the same truncation: the same guard generateTests carries.
      if (reply.stopReason === "max_tokens") {
        logger.warn({ runId: run.id, screens: kept.length, maxTokens: MOCKUP_MAX_TOKENS }, "Screen mockup hit the output token limit — truncated");
        return fail("mockup_too_large");
      }
      try {
        screens = parseMockupReply(reply.text, kept);
      } catch (err) {
        logger.warn({ runId: run.id, attempt, err: (err as Error)?.message }, "Screen mockup reply did not parse");
      }
    }
    if (!screens) return fail("mockup_unreadable");

    const gate = gateMockup(screens, tokenNames);
    if (!gate.ok) {
      // The pattern's NAME is logged, never the matched text.
      logger.warn({ runId: run.id, gate: gate.gate, pattern: gate.pattern }, "Screen mockup rejected by a safety check");
      return fail("mockup_rejected");
    }
    if (gate.droppedVars > 0) logger.info({ runId: run.id, dropped: gate.droppedVars }, "Screen mockup: unknown tokens dropped");

    const record: ScreenMockup = {
      status: "ready",
      requestedAt,
      completedAt: done(),
      screens: gate.screens,
      notDrawn,
      contextFiles: context.map((c) => c.path),
    };
    return overLimits(record) ? fail("mockup_too_large") : record;
  } catch (err) {
    logger.warn({ runId: run.id, err }, "Screen mockup could not be drawn");
    return fail(failureFor(err, run.agentKeySource ?? null));
  }
}

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

export interface MockupRequest {
  runId: number;
  suggestionId: number;
  userId: string;
  isAdmin: boolean;
  redraw: boolean;
}

export interface MockupResponse {
  status: 200 | 202 | 403 | 404 | 409 | 424;
  body: { mockup: PublicMockup } | { error: string; failure?: FailureCopy };
}

/**
 * POST /runs/:runId/suggestions/:suggestionId/screen-mockup, minus Express.
 *
 * Owner-only to generate, as Veria is: drawing spends the run owner's key.
 * 200 with a stored drawing, 202 while one is being drawn elsewhere, and the
 * drawing itself is awaited here, so the request that claimed it answers 200
 * with the result.
 */
export async function requestScreenMockup(req: MockupRequest, deps: MockupDeps = defaultMockupDeps): Promise<MockupResponse> {
  const run = await deps.loadRun(req.runId);
  if (!run) return { status: 404, body: { error: "Run not found." } };
  if (run.userId !== req.userId) {
    return { status: 403, body: { error: "Only the run owner can draw a screen mockup." } };
  }
  const suggestion = await deps.loadSuggestion(req.runId, req.suggestionId);
  if (!suggestion) return { status: 404, body: { error: "Suggestion not found." } };

  // A suggestion that did not apply has no content to draw: its files are
  // stored empty. Refused before anything else, so a drawing stored before
  // this check is not served either. No claim, no call.
  const files = await deps.loadFiles(suggestion.id);
  if (!suggestionApplied(files)) {
    const failure = describeFailure("mockup_not_applicable");
    return { status: 409, body: { error: failure.sentence, failure } };
  }

  const ui = uiKindOf(suggestion.preview);
  const noScreens = { status: 409 as const, body: { error: "This suggestion has no screens to draw." } };
  if (!ui) return noScreens;
  const choice = chooseScreens(ui.files, files);
  if (choice.screens.length === 0) return noScreens;

  const now = deps.now();
  const current = storedMockup(suggestion.preview);
  if (current?.status === "ready" && !req.redraw) return { status: 200, body: { mockup: publicMockup(current, now) } };
  if (current && isFreshDrawing(current, now)) return { status: 202, body: { mockup: publicMockup(current, now) } };

  if (!(await deps.canDraw(req.userId))) {
    return { status: 403, body: { error: "Screen mockups are not available for this account." } };
  }
  // The run owner's key, which is the key this run used. No key, no claim and no call.
  const apiKey = await deps.resolveKey(run.userId);
  if (!apiKey) return { status: 424, body: { error: noModelKeyMessage(req.isAdmin) } };

  const requestedAt = now.toISOString();
  const staleBefore = new Date(now.getTime() - DRAWING_STALE_MS).toISOString();
  if (!(await deps.claim(suggestion.id, requestedAt, req.redraw, staleBefore))) {
    // Someone else holds the drawing, or finished it a moment ago.
    const again = await deps.loadSuggestion(req.runId, req.suggestionId);
    const m = again ? storedMockup(again.preview) : null;
    if (m?.status === "ready" || m?.status === "failed" || m?.status === "too_large") {
      return { status: 200, body: { mockup: publicMockup(m, deps.now()) } };
    }
    return { status: 202, body: { mockup: publicMockup(m ?? emptyMockup("drawing", requestedAt), deps.now()) } };
  }

  const record = await drawMockup(run, choice, apiKey, requestedAt, deps);
  let stored = false;
  try {
    stored = await deps.complete(suggestion.id, requestedAt, record);
  } catch (err) {
    logger.warn({ runId: run.id, err }, "Screen mockup could not be stored");
  }
  if (!stored) {
    // Our claim was taken (it went stale) or the write failed: report what is
    // stored rather than a drawing nobody can load again.
    const again = await deps.loadSuggestion(req.runId, req.suggestionId);
    const m = again ? storedMockup(again.preview) : null;
    return { status: 202, body: { mockup: publicMockup(m ?? emptyMockup("drawing", requestedAt), deps.now()) } };
  }
  return { status: 200, body: { mockup: publicMockup(record, deps.now()) } };
}
