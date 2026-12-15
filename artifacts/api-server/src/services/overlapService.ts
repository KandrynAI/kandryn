/**
 * File overlap between runs: the database half (see overlapCore.ts).
 *
 * Reads only what Kandryn stores: runs, plan files, suggestion files and the
 * work item's status. No repository host is called to draw the note.
 * Every run it can name comes from a project the viewer may read (TA-1), in
 * the query and again in `findOverlaps`.
 */
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import {
  db,
  changePlanFilesTable,
  changePlansTable,
  projectsTable,
  repositoriesTable,
  runsTable,
  suggestionFilesTable,
  suggestionsTable,
  tasksTable,
  type RunStatus,
} from "@workspace/db";
import { readableProjectCondition } from "./access.js";
import { displayName } from "./runClaims.js";
import { findOverlaps, overlapState, repoKey, type OverlapEntry, type OverlapState } from "./overlapCore.js";

/** What the page is told about one other run. Display names only. */
export interface OverlapView {
  runId: number;
  workItem: { id: number; externalId: string | null; title: string };
  startedBy: string;
  startedByMe: boolean;
  state: OverlapState;
  sharedFiles: string[];
  /** Shared files beyond the ones listed. */
  moreFiles: number;
}

/** At most this many shared paths are listed per run; the rest are counted. */
export const OVERLAP_FILES_SHOWN = 10;
/** The newest runs considered on a repository. Older ones are long settled. */
const RUN_LIMIT = 300;
const CONSIDERED: RunStatus[] = ["queued", "running", "awaiting_review", "held", "succeeded"];

interface LoadedEntry extends OverlapEntry {
  starter: string;
  item: { id: number; externalId: string | null; title: string };
}

async function readableProjectIds(viewerId: string): Promise<Set<number>> {
  const rows = await db.select({ id: projectsTable.id }).from(projectsTable).where(readableProjectCondition(viewerId));
  return new Set(rows.map((r) => r.id));
}

/**
 * The repositories, in projects the viewer may read, that are the same
 * repository as `seedIds`: those rows, and any other row with the same URL.
 */
async function sameRepositories(seedIds: number[], readable: Set<number>): Promise<Map<number, string | null>> {
  if (readable.size === 0) return new Map();
  const rows = await db
    .select({ id: repositoriesTable.id, url: repositoriesTable.url, projectId: repositoriesTable.projectId })
    .from(repositoriesTable)
    .where(inArray(repositoriesTable.projectId, [...readable]));
  const seedKeys = new Set(
    rows.filter((r) => seedIds.includes(r.id)).map((r) => repoKey(r.url)).filter((k): k is string => k != null),
  );
  const out = new Map<number, string | null>();
  for (const r of rows) {
    const key = repoKey(r.url);
    if (seedIds.includes(r.id) || (key != null && seedKeys.has(key))) out.set(r.id, key);
  }
  return out;
}

