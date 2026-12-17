import type { PlanCandidateFile } from "../../../../shared/types/changePlan.js";
import { isMProfile } from "../../../../shared/types/stack.js";
import { logger } from "../lib/logger.js";
import { loadFinderIndex } from "./codeIndexService.js";
import { find, type FoundRoutine } from "./mIndex/finder.js";
import { buildRoutineCatalog, catalogPromptBlock, type RoutineCatalog } from "./mIndex/catalog.js";
import { ownedScopeForProject } from "./ownedPackages.js";

/**
 * The routine index in a run (M-2a, M-2c): which routines the planner is
 * offered, the catalog it chooses from, and which files the no-plan context
 * reads, for an M repository only. Every other stack never reaches the
 * finder (`findRoutinesForRun` answers null). The project's owned packages
 * (M-2c) narrow the search where they are set.
 */

/** How many found routines a plan is offered. */
export const CODE_INDEX_CANDIDATES = 20;
/** How many found routines the no-plan context reads. */
export const CODE_INDEX_CONTEXT_FILES = 8;

/** The text the finder reads: the work item's title, description and criteria. */
export function finderQuery(workItem: { title: string; description?: string | null; acceptanceCriteria?: string[] }): string {
  return [workItem.title, workItem.description ?? "", ...(workItem.acceptanceCriteria ?? [])].join("\n");
}

/** Found routines as plan candidates: the path, its entry labels unknown here, the finder's score. */
export function candidatesFromFinder(found: FoundRoutine[]): PlanCandidateFile[] {
  return found.slice(0, CODE_INDEX_CANDIDATES).map((f) => ({
    path: f.path,
    symbols: [],
    source: "code_index" as const,
    score: f.score,
  }));
}

export interface RoutineLookup {
  routines: FoundRoutine[];
  catalog: RoutineCatalog;
}

/** The catalog as the planner receives it: always through the untrusted wrapper. */
export function plannerCatalogBlock(lookup: RoutineLookup | null): string | null {
  if (!lookup || lookup.catalog.entries.length === 0) return null;
  return catalogPromptBlock(lookup.catalog);
}

/**
 * The routines a run's work item is about, and the catalog built from them,
 * from the repository's latest usable index. Null for any repository that is
 * not M, or that has no index yet; a failure reading the index is logged and
 * answered null, so the run takes the path it would have taken without one.
 */
export async function findRoutinesForRun(
  repo: { id: number; userId: string; stackProfile: unknown; projectId?: number | null },
  workItem: { title: string; description?: string | null; acceptanceCriteria?: string[] },
): Promise<RoutineLookup | null> {
  if (!isMProfile(repo.stackProfile)) return null;
  try {
    const index = await loadFinderIndex(repo.id, repo.userId);
    if (!index) return null;
    const owned = await ownedScopeForProject(repo.projectId ?? null);
    const result = find(finderQuery(workItem), index, CODE_INDEX_CANDIDATES, { owned });
    return { routines: result.routines, catalog: buildRoutineCatalog(result, index) };
  } catch (err) {
    logger.warn({ repoId: repo.id, err }, "Routine index could not be read for a run");
    return null;
  }
}
