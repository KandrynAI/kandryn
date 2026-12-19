/**
 * The database half of "which packages an M run touches" (M-3d). Reads the
 * run's plan, its suggestions' applied files and the repository's latest
 * usable routine index (with the repository owner's user id, as every index
 * read is), then hands them to the pure `summarizePackages`. No model call,
 * nothing written here except the manifest copy for the measurement harness.
 */
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { codePackagesTable, codeUnitsTable, db, runsTable, suggestionsTable, type StoredCall } from "@workspace/db";
import { latestUsableBuild } from "../codeIndexService.js";
import { ownedScopeForProject } from "../ownedPackages.js";
import { getRunRepository } from "../repoResolver.js";
import { loadCurrentPlanRow, loadPlanFiles } from "../planningService.js";
import { loadFilesForSuggestions } from "../suggestionFiles.js";
import { logger } from "../../lib/logger.js";
import type { MPackageList, MRunPackages } from "../../../../../shared/types/mPackages.js";
import { calleeRoutine, summarizePackages, type PackageUnit } from "./packagesCore.js";
import { routineNameFromPath } from "./routineRules.js";

type RunRow = { id: number; projectId: number; repositoryId: number | null; userId: string; status: string };

const isRoutine = (p: string) => routineNameFromPath(p) !== null;

export async function mRunPackages(run: RunRow, opts?: { declined?: boolean; onlySuggestion?: number }): Promise<MRunPackages> {
  const repo = await getRunRepository(run);
  const build = repo ? await latestUsableBuild(repo.id, repo.userId) : null;
  const planRow = await loadCurrentPlanRow(run.id);
  const planPaths = planRow ? (await loadPlanFiles(planRow.id)).map((f) => f.filePath).filter(isRoutine) : [];
  const plannerCandidatePaths = (planRow?.candidateFiles ?? []).map((c) => c.path).filter(isRoutine);

  const suggestions = await db
    .select({ id: suggestionsTable.id })
    .from(suggestionsTable)
    .where(and(eq(suggestionsTable.runId, run.id), eq(suggestionsTable.superseded, false)))
    .orderBy(asc(suggestionsTable.id));
  const files = await loadFilesForSuggestions(suggestions.map((s) => s.id));
  const candidates = suggestions.filter((s) => opts?.onlySuggestion == null || s.id === opts.onlySuggestion).map((s) => ({
    id: s.id,
    paths: (files[s.id] ?? []).filter((f) => f.applyStatus === "applied" && isRoutine(f.filePath)).map((f) => f.filePath),
  }));
  // The same reading as the page's "No code change proposed".
  const declined =
    opts?.declined ??
    (run.status === "succeeded" &&
    suggestions.some((s) => (files[s.id] ?? []).length === 0) &&
    !suggestions.some((s) => (files[s.id] ?? []).some((f) => f.applyStatus === "applied")));

  if (!repo || !build) {
    return summarizePackages({
      indexAvailable: false,
      units: [],
      packageList: [],
      owned: null,
      planPaths,
      plannerCandidatePaths,
      candidates,
      declined,
    });
  }

  const scope = and(eq(codeUnitsTable.buildId, build.id), eq(codeUnitsTable.userId, repo.userId));
  const paths = [...new Set([...planPaths, ...plannerCandidatePaths, ...candidates.flatMap((c) => c.paths)])];
  const names = [...new Set(paths.map((p) => routineNameFromPath(p)!))];
  const select = {
    name: codeUnitsTable.name,
    path: codeUnitsTable.path,
    package: codeUnitsTable.package,
    packageSource: codeUnitsTable.packageSource,
    calls: codeUnitsTable.calls,
  };
  const toUnit = (r: { name: string; path: string; package: string | null; packageSource: PackageUnit["packageSource"]; calls: unknown }): PackageUnit => ({
    name: r.name,
    path: r.path,
    package: r.package,
    packageSource: r.packageSource,
    callees: [...new Set((r.calls as StoredCall[]).map((c) => calleeRoutine(c[0])).filter((n): n is string => !!n && n !== r.name))],
  });
  const own =
    paths.length === 0
      ? []
      : (await db.select(select).from(codeUnitsTable).where(and(scope, or(inArray(codeUnitsTable.path, paths), inArray(codeUnitsTable.name, names))))).map(toUnit);
  const known = new Set(own.map((u) => u.name));
  const calleeNames = [...new Set(own.flatMap((u) => u.callees))].filter((n) => !known.has(n)).slice(0, 500);
  const callees =
    calleeNames.length === 0
      ? []
      : (await db.select(select).from(codeUnitsTable).where(and(scope, inArray(codeUnitsTable.name, calleeNames)))).map(toUnit);
  const packageList = (
    await db
      .select({
        name: codePackagesTable.name,
        folder: codePackagesTable.folder,
        prefixes: codePackagesTable.prefixes,
        excludedPrefixes: codePackagesTable.excludedPrefixes,
        fileNumbers: codePackagesTable.fileNumbers,
      })
      .from(codePackagesTable)
      .where(and(eq(codePackagesTable.buildId, build.id), eq(codePackagesTable.userId, repo.userId)))
  );

  return summarizePackages({
    indexAvailable: true,
    units: [...own, ...callees],
    packageList,
    owned: await ownedScopeForProject(run.projectId),
    planPaths,
    plannerCandidatePaths,
    candidates,
    declined,
  });
}

/** The manifest form: the full lists' shown items, names and ownership only. */
function manifestList(l: MPackageList | null) {
  return l ? { items: l.items.map((i) => ({ name: i.name, folder: i.folder, owned: i.owned })), more: l.more } : null;
}

/**
 * Copy the run's packages onto `context_manifest.mPackages` for the
 * measurement harness (M-3d). Best effort: a failure never touches the run.
 */
export async function loadRunForPackages(runId: number): Promise<RunRow | null> {
  const [run] = await db
    .select({ id: runsTable.id, projectId: runsTable.projectId, repositoryId: runsTable.repositoryId, userId: runsTable.userId, status: runsTable.status })
    .from(runsTable)
    .where(eq(runsTable.id, runId));
  return run ?? null;
}

export async function recordMPackages(runId: number, computed?: MRunPackages): Promise<void> {
  try {
    let p = computed;
    if (!p) {
      const run = await loadRunForPackages(runId);
      if (!run) return;
      p = await mRunPackages(run);
    }
    const value = {
      status: p.status,
      touched: manifestList(p.touched),
      callsInto: manifestList(p.callsInto),
      considered: manifestList(p.considered),
      strayCandidates: Object.keys(p.strays).length,
    };
    await db.execute(sql`
      UPDATE runs
         SET context_manifest = jsonb_set(
               (CASE WHEN jsonb_typeof(context_manifest) = 'object' THEN context_manifest ELSE jsonb_build_object(
                 'version', 2, 'compiledAt', ${new Date().toISOString()}::text, 'budgetTokens', 0,
                 'usedTokens', 0, 'truncated', false, 'sections', '[]'::jsonb) END),
               '{mPackages}', ${JSON.stringify(value)}::jsonb)
       WHERE id = ${runId}`);
  } catch (err) {
    logger.warn({ runId, err }, "Recording the M packages failed");
  }
}
