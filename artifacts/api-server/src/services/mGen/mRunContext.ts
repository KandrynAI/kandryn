/**
 * The database half of M generation in a run (M-3a): what the routine index
 * says about the routines a change touches, read from the repository's latest
 * usable index with the repository owner's user id, as every index read is.
 * Names, paths, line numbers and flags only: the index holds no code.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { codePackagesTable, codeUnitsTable, db, projectsTable } from "@workspace/db";
import { latestUsableBuild } from "../codeIndexService.js";
import { ownedScopeForProject } from "../ownedPackages.js";
import type { ChangePlan } from "../../../../../shared/types/changePlan.js";
import type { StoredCall } from "@workspace/db";
import { storedReleaseSettings, type ReleaseSettings } from "./releaseSettings.js";
import { routineNameFromPath } from "./routineRules.js";
import type { MApplyContext, MRoutineInfo } from "./postProcess.js";
import { MAX_CALLEES, MAX_CALLERS, type MRelated } from "./context.js";
import { mChangeView, type MChangeView } from "./personChecks.js";
import { storedNeeded } from "./needed.js";

/** The project's release settings (M-3a), or null. Read only for an M run. */
export async function releaseSettingsForProject(projectId: number): Promise<ReleaseSettings | null> {
  const [row] = await db.select({ r: projectsTable.vistaRelease }).from(projectsTable).where(eq(projectsTable.id, projectId));
  return storedReleaseSettings(row?.r);
}

/** `m:entry:LABEL^ROUTINE` as label and routine. */
function entryOf(key: string): { label: string; routine: string } | null {
  const m = /^m:entry:([^^]*)\^(.+)$/.exec(key);
  return m ? { label: m[1], routine: m[2] } : null;
}

/**
 * What an M run needs from the index: the lookups `applyMRules` uses, and
 * the called labels and callers of the planned routines for the context.
 * Without a usable index every lookup is empty, which refuses a new routine
 * (its name cannot be checked) and reads a routine's flags from its own text.
 */
