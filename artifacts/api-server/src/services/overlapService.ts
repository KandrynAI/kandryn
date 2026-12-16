/**
 * File overlap between runs: the database half (see overlapCore.ts).
 *
 * Reads only what Kandryn stores: runs, plan files, suggestion files and the
 * work item's status. No repository host is called to draw the note.
 * Every run it can name comes from a project the viewer may read (TA-1), in
 * the query and again in `findOverlaps`. The board reuses one repository's
 * comparison for a few seconds (`repositorySnapshot`), computed across every
 * project on that repository and filtered to the viewer's readable projects
 * on every request, so the reuse never widens what a viewer is shown.
 */
import { and, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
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
import { governingTeamId } from "./accessCore.js";
import { displayName } from "./runClaims.js";
import { findOverlaps, overlapState, repoKey, STATE_ORDER, type OverlapEntry, type OverlapState } from "./overlapCore.js";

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
/**
 * The board carries less per item than the run page: at most this many other
 * runs, newest first within the most pressing state, and this many files
 * each. The rest are counted (`moreOverlaps`, `moreFiles`); the run page keeps
 * the full list.
 */
export const BOARD_OVERLAPS_SHOWN = 5;
export const BOARD_FILES_SHOWN = 5;
/** The newest runs considered on a repository. Older ones are long settled. */
const RUN_LIMIT = 300;
/** The most runs one board snapshot reads, across every project on the repository. */
const SNAPSHOT_RUN_CEILING = 3000;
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

async function loadEntries(
  repos: Map<number, string | null>,
  /** Null for the board snapshot: every project's runs on the repository, RUN_LIMIT newest per project. */
  readable: Set<number> | null,
  now: Date,
): Promise<LoadedEntry[]> {
  const perProject = readable == null;
  if (repos.size === 0 || readable?.size === 0) return [];
  let runs = await db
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
        readable == null ? undefined : inArray(runsTable.projectId, [...readable]),
        inArray(runsTable.status, CONSIDERED),
        ne(tasksTable.status, "done"),
      ),
    )
    .orderBy(desc(runsTable.id))
    .limit(perProject ? SNAPSHOT_RUN_CEILING : RUN_LIMIT);
  if (perProject) {
    // Newest first: keep each project's RUN_LIMIT newest, so one busy
    // workspace on a shared URL cannot push another's runs out of the window.
    const perProjectCount = new Map<number, number>();
    for (let i = runs.length - 1; i >= 0; i--) perProjectCount.set(runs[i].projectId, 0);
    runs = runs.filter((r) => {
      const n = (perProjectCount.get(r.projectId) ?? 0) + 1;
      perProjectCount.set(r.projectId, n);
      return n <= RUN_LIMIT;
    });
  }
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

