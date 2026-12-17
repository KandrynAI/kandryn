import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { codeIndexBuildsTable, codePackagesTable, codeUnitsTable, db, projectsTable, repositoriesTable } from "@workspace/db";
import { isFeatureOnForProject } from "./edition.js";
import type { OwnedScope } from "./mIndex/finder.js";

/**
 * The VistA packages and routine name prefixes a project's team owns (M-2c).
 * A typed project setting (`projects.vista_owned`), written only by a
 * workspace admin through `PUT /projects/:id/vista-settings`, and read by the
 * routine finder, which then looks in those packages first. It applies only
 * where the project's own workspace has the M language pack
 * (`isFeatureOnForProject`); everywhere else it is not read at all.
 */

export const OWNED_MAX = 50;
const PACKAGE_NAME = /^[^\u0000-\u001f\u007f]{1,120}$/;
/** A routine name prefix: a namespace, 1 to 8 characters, `%` allowed first. */
const PREFIX = /^%?[A-Z][A-Z0-9]{0,7}$/;

export type OwnedPackages = OwnedScope;

/**
 * Validate what a client sent. Package names are trimmed and compared without
 * regard to case; prefixes are upper-cased. Anything malformed refuses the
 * whole value rather than saving part of it.
 */
export function parseOwnedPackages(input: unknown): { ok: true; value: OwnedPackages | null } | { ok: false } {
  if (input === null) return { ok: true, value: null };
  if (typeof input !== "object" || Array.isArray(input)) return { ok: false };
  const o = input as Record<string, unknown>;
  const packages = o.packages ?? [];
  const prefixes = o.prefixes ?? [];
  if (!Array.isArray(packages) || !Array.isArray(prefixes)) return { ok: false };
  if (packages.length > OWNED_MAX || prefixes.length > OWNED_MAX) return { ok: false };
  const outP: string[] = [];
  const seenP = new Set<string>();
  for (const p of packages) {
    if (typeof p !== "string") return { ok: false };
    const t = p.trim().replace(/\s+/g, " ");
    if (!PACKAGE_NAME.test(t)) return { ok: false };
    if (seenP.has(t.toUpperCase())) continue;
    seenP.add(t.toUpperCase());
    outP.push(t);
  }
  const outX: string[] = [];
  for (const x of prefixes) {
    if (typeof x !== "string") return { ok: false };
    const t = x.trim().toUpperCase();
    if (!PREFIX.test(t)) return { ok: false };
    if (!outX.includes(t)) outX.push(t);
  }
  if (outP.length === 0 && outX.length === 0) return { ok: true, value: null };
  return { ok: true, value: { packages: outP, prefixes: outX } };
}

/** A stored value read back; anything unexpected reads as not set. */
export function storedOwnedPackages(raw: unknown): OwnedPackages | null {
  const parsed = parseOwnedPackages(raw ?? null);
  return parsed.ok ? parsed.value : null;
}

/** The owned scope the finder uses for a project, or null (not set, or the M pack is off). */
export async function ownedScopeForProject(projectId: number | null | undefined): Promise<OwnedPackages | null> {
  if (projectId == null) return null;
  if (!(await isFeatureOnForProject(projectId, "m_language_pack"))) return null;
  const [row] = await db.select({ owned: projectsTable.vistaOwned }).from(projectsTable).where(eq(projectsTable.id, projectId));
  return storedOwnedPackages(row?.owned);
}

/**
 * The package names of the project's repositories' latest usable routine
 * indexes, for the settings page to offer. Names only, at most 500.
 */
export async function knownPackagesForProject(projectId: number): Promise<string[]> {
  const repos = await db
    .select({ id: repositoriesTable.id, userId: repositoriesTable.userId })
    .from(repositoriesTable)
    .where(eq(repositoriesTable.projectId, projectId));
  const names = new Set<string>();
  for (const r of repos) {
    const [b] = await db
      .select({ id: codeIndexBuildsTable.id })
      .from(codeIndexBuildsTable)
      .where(
        and(
          eq(codeIndexBuildsTable.repositoryId, r.id),
          eq(codeIndexBuildsTable.userId, r.userId),
          inArray(codeIndexBuildsTable.status, ["built", "partial"]),
        ),
      )
      .orderBy(desc(codeIndexBuildsTable.createdAt), desc(codeIndexBuildsTable.id))
      .limit(1);
    if (!b) continue;
    const listed = await db
      .select({ name: codePackagesTable.name })
      .from(codePackagesTable)
      .where(and(eq(codePackagesTable.buildId, b.id), eq(codePackagesTable.userId, r.userId)));
    for (const p of listed) names.add(p.name);
    if (listed.length === 0) {
      // No package list: the packages the build assigned by folder or prefix.
      const found = await db
        .selectDistinct({ name: codeUnitsTable.package })
        .from(codeUnitsTable)
        .where(and(eq(codeUnitsTable.buildId, b.id), eq(codeUnitsTable.userId, r.userId), sql`${codeUnitsTable.package} IS NOT NULL`));
      for (const p of found) if (p.name) names.add(p.name);
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b)).slice(0, 500);
}