export async function mRunIndex(repo: { id: number; userId: string; projectId: number | null }) {
  const build = await latestUsableBuild(repo.id, repo.userId);
  const scope = (extra: ReturnType<typeof eq>) =>
    build ? and(eq(codeUnitsTable.buildId, build.id), eq(codeUnitsTable.userId, repo.userId), extra) : sql`false`;

  const lookup = async (names: string[]): Promise<Map<string, MRoutineInfo>> => {
    const out = new Map<string, MRoutineInfo>();
    if (!build || names.length === 0) return out;
    const rows = await db
      .select({
        name: codeUnitsTable.name,
        path: codeUnitsTable.path,
        package: codeUnitsTable.package,
        compiled: codeUnitsTable.compiled,
        doNotModify: codeUnitsTable.doNotModify,
      })
      .from(codeUnitsTable)
      .where(scope(inArray(codeUnitsTable.name, names) as ReturnType<typeof eq>));
    for (const r of rows) if (!out.has(r.name)) out.set(r.name, r);
    return out;
  };

  const packagePrefixes = async (packages: string[]): Promise<Map<string, string[]>> => {
    const out = new Map<string, string[]>();
    if (!build || packages.length === 0) return out;
    const wanted = new Set(packages.map((p) => p.trim().toUpperCase()));
    const rows = await db
      .select({ name: codePackagesTable.name, prefixes: codePackagesTable.prefixes })
      .from(codePackagesTable)
      .where(and(eq(codePackagesTable.buildId, build.id), eq(codePackagesTable.userId, repo.userId)));
    for (const r of rows) if (wanted.has(r.name.trim().toUpperCase())) out.set(r.name, r.prefixes.filter((p) => /^%?[A-Z][A-Z0-9]*$/.test(p)));
    return out;
  };

  const routineOfPackage = async (packageName: string): Promise<string | null> => {
    if (!build) return null;
    const [row] = await db
      .select({ path: codeUnitsTable.path })
      .from(codeUnitsTable)
      .where(
        scope(
          and(
            sql`upper(${codeUnitsTable.package}) = upper(${packageName})`,
            eq(codeUnitsTable.compiled, false),
            eq(codeUnitsTable.testUnit, false),
          ) as ReturnType<typeof eq>,
        ),
      )
      .orderBy(codeUnitsTable.name)
      .limit(1);
    return row?.path ?? null;
  };

  /** Called labels of the planned routines, and the lines elsewhere that call them. */
  const relatedFor = async (plan: ChangePlan): Promise<MRelated> => {
    const related: MRelated = { callees: [], callers: [] };
    if (!build) return related;
    const names = plan.files.filter((f) => f.op === "edit").map((f) => routineNameFromPath(f.path)).filter((n): n is string => !!n);
    if (names.length === 0) return related;
    const own = await db
      .select({ name: codeUnitsTable.name, calls: codeUnitsTable.calls })
      .from(codeUnitsTable)
      .where(scope(inArray(codeUnitsTable.name, names) as ReturnType<typeof eq>));
    const seen = new Set<string>();
    const wanted: { label: string; routine: string }[] = [];
    for (const r of own) {
      for (const c of r.calls as StoredCall[]) {
        const e = entryOf(c[0]);
        if (!e || e.routine === r.name || names.includes(e.routine)) continue;
        const key = `${e.label}^${e.routine}`;
        if (seen.has(key)) continue;
        seen.add(key);
        wanted.push(e);
      }
    }
    const paths = await lookup([...new Set(wanted.map((w) => w.routine))]);
    for (const w of wanted) {
      const p = paths.get(w.routine);
      if (!p) continue;
      related.callees.push({ label: w.label === w.routine ? null : w.label, routine: w.routine, path: p.path });
      if (related.callees.length >= MAX_CALLEES) break;
    }
    for (const name of names) {
      const rows = await db
        .select({ name: codeUnitsTable.name, path: codeUnitsTable.path, calls: codeUnitsTable.calls })
        .from(codeUnitsTable)
        .where(
          scope(
            and(
              sql`${codeUnitsTable.calleeKeys} @> ARRAY[${`m:routine:${name}`}]::text[]`,
              sql`${codeUnitsTable.name} <> ${name}`,
            ) as ReturnType<typeof eq>,
          ),
        )
        .orderBy(codeUnitsTable.name)
        .limit(MAX_CALLERS);
      for (const r of rows) {
        const call = (r.calls as StoredCall[]).find((c) => entryOf(c[0])?.routine === name);
        if (!call) continue;
        const e = entryOf(call[0])!;
        related.callers.push({ routine: r.name, path: r.path, line: call[3], label: call[1], calls: `${e.label}^${name}` });
      }
    }
    related.callers = related.callers.slice(0, MAX_CALLERS);
    return related;
  };

  return { lookup, packagePrefixes, routineOfPackage, relatedFor };
}

/** The context `applyMRules` runs with, for a run on an M repository. */
export async function mApplyContextFor(
  repo: { id: number; userId: string; projectId: number | null },
  projectId: number,
): Promise<{ apply: MApplyContext; relatedFor: (plan: ChangePlan) => Promise<MRelated>; release: ReleaseSettings | null }> {
  const index = await mRunIndex(repo);
  const release = await releaseSettingsForProject(projectId);
  const owned = await ownedScopeForProject(projectId);
  return {
    apply: {
      release,
      owned,
      lookup: index.lookup,
      packagePrefixes: index.packagePrefixes,
      routineOfPackage: index.routineOfPackage,
      now: () => new Date(),
    },
    relatedFor: index.relatedFor,
    release,
  };
}

/** The person checks, needed list and notes for one stored M suggestion (M-3a). */
export async function mChangeViewFor(
  projectId: number,
  storedMNeeded: unknown,
  files: Parameters<typeof mChangeView>[0]["files"],
): Promise<MChangeView> {
  const release = await releaseSettingsForProject(projectId);
  return mChangeView({ files, needed: storedNeeded(storedMNeeded), release });
}