async function loadEntries(repos: Map<number, string | null>, readable: Set<number>, now: Date): Promise<LoadedEntry[]> {
  if (repos.size === 0 || readable.size === 0) return [];
  const runs = await db
    .select({
      id: runsTable.id,
      projectId: runsTable.projectId,
      workItemId: runsTable.workItemId,
      repositoryId: runsTable.repositoryId,
      status: runsTable.status,
      committedSuggestionId: runsTable.committedSuggestionId,
      prUrl: runsTable.prUrl,
      finishedAt: runsTable.finishedAt,
      userId: runsTable.userId,
      runByUserId: runsTable.runByUserId,
      externalId: tasksTable.externalId,
      title: tasksTable.title,
    })
    .from(runsTable)
    .innerJoin(tasksTable, eq(tasksTable.id, runsTable.workItemId))
    .where(
      and(
        inArray(runsTable.repositoryId, [...repos.keys()]),
        inArray(runsTable.projectId, [...readable]),
        inArray(runsTable.status, CONSIDERED),
        ne(tasksTable.status, "done"),
      ),
    )
    .orderBy(desc(runsTable.id))
    .limit(RUN_LIMIT);
  if (runs.length === 0) return [];

  // Newest first, so the first run seen per item is its latest.
  const latest = new Set<number>();
  const latestCommitted = new Set<number>();
  const seenItem = new Set<number>();
  const seenCommittedItem = new Set<number>();
  for (const r of runs) {
    if (!seenItem.has(r.workItemId)) {
      seenItem.add(r.workItemId);
      latest.add(r.id);
    }
    if (r.committedSuggestionId != null && !seenCommittedItem.has(r.workItemId)) {
      seenCommittedItem.add(r.workItemId);
      latestCommitted.add(r.id);
    }
  }

  const states = new Map<number, OverlapState | null>();
  for (const r of runs) {
    states.set(
      r.id,
      overlapState(
        {
          status: r.status,
          committed: r.committedSuggestionId != null,
          hasPullRequest: r.prUrl != null,
          itemDone: false,
          latestOnItem: latest.has(r.id),
          latestCommittedOnItem: latestCommitted.has(r.id),
          finishedAt: r.finishedAt,
        },
        now,
      ),
    );
  }
  const taking = runs.filter((r) => states.get(r.id) != null);
  if (taking.length === 0) return [];
  const ids = taking.map((r) => r.id);
  const files = new Map<number, Set<string>>(ids.map((id) => [id, new Set<string>()]));

  // The current plan revision's files, for a run that is not committed.
  const plans = await db
    .select({ runId: changePlansTable.runId, revision: changePlansTable.revision, path: changePlanFilesTable.filePath })
    .from(changePlanFilesTable)
    .innerJoin(changePlansTable, eq(changePlansTable.id, changePlanFilesTable.planId))
    .where(and(inArray(changePlansTable.runId, ids), eq(changePlansTable.superseded, false)));
  const topRevision = new Map<number, number>();
  for (const p of plans) topRevision.set(p.runId, Math.max(topRevision.get(p.runId) ?? 0, p.revision));
  const committedRuns = new Map(taking.filter((r) => r.committedSuggestionId != null).map((r) => [r.id, r.committedSuggestionId!]));
  for (const p of plans) {
    if (committedRuns.has(p.runId) || p.revision !== topRevision.get(p.runId)) continue;
    files.get(p.runId)!.add(p.path);
  }

  // The current suggestions' files; for a committed run, only what it committed.
  const sugs = await db
    .select({ runId: suggestionsTable.runId, suggestionId: suggestionsTable.id, path: suggestionFilesTable.filePath })
    .from(suggestionFilesTable)
    .innerJoin(suggestionsTable, eq(suggestionsTable.id, suggestionFilesTable.suggestionId))
    .where(and(inArray(suggestionsTable.runId, ids), eq(suggestionsTable.superseded, false)));
  for (const s of sugs) {
    const committed = committedRuns.get(s.runId);
    if (committed != null && committed !== s.suggestionId) continue;
    files.get(s.runId)!.add(s.path);
  }

  return taking.map((r) => ({
    runId: r.id,
    projectId: r.projectId,
    workItemId: r.workItemId,
    repositoryId: r.repositoryId,
    repoKey: r.repositoryId != null ? repos.get(r.repositoryId) ?? null : null,
    state: states.get(r.id) ?? null,
    files: [...files.get(r.id)!],
    starter: r.runByUserId ?? r.userId,
    item: { id: r.workItemId, externalId: r.externalId, title: r.title },
  }));
}

async function toView(o: { entry: LoadedEntry; sharedFiles: string[] }, viewerId: string): Promise<OverlapView> {
  return {
    runId: o.entry.runId,
    workItem: o.entry.item,
    startedBy: await displayName(o.entry.starter),
    startedByMe: o.entry.starter === viewerId,
    state: o.entry.state!,
    sharedFiles: o.sharedFiles.slice(0, OVERLAP_FILES_SHOWN),
    moreFiles: Math.max(0, o.sharedFiles.length - OVERLAP_FILES_SHOWN),
  };
}

/**
 * The other runs that share files with this one, for its run page. Empty when
 * the run itself is not taking part (failed, canceled, done, no files yet).
 */
export async function runOverlaps(
  viewerId: string,
  run: { id: number; repositoryId: number | null },
  now = new Date(),
): Promise<OverlapView[]> {
  if (run.repositoryId == null) return [];
  const readable = await readableProjectIds(viewerId);
  const repos = await sameRepositories([run.repositoryId], readable);
  const entries = await loadEntries(repos, readable, now);
  const target = entries.find((e) => e.runId === run.id);
  if (!target || target.state == null) return [];
  return Promise.all(findOverlaps(target, entries, readable).map((o) => toView(o, viewerId)));
}

/**
 * For the board: per work item of `projectId`, the other runs its own runs
 * share files with, merged by run.
 */
export async function boardOverlaps(viewerId: string, projectId: number, now = new Date()): Promise<Map<number, OverlapView[]>> {
  const readable = await readableProjectIds(viewerId);
  if (!readable.has(projectId)) return new Map();
  const own = await db
    .select({ id: repositoriesTable.id })
    .from(repositoriesTable)
    .where(eq(repositoriesTable.projectId, projectId));
  const repos = await sameRepositories(own.map((r) => r.id), readable);
  const entries = await loadEntries(repos, readable, now);
  const byItem = new Map<number, Map<number, { entry: LoadedEntry; sharedFiles: Set<string> }>>();
  for (const e of entries) {
    if (e.projectId !== projectId || e.state == null) continue;
    for (const o of findOverlaps(e, entries, readable)) {
      const item = byItem.get(e.workItemId) ?? new Map();
      const prior = item.get(o.entry.runId);
      if (prior) for (const f of o.sharedFiles) prior.sharedFiles.add(f);
      else item.set(o.entry.runId, { entry: o.entry, sharedFiles: new Set(o.sharedFiles) });
      byItem.set(e.workItemId, item);
    }
  }
  const out = new Map<number, OverlapView[]>();
  for (const [itemId, others] of byItem) {
    out.set(
      itemId,
      await Promise.all(
        [...others.values()].map((o) => toView({ entry: o.entry, sharedFiles: [...o.sharedFiles].sort() }, viewerId)),
      ),
    );
  }
  return out;
}
