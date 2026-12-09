/**
 * The change-preview step (PV-1).
 *
 * Runs straight after a run's suggestions are persisted, classifies each
 * suggestion's change set, and writes `suggestions.preview` and
 * `suggestions.preview_status`.
 *
 * BEST EFFORT, LIKE `resolveStyleGuide` (runService.ts:148-202). It never
 * throws, never rejects and never touches the run row: a run must succeed with
 * the preview entirely broken. The work is pure classification over rows that
 * are already in the database, so it adds one read and one write per
 * suggestion and no awaitable work that outlives the request — nothing here is
 * started after a response, which is what `backgroundWork.guard.test.ts`
 * exists to prevent.
 */

import { eq } from "drizzle-orm";
import { db, suggestionsTable, type SuggestionFileRow } from "@workspace/db";
import { logger } from "../../lib/logger.js";
import type {
  ChangePreview,
  ChangePreviewFailure,
  ChangePreviewStatus,
} from "../../../../../shared/types/changePreview.js";
import { CHANGE_PREVIEW_FAILURE_MESSAGES } from "../../../../../shared/types/changePreview.js";
import type { StackProfile } from "../../stack/detector.js";
import { loadFilesForSuggestions } from "../suggestionFiles.js";
import { classifyChange, type ClassifyFileInput, type ClassifyResult } from "./classify.js";
import { canUsePreview } from "./entitlement.js";

/** What gets written for one suggestion. */
export interface PreviewRecord {
  preview: ChangePreview;
  status: ChangePreviewStatus;
}

/** Injected so the pure half can be tested, mirroring `runEvents`' writer. */
export type PreviewWriter = (suggestionId: number, record: PreviewRecord) => Promise<void>;

type Classifier = (files: ClassifyFileInput[], stack: StackProfile | null) => ClassifyResult;

function failed(code: ChangePreviewFailure["code"], now: string): PreviewRecord {
  return {
    status: "failed",
    preview: {
      version: 1,
      generatedAt: now,
      kinds: [],
      ignored: [],
      unclassified: [],
      // A fixed sentence chosen here, never a raw error and never customer text.
      failure: { code, message: CHANGE_PREVIEW_FAILURE_MESSAGES[code] },
    },
  };
}

/**
 * The pure half: files in, record out. Exported for its test.
 *
 * A change set with no recognised kind is `not_applicable` rather than empty —
 * the ignored and unclassified lists are still stored, so a reviewer asking
 * "why is there no preview" has the answer without a re-run.
 */
export function buildPreviewRecord(
  files: ClassifyFileInput[],
  stack: StackProfile | null,
  now: string = new Date().toISOString(),
  classify: Classifier = classifyChange,
): PreviewRecord {
  let result: ClassifyResult;
  try {
    result = classify(files, stack);
  } catch (err) {
    logger.warn({ err }, "Change preview classification threw");
    return failed("classifier_error", now);
  }

  if (result.cappedPaths.length > 0) {
    // Not stored: the preview shape carries paths and rule ids only. Logged so
    // a surprising classification on a very large file is explainable.
    logger.info({ capped: result.cappedPaths.length }, "Change preview classified some files by path alone");
  }

  return {
    status: result.kinds.length > 0 ? "ready" : "not_applicable",
    preview: {
      version: 1,
      generatedAt: now,
      kinds: result.kinds,
      ignored: result.ignored,
      unclassified: result.unclassified,
    },
  };
}

const writeRecord: PreviewWriter = async (suggestionId, record) => {
  await db
    .update(suggestionsTable)
    .set({ preview: record.preview, previewStatus: record.status })
    .where(eq(suggestionsTable.id, suggestionId));
};

function toInputs(rows: SuggestionFileRow[]): ClassifyFileInput[] {
  return rows.map((r) => ({ filePath: r.filePath, op: r.op, content: r.content }));
}

/**
 * Classify and store a preview for each of these suggestions.
 *
 * Resolves to the number written. Never rejects: every failure is logged and
 * swallowed, and a suggestion whose files could not be read is recorded as
 * `failed` so the card says so rather than showing nothing.
 *
 * `userId` is the RUN OWNER, not the actor — the same rule `loadProfileForRun`
 * and `resolveModelKey` follow.
 */
export async function previewSuggestions(
  suggestionIds: number[],
  userId: string,
  stack: StackProfile | null,
  deps: {
    write?: PreviewWriter;
    loadFiles?: typeof loadFilesForSuggestions;
    canUse?: typeof canUsePreview;
  } = {},
): Promise<number> {
  const write = deps.write ?? writeRecord;
  const loadFiles = deps.loadFiles ?? loadFilesForSuggestions;
  const canUse = deps.canUse ?? canUsePreview;

  try {
    if (suggestionIds.length === 0) return 0;
    if (!(await canUse(userId))) return 0;

    const now = new Date().toISOString();
    let filesBySuggestion: Record<number, SuggestionFileRow[]> = {};
    let loadFailed = false;
    try {
      filesBySuggestion = await loadFiles(suggestionIds);
    } catch (err) {
      logger.warn({ err, suggestions: suggestionIds.length }, "Change preview could not read suggestion files");
      loadFailed = true;
    }

    let written = 0;
    for (const id of suggestionIds) {
      const record = loadFailed
        ? failed("files_unavailable", now)
        : buildPreviewRecord(toInputs(filesBySuggestion[id] ?? []), stack, now);
      try {
        await write(id, record);
        written += 1;
      } catch (err) {
        logger.warn({ err, suggestionId: id }, "Change preview could not be stored");
      }
    }
    return written;
  } catch (err) {
    logger.warn({ err }, "Change preview step failed");
    return 0;
  }
}