async function toView(
  o: { entry: LoadedEntry; sharedFiles: string[] },
  viewerId: string,
  filesShown = OVERLAP_FILES_SHOWN,
): Promise<OverlapView> {
  return {
    runId: o.entry.runId,
    workItem: o.entry.item,
    startedBy: await displayName(o.entry.starter),
    startedByMe: o.entry.starter === viewerId,
    state: o.entry.state!,
    sharedFiles: o.sharedFiles.slice(0, filesShown),
    moreFiles: Math.max(0, o.sharedFiles.length - filesShown),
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

// --- the board's snapshot (RUN SAFETY k) -------------------------------------
//
// Measured on a project with 300 runs: the board's overlap check took about
// 43 ms per call with ordinary overlap and 80 to 115 ms when most items share
// files, almost all of it the run-against-run comparison, and the board runs
// it for every viewer on every 5 second refresh. The comparison depends only
// on the repository's runs, never on who is looking, so it is computed once
// per repository and reused for SNAPSHOT_TTL_MS. What is viewer-specific, the
// readable projects, is applied on every request after the reuse.

/** How long one repository's comparison is reused. The board refreshes every 5 s. */
export const SNAPSHOT_TTL_MS = 10_000;
/** Snapshots kept per instance; the oldest is dropped past this. */
const SNAPSHOT_MAX = 200;

interface RepositorySnapshot {
  entries: LoadedEntry[];
  /** Every other run sharing a file with each run, in ANY project. Never sent as is: filtered per viewer. */
  pairs: Map<number, Array<{ entry: LoadedEntry; sharedFiles: string[] }>>;
}
const snapshots = new Map<string, { at: number; value: Promise<RepositorySnapshot> }>();

/** For tests: forget every snapshot. */
export function clearOverlapSnapshots(): void {
  snapshots.clear();
}

/** One repository: its normalised URL, or its own id when it has no URL. */
function snapshotKey(repo: { id: number; url: string | null }): string {
  const key = repoKey(repo.url);
  return key != null ? `url:${key}` : `id:${repo.id}`;
}

async function buildSnapshot(seed: { id: number; url: string | null }, now: Date): Promise<RepositorySnapshot> {
  const key = repoKey(seed.url);
  const repos = new Map<number, string | null>([[seed.id, key]]);
  if (key != null) {
    // Narrow in SQL by the URL's last segment, then match the normalised key exactly.
    const last = key.slice(key.lastIndexOf("/") + 1).replace(/[\\%_]/g, (c) => `\\${c}`);
    const rows = await db
      .select({ id: repositoriesTable.id, url: repositoriesTable.url })
      .from(repositoriesTable)
      .where(and(isNotNull(repositoriesTable.url), sql`lower(${repositoriesTable.url}) like ${`%${last}%`}`));
    for (const r of rows) if (repoKey(r.url) === key) repos.set(r.id, key);
  }
  const entries = await loadEntries(repos, null, now);
  const everyProject = new Set(entries.map((e) => e.projectId));
  const pairs = new Map<number, Array<{ entry: LoadedEntry; sharedFiles: string[] }>>();
  for (const e of entries) {
    if (e.state == null) continue;
    pairs.set(e.runId, findOverlaps(e, entries, everyProject));
  }
  return { entries, pairs };
}

/** The repository's comparison, reused for SNAPSHOT_TTL_MS. Concurrent callers share one build. */
function repositorySnapshot(seed: { id: number; url: string | null }, now: Date): Promise<RepositorySnapshot> {
  const key = snapshotKey(seed);
  const hit = snapshots.get(key);
  if (hit && Date.now() - hit.at < SNAPSHOT_TTL_MS) return hit.value;
  const value = buildSnapshot(seed, now);
  snapshots.set(key, { at: Date.now(), value });
  value.catch(() => {
    if (snapshots.get(key)?.value === value) snapshots.delete(key);
  });
  while (snapshots.size > SNAPSHOT_MAX) snapshots.delete(snapshots.keys().next().value!);
  return value;
}

/**
 * For the board: per work item of `projectId`, the other runs its own runs
 * share files with, merged by run. The comparison comes from the repository's
 * snapshot; which of those runs this viewer may see is decided here, on every
 * request, by the same readable-project rule the run page uses, narrowed to
 * one workspace: on a shared project's board, the projects shared in that
 * workspace; on a personal project's board (which has no workspace), the
 * viewer's active view, the active workspace's shared projects and their own
 * personal ones (`activeViewCondition`). A person in two workspaces never sees
 * runs from both named on one board.
 */
/** One board item's overlaps: the runs carried, and how many more readable runs there are. */
export interface BoardItemOverlaps {
  shown: OverlapView[];
  more: number;
}

export async function boardOverlaps(
  viewerId: string,
  projectId: number,
  activeTeamId: number | null,
  now = new Date(),
): Promise<Map<number, BoardItemOverlaps>> {
  const readableRows = await db
    .select({ id: projectsTable.id, teamId: projectsTable.teamId, visibility: projectsTable.visibility })
    .from(projectsTable)
    .where(readableProjectCondition(viewerId));
  const viewed = readableRows.find((r) => r.id === projectId);
  if (!viewed) return new Map();
  // A readable personal project is always the viewer's own (TA-1), so a null
  // governing workspace below means "one of the viewer's personal projects".
  const workspace = governingTeamId(viewed);
  const inScope = (r: (typeof readableRows)[number]): boolean => {
    const ws = governingTeamId(r);
    return workspace != null ? ws === workspace : ws == null || ws === activeTeamId;
  };
  const readable = new Set(readableRows.filter(inScope).map((r) => r.id));
  const own = await db
    .select({ id: repositoriesTable.id, url: repositoriesTable.url })
    .from(repositoriesTable)
    .where(eq(repositoriesTable.projectId, projectId));
  const seeds = new Map(own.map((r) => [snapshotKey(r), r]));
  const byItem = new Map<number, Map<number, { entry: LoadedEntry; sharedFiles: Set<string> }>>();
  for (const seed of seeds.values()) {
    const snap = await repositorySnapshot(seed, now);
    for (const e of snap.entries) {
      if (e.projectId !== projectId || e.state == null) continue;
      for (const o of snap.pairs.get(e.runId) ?? []) {
        if (!readable.has(o.entry.projectId)) continue;
        const item = byItem.get(e.workItemId) ?? new Map();
        const prior = item.get(o.entry.runId);
        if (prior) for (const f of o.sharedFiles) prior.sharedFiles.add(f);
        else item.set(o.entry.runId, { entry: o.entry, sharedFiles: new Set(o.sharedFiles) });
        byItem.set(e.workItemId, item);
      }
    }
  }
  // Capped before any name is looked up. Every run counted here already passed
  // the readable filter above, so `more` never counts a run the viewer cannot read.
  const out = new Map<number, BoardItemOverlaps>();
  for (const [itemId, others] of byItem) {
    const ordered = [...others.values()].sort(
      (a, b) => STATE_ORDER[a.entry.state!] - STATE_ORDER[b.entry.state!] || b.entry.runId - a.entry.runId,
    );
    const shown = await Promise.all(
      ordered
        .slice(0, BOARD_OVERLAPS_SHOWN)
        .map((o) => toView({ entry: o.entry, sharedFiles: [...o.sharedFiles].sort() }, viewerId, BOARD_FILES_SHOWN)),
    );
    out.set(itemId, { shown, more: Math.max(0, ordered.length - BOARD_OVERLAPS_SHOWN) });
  }
  return out;
}
