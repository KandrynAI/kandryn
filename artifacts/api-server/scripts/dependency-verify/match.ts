/**
 * Dependency matching (0069, SD-1c): data-layer checks.
 *
 * The unit tests beside the source (dependencies/match.test.ts) cover each
 * ecosystem's version rule and every match state without a database. These
 * cover what only Postgres can say: names found through each ecosystem's
 * own index, withdrawn advisories ignored, the exploited list and exploit
 * scores joined through an advisory's CVE aliases, the list's order, end of
 * life from the lifecycle table, an incremental match after a refresh
 * touching only the packages the changed advisories name, the per-repository
 * claim under a real race (with the regression planted), never matching a
 * project being deleted, the stale-data line, the routes' access rules, and
 * the time to match a 1,500-package repository against an npm table the
 * size of the real one.
 *
 * Nothing leaves the machine: matching is SQL and code. Needs DATABASE_URL.
 * Truncates the dependency, repository, project, team and security tables.
 */

import express from "express";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { db, pool, projectsTable, repositoriesTable, teamMembersTable, teamsTable } from "@workspace/db";
import {
  claimMatch,
  dependencyFindings,
  dispatchDependencyMatches,
  dueMatchRepositories,
  matchClaimedRepository,
} from "../../src/services/dependencyMatchService.js";
import dependenciesRouter from "../../src/routes/dependencies.js";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const OWNER = "user_match_owner";
const PROFILE = { frontend: "react", backend: "nodejs", database: "unknown", language: "typescript", testFramework: "jest", packageManager: "npm" };

type Range = { type: string; events: Array<Record<string, string>> };
interface AdvPkg {
  ecosystem: string;
  name: string;
  ranges?: Range[];
  versions?: string[];
}

async function addAdvisory(
  advisoryId: string,
  pkgs: AdvPkg[],
  opts: { severity?: string | null; malicious?: boolean; aliases?: string[]; withdrawn?: boolean; summary?: string } = {},
): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO security_advisories (advisory_id, source, is_malicious, aliases, summary, severity, modified_at, withdrawn_at)
    VALUES (${advisoryId}, 'osv', ${opts.malicious ?? false}, ${`{${(opts.aliases ?? []).join(",")}}`}::text[],
            ${opts.summary ?? null}, ${opts.severity === undefined ? "HIGH" : opts.severity}, now(),
            ${opts.withdrawn ? sql`now()` : sql`NULL`})
    RETURNING id`);
  const id = r.rows[0].id;
  let seq = 0;
  for (const p of pkgs) {
    await db.execute(sql`
      INSERT INTO security_advisory_packages (advisory_id, ecosystem, name, ranges, versions, seq)
      VALUES (${id}, ${p.ecosystem}, ${p.name}, ${JSON.stringify(p.ranges ?? [])}::jsonb, ${`{${(p.versions ?? []).join(",")}}`}::text[], ${seq++})`);
  }
  return id;
}

interface Dep {
  ecosystem: string;
  name: string;
  version: string;
  exact?: boolean;
  direct?: boolean | null;
  file?: string;
}

async function repoWithSnapshot(userId: string, deps: Dep[], opts: { projectId?: number | null; versions?: object; status?: string } = {}) {
  const [repo] = await db
    .insert(repositoriesTable)
    .values({
      userId,
      name: `repo-${Math.random().toString(36).slice(2, 8)}`,
      provider: "github",
      url: "https://github.com/example/r",
      defaultBranch: "main",
      projectId: opts.projectId ?? null,
      stackProfile: opts.versions ? { ...PROFILE, versions: opts.versions } : PROFILE,
    })
    .returning();
  const s = await db.execute<{ id: number }>(sql`
    INSERT INTO dependency_snapshots (user_id, repository_id, status, source_ref, manifests)
    VALUES (${userId}, ${repo.id}, ${opts.status ?? "ready"}, 'abc123', '[]'::jsonb) RETURNING id`);
  const snapshotId = s.rows[0].id;
  for (let i = 0; i < deps.length; i += 1000) {
    const chunk = deps.slice(i, i + 1000);
    await db.execute(sql`
      INSERT INTO repository_dependencies (snapshot_id, user_id, repository_id, ecosystem, name, version, version_exact, manifest_path, direct)
      SELECT ${snapshotId}, ${userId}, ${repo.id}, x->>'ecosystem', x->>'name', x->>'version', (x->>'exact')::boolean, x->>'file', (x->>'direct')::boolean
        FROM jsonb_array_elements(${JSON.stringify(
          chunk.map((d) => ({ ecosystem: d.ecosystem, name: d.name, version: d.version, exact: d.exact ?? true, file: d.file ?? "package-lock.json", direct: d.direct ?? null })),
        )}::jsonb) x`);
  }
  return { repoId: repo.id, snapshotId };
}

async function matchNow(repoId: number) {
  const claim = await claimMatch(repoId);
  if (!claim) throw new Error(`could not claim ${repoId}`);
  try {
    return await matchClaimedRepository(claim);
  } finally {
    await db.execute(sql`UPDATE repositories SET dependencies_match_claimed_at = NULL WHERE id = ${repoId}`);
  }
}

const checked = (repoId: number, userId = OWNER) => ({ id: repoId, userId, url: "https://github.com/example/r" });

const semver = (fixed: string, introduced = "0"): Range[] => [{ type: "SEMVER", events: [{ introduced }, { fixed }] }];
const eco = (fixed: string, introduced = "0"): Range[] => [{ type: "ECOSYSTEM", events: [{ introduced }, { fixed }] }];

async function reset() {
  await db.execute(sql`TRUNCATE dependency_findings, dependency_alerts, repository_dependencies, dependency_snapshots, repositories, projects,
    team_members, teams, security_advisory_packages, security_advisories, security_kev, security_epss, security_lifecycle,
    security_data_state, security_data_change_log RESTART IDENTITY CASCADE`);
  // Every source fresh unless a check says otherwise.
  for (const s of ["osv:npm", "osv:NuGet", "osv:Maven", "osv:PyPI", "osv:Go", "kev", "epss", "eol"]) {
    await db.execute(sql`INSERT INTO security_data_state (source, last_success_at) VALUES (${s}, now() - interval '2 hours')`);
  }
}

async function main() {
  console.log("Five ecosystems, each through its own name rule");
  await reset();
  {
    await addAdvisory("GHSA-npm1-0000-0001", [{ ecosystem: "npm", name: "lodash", ranges: semver("4.17.21") }]);
    await addAdvisory("GHSA-npmw-0000-0001", [{ ecosystem: "npm", name: "lodash", ranges: semver("9.0.0") }], { withdrawn: true });
    await addAdvisory("GHSA-nug1-0000-0001", [{ ecosystem: "NuGet", name: "Newtonsoft.Json", ranges: eco("13.0.1") }]);
    await addAdvisory("GHSA-nugw-0000-0001", [{ ecosystem: "NuGet", name: "Newtonsoft.Json", ranges: eco("99.0") }], { withdrawn: true });
    await addAdvisory("GHSA-mvn1-0000-0001", [{ ecosystem: "Maven", name: "org.apache.logging.log4j:log4j-core", ranges: eco("2.15.0", "2.0-beta9") }], { severity: "CRITICAL" });
    await addAdvisory("GHSA-mvnw-0000-0001", [{ ecosystem: "Maven", name: "org.apache.logging.log4j:log4j-core", ranges: eco("9.0") }], { withdrawn: true });
    await addAdvisory("PYSEC-2024-0001", [{ ecosystem: "PyPI", name: "Zope.Interface", ranges: eco("5.0.0"), versions: ["4.9.0"] }], { severity: null });
    await addAdvisory("PYSEC-2024-0009", [{ ecosystem: "PyPI", name: "zope.interface", ranges: eco("99.0") }], { withdrawn: true });
    await addAdvisory("GO-2024-0001", [{ ecosystem: "Go", name: "golang.org/x/net", ranges: semver("0.17.0") }], { severity: "MODERATE" });
    await addAdvisory("GO-2024-0009", [{ ecosystem: "Go", name: "golang.org/x/net", ranges: semver("9.0.0") }], { withdrawn: true });
    const deps: Dep[] = [
      { ecosystem: "npm", name: "lodash", version: "4.17.20", direct: true },
      { ecosystem: "npm", name: "lodash", version: "4.17.21", direct: false, file: "a/package-lock.json" },
      { ecosystem: "npm", name: "lodash", version: "^4.17.0", exact: false, file: "b/package.json" },
      { ecosystem: "npm", name: "lodash", version: "not.a.version", file: "c/package-lock.json" },
      { ecosystem: "NuGet", name: "newtonsoft.json", version: "12.0.3", file: "App.csproj" },
      { ecosystem: "NuGet", name: "newtonsoft.json", version: "13.0.1", file: "B.csproj" },
      { ecosystem: "NuGet", name: "newtonsoft.json", version: "[12.0,13.0.2)", exact: false, file: "C.csproj" },
      { ecosystem: "NuGet", name: "newtonsoft.json", version: "1.2.3.4.5", file: "D.csproj" },
      { ecosystem: "Maven", name: "org.apache.logging.log4j:log4j-core", version: "2.14.1", file: "pom.xml" },
      { ecosystem: "Maven", name: "org.apache.logging.log4j:log4j-core", version: "2.15.0", file: "a/pom.xml" },
      { ecosystem: "Maven", name: "org.apache.logging.log4j:log4j-core", version: "[2.10,2.16)", exact: false, file: "b/pom.xml" },
      { ecosystem: "Maven", name: "org.apache.logging.log4j:log4j-core", version: "${log4j.version}", file: "c/pom.xml" },
      { ecosystem: "PyPI", name: "zope-interface", version: "4.9.0", file: "requirements.txt" },
      { ecosystem: "PyPI", name: "zope-interface", version: "5.0.0", file: "a/requirements.txt" },
      { ecosystem: "PyPI", name: "zope-interface", version: ">=4.0,<6", exact: false, file: "b/requirements.txt" },
      { ecosystem: "PyPI", name: "zope-interface", version: "4.x.y", file: "c/requirements.txt" },
      { ecosystem: "Go", name: "golang.org/x/net", version: "v0.16.0", file: "go.mod", direct: true },
      { ecosystem: "Go", name: "golang.org/x/net", version: "v0.17.0", file: "a/go.mod" },
      { ecosystem: "Go", name: "golang.org/x/net", version: "latest", file: "c/go.mod" },
    ];
    const { repoId } = await repoWithSnapshot(OWNER, deps);
    const out = await matchNow(repoId);
    check("a first match is full", out?.mode === "full", JSON.stringify(out));
    const res = (await dependencyFindings(checked(repoId)))!;
    const at = (eco: string, file: string) => res.findings.filter((f) => f.ecosystem === eco && f.file === file);
    const spots: Array<[string, string, string]> = [
      ["npm", "package-lock.json", "GHSA-npm1-0000-0001"],
      ["NuGet", "App.csproj", "GHSA-nug1-0000-0001"],
      ["Maven", "pom.xml", "GHSA-mvn1-0000-0001"],
      ["PyPI", "requirements.txt", "PYSEC-2024-0001"],
      ["Go", "go.mod", "GO-2024-0001"],
    ];
    const outside = ["a/package-lock.json", "B.csproj", "a/pom.xml", "a/requirements.txt", "a/go.mod"];
    const ranged = ["b/package.json", "C.csproj", "b/pom.xml", "b/requirements.txt"];
    const unparseable = ["c/package-lock.json", "D.csproj", "c/pom.xml", "c/requirements.txt", "c/go.mod"];
    const fixed: Record<string, string> = { npm: "4.17.21", NuGet: "13.0.1", Maven: "2.15.0", PyPI: "5.0.0", Go: "0.17.0" };
    for (const [e, file, id] of spots) {
      const f = at(e, file);
      check(`${e}: the exact version in range is affected, by its own advisory`, f.length === 1 && f[0].state === "affected" && f[0].advisoryId === id, JSON.stringify(f));
      check(`${e}: the fixed version is shown`, f[0]?.fixedVersion === fixed[e], String(f[0]?.fixedVersion));
    }
    for (const file of outside) check(`just outside the range: nothing (${file})`, res.findings.every((f) => f.file !== file));
    for (const file of ranged) {
      const f = res.findings.filter((x) => x.file === file);
      check(`a declared range overlapping the affected versions is possibly affected (${file})`, f.length === 1 && f[0].state === "possibly_affected", JSON.stringify(f));
    }
    for (const file of unparseable) {
      const f = res.findings.filter((x) => x.file === file);
      check(`an unparseable version is "could not compare", never safe, never affected (${file})`, f.length === 1 && f[0].state === "not_comparable", JSON.stringify(f));
    }
    check("withdrawn advisories are ignored in every ecosystem", !res.findings.some((f) => /w-0000|0009$/.test(f.advisoryId)), JSON.stringify(res.findings.map((f) => f.advisoryId)));
    check("NuGet names ignore case, PyPI names follow PEP 503", at("NuGet", "App.csproj").length === 1 && at("PyPI", "requirements.txt").length === 1);
    check("severity as the data gives it, or none", at("Maven", "pom.xml")[0]?.severity === "CRITICAL" && at("PyPI", "requirements.txt")[0]?.severity === null);
    check("direct or indirect from the lock file, and the file", at("npm", "package-lock.json")[0]?.direct === true && at("Go", "go.mod")[0]?.file === "go.mod");
    check("totals count packages, not rows", res.totals.affected === 5 && res.totals.possiblyAffected === 4 && res.totals.notComparable === 5, JSON.stringify(res.totals));
    check("links are built from the id on a fixed host", res.findings.every((f) => f.link == null || /^https:\/\/(github\.com|osv\.dev)\//.test(f.link)));
  }

  console.log("Order: malicious, known exploited, severity, likelihood");
  await reset();
  {
    await addAdvisory("GHSA-low0-0000-0001", [{ ecosystem: "npm", name: "a-low", ranges: semver("2.0.0") }], { severity: "LOW", aliases: ["CVE-2024-0003"] });
    await addAdvisory("GHSA-crit-0000-0001", [{ ecosystem: "npm", name: "b-crit", ranges: semver("2.0.0") }], { severity: "CRITICAL", aliases: ["CVE-2024-0004"] });
    await addAdvisory("GHSA-kev0-0000-0001", [{ ecosystem: "npm", name: "c-kev", ranges: semver("2.0.0") }], { severity: "LOW", aliases: ["CVE-2024-0001"] });
    await addAdvisory("MAL-2025-0001", [{ ecosystem: "npm", name: "d-mal", ranges: semver("9.0.0") }], { severity: null, malicious: true });
    await addAdvisory("GHSA-hig1-0000-0001", [{ ecosystem: "npm", name: "e-high-likely", ranges: semver("2.0.0") }], { severity: "HIGH", aliases: ["CVE-2024-0005"] });
    await addAdvisory("GHSA-hig2-0000-0001", [{ ecosystem: "npm", name: "f-high", ranges: semver("2.0.0") }], { severity: "HIGH", aliases: ["CVE-2024-0006"] });
    await db.execute(sql`INSERT INTO security_kev (cve_id, date_added, catalog_version) VALUES ('CVE-2024-0001', '2024-01-01', '2024.01.01')`);
    await db.execute(sql`INSERT INTO security_epss (cve_id, score, percentile, as_of) VALUES
      ('CVE-2024-0005', 0.9, 0.99, '2026-12-15'), ('CVE-2024-0006', 0.1, 0.5, '2026-12-15'), ('CVE-2024-0003', 0.95, 0.99, '2026-12-15')`);
    const names = ["a-low", "b-crit", "c-kev", "d-mal", "e-high-likely", "f-high"];
    const { repoId } = await repoWithSnapshot(OWNER, names.map((name) => ({ ecosystem: "npm", name, version: "1.0.0" })));
    await matchNow(repoId);
    const res = (await dependencyFindings(checked(repoId)))!;
    const order = res.findings.map((f) => f.package);
    check("malicious first, then known exploited, then severity, then likelihood", JSON.stringify(order) === JSON.stringify(["d-mal", "c-kev", "b-crit", "e-high-likely", "f-high", "a-low"]), JSON.stringify(order));
    check("the exploited flag comes through the CVE alias", res.findings.find((f) => f.package === "c-kev")?.exploited === true);
    check("the likelihood score comes through the CVE alias", res.findings.find((f) => f.package === "e-high-likely")?.epss === 0.9);
    check("counts of exploited and malicious", res.totals.exploited === 1 && res.totals.malicious === 1, JSON.stringify(res.totals));
  }

  console.log("End of life");
  await reset();
  {
    const soon = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
    await db.execute(sql`INSERT INTO security_lifecycle (product, cycle, eol_date, eol_flag) VALUES
      ('nodejs', '18', '2025-04-30', true), ('nodejs', '22', ${soon}, false), ('python', '3.13', '2029-10-31', false)`);
    const { repoId } = await repoWithSnapshot(OWNER, [], {
      versions: {
        runtimes: [
          { name: "node", version: "18.19.0", exact: true, source: ".nvmrc" },
          { name: "node", version: "22.4.1", exact: true, source: "web/.nvmrc" },
          { name: "python", version: "3.13.1", exact: true, source: ".python-version" },
        ],
        frameworks: [],
        snapshotId: 0,
        readAt: new Date().toISOString(),
      },
    });
    await matchNow(repoId);
    const res = (await dependencyFindings(checked(repoId)))!;
    check("a runtime past end of life", res.lifecycle.find((l) => l.version === "18.19.0")?.state === "past");
    check("a runtime ending within 6 months", res.lifecycle.find((l) => l.version === "22.4.1")?.state === "soon");
    check("a supported runtime", res.lifecycle.find((l) => l.version === "3.13.1")?.state === "supported");
    check("totals count them", res.totals.pastEndOfLife === 1 && res.totals.endingSoon === 1, JSON.stringify(res.totals));
    check("an empty repository says nothing found, with zero packages", res.totals.packages === 0 && res.findings.length === 0);
  }

  console.log("After a refresh, only packages named by changed advisories are matched again");
  await reset();
  {
    const keep = await addAdvisory("GHSA-keep-0000-0001", [{ ecosystem: "npm", name: "keep", ranges: semver("2.0.0") }]);
    const change = await addAdvisory("GHSA-chng-0000-0001", [{ ecosystem: "npm", name: "change", ranges: semver("2.0.0") }]);
    await addAdvisory("GHSA-wdrw-0000-0001", [{ ecosystem: "npm", name: "withdraw", ranges: semver("2.0.0") }]);
    const deps: Dep[] = ["keep", "change", "withdraw", "fresh", ...Array.from({ length: 40 }, (_, i) => `other-${i}`)].map((name) => ({ ecosystem: "npm", name, version: "1.0.0" }));
    const { repoId, snapshotId } = await repoWithSnapshot(OWNER, deps);
    await matchNow(repoId);
    const before = await db.execute<{ id: number; advisory_id: number; matched_at: Date }>(sql`SELECT id, advisory_id, matched_at FROM dependency_findings WHERE snapshot_id = ${snapshotId} ORDER BY id`);
    check("three findings after the full match", before.rows.length === 3, String(before.rows.length));
    check("not due again until the data changes", !(await dueMatchRepositories(10)).includes(repoId));

    // The refresh: one advisory narrows its range, one is withdrawn, one is new.
    await db.execute(sql`UPDATE security_advisory_packages SET ranges = ${JSON.stringify(semver("0.5.0"))}::jsonb WHERE advisory_id = ${change}`);
    await db.execute(sql`UPDATE security_advisories SET withdrawn_at = now() WHERE advisory_id = 'GHSA-wdrw-0000-0001'`);
    await addAdvisory("GHSA-new0-0000-0001", [{ ecosystem: "npm", name: "fresh", ranges: semver("2.0.0") }]);
    await db.execute(sql`INSERT INTO security_data_change_log (source, change, record_id) VALUES
      ('osv:npm', 'modified', 'GHSA-chng-0000-0001'), ('osv:npm', 'withdrawn', 'GHSA-wdrw-0000-0001'), ('osv:npm', 'added', 'GHSA-new0-0000-0001')`);
    check("due once the change log moves past its cursor", (await dueMatchRepositories(10)).includes(repoId));
    const out = await matchNow(repoId);
    check("the second match is incremental", out?.mode === "incremental" && out.advisoriesChanged === 3, JSON.stringify(out));
    check("only the packages the changed advisories name were matched again", out?.packagesMatched === 2, JSON.stringify(out));
    const after = await db.execute<{ id: number; advisory_id: number; matched_at: Date }>(sql`SELECT id, advisory_id, matched_at FROM dependency_findings WHERE snapshot_id = ${snapshotId} ORDER BY id`);
    const kept = after.rows.find((r) => r.advisory_id === keep);
    const keptBefore = before.rows.find((r) => r.advisory_id === keep);
    check("the unchanged advisory's finding is the same row, untouched", kept != null && kept.id === keptBefore?.id && String(kept.matched_at) === String(keptBefore.matched_at));
    check("the narrowed advisory no longer matches", !after.rows.some((r) => r.advisory_id === change));
    check("the withdrawn advisory's finding is gone", after.rows.length === 2, String(after.rows.length));
    const res = (await dependencyFindings(checked(repoId)))!;
    check("the new advisory is found", res.findings.some((f) => f.package === "fresh" && f.advisoryId === "GHSA-new0-0000-0001"));
    check("a new read of the repository is matched in full", (await (async () => {
      await db.execute(sql`INSERT INTO dependency_snapshots (user_id, repository_id, status, source_ref) VALUES (${OWNER}, ${repoId}, 'ready', 'def456')`);
      return (await matchNow(repoId))?.mode === "full";
    })()));
  }

  console.log("The claim");
  await reset();
  {
    await addAdvisory("GHSA-race-0000-0001", [{ ecosystem: "npm", name: "race", ranges: semver("2.0.0") }]);
    const { repoId } = await repoWithSnapshot(OWNER, [{ ecosystem: "npm", name: "race", version: "1.0.0" }]);
    const results = await Promise.all(Array.from({ length: 5 }, () => claimMatch(repoId)));
    check("five racing claims, one winner", results.filter(Boolean).length === 1, JSON.stringify(results.map(Boolean)));
    await db.execute(sql`UPDATE repositories SET dependencies_match_claimed_at = NULL WHERE id = ${repoId}`);
    // Planted regression: the same UPDATE without the claim condition lets several win.
    const planted = await Promise.all(
      Array.from({ length: 5 }, () => db.execute(sql`UPDATE repositories SET dependencies_match_claimed_at = now() WHERE id = ${repoId} RETURNING id`)),
    );
    check("planted regression: with the condition removed, several win", planted.filter((r) => r.rows.length > 0).length > 1);
    await db.execute(sql`UPDATE repositories SET dependencies_match_claimed_at = NULL WHERE id = ${repoId}`);

    const others = [];
    for (let i = 0; i < 4; i++) others.push((await repoWithSnapshot(OWNER, [{ ecosystem: "npm", name: "race", version: "1.0.0" }])).repoId);
    const [t1, t2] = await Promise.all([dispatchDependencyMatches(Date.now() + 60_000), dispatchDependencyMatches(Date.now() + 60_000)]);
    const all = [...t1, ...t2].map((o) => o.repoId);
    check("two concurrent ticks never match the same repository twice", new Set(all).size === all.length && all.length === 5, JSON.stringify(all));
    check("nothing is started after the deadline", (await dispatchDependencyMatches(Date.now() - 1)).length === 0);

    // A project being deleted is never matched.
    const [project] = await db.insert(projectsTable).values({ userId: OWNER, name: "Being deleted", plmProvider: "jira", plmProjectKey: "DEL" }).returning();
    const { repoId: doomed } = await repoWithSnapshot(OWNER, [{ ecosystem: "npm", name: "race", version: "1.0.0" }], { projectId: project.id });
    await db.execute(sql`UPDATE projects SET deleting_at = now() WHERE id = ${project.id}`);
    check("a repository whose project is being deleted is not due", !(await dueMatchRepositories(50)).includes(doomed));
    check("...and cannot be claimed", (await claimMatch(doomed)) === null);
    await db.execute(sql`UPDATE projects SET deleting_at = now() - interval '1 hour' WHERE id = ${project.id}`);
    check("a stale delete mark does not hold it back", (await dueMatchRepositories(50)).includes(doomed));
  }

  console.log("Stale data");
  await reset();
  {
    await addAdvisory("GHSA-stal-0000-0001", [{ ecosystem: "npm", name: "stale", ranges: semver("2.0.0") }]);
    const { repoId } = await repoWithSnapshot(OWNER, [{ ecosystem: "npm", name: "stale", version: "1.0.0" }]);
    await matchNow(repoId);
    check("fresh data: no stale line", (await dependencyFindings(checked(repoId)))!.data.stale.length === 0);
    await db.execute(sql`UPDATE security_data_state SET last_success_at = now() - interval '5 days' WHERE source = 'osv:npm'`);
    const res = (await dependencyFindings(checked(repoId)))!;
    check("advisories older than 3 days are named, with their age", res.data.stale.length === 1 && res.data.stale[0].source === "osv:npm" && res.data.stale[0].ageDays === 5, JSON.stringify(res.data.stale));
    check("'last refreshed' is the oldest source used", res.data.refreshedAt != null && Date.now() - Date.parse(res.data.refreshedAt) > 4 * 86_400_000);
    await db.execute(sql`UPDATE security_data_state SET last_success_at = now() - interval '5 days' WHERE source = 'osv:Maven'`);
    check("a source this repository does not use is not named", (await dependencyFindings(checked(repoId)))!.data.stale.every((s) => s.source !== "osv:Maven"));
  }

  console.log("Routes and access");
  await reset();
  {
    const T = { member: "user_m_member", admin: "user_m_admin", outsider: "user_m_outsider" };
    const [teamA] = await db.insert(teamsTable).values({ name: "MATCH workspace A", ownerUserId: T.admin }).returning();
    const [teamB] = await db.insert(teamsTable).values({ name: "MATCH workspace B", ownerUserId: T.outsider }).returning();
    await db.insert(teamMembersTable).values([
      { teamId: teamA.id, userId: T.admin, role: "admin" },
      { teamId: teamA.id, userId: T.member, role: "member" },
      { teamId: teamB.id, userId: T.outsider, role: "admin" },
    ]);
    const [project] = await db
      .insert(projectsTable)
      .values({ userId: T.member, name: "MATCH shared", plmProvider: "jira", plmProjectKey: "MTCH", teamId: teamA.id, visibility: "team" })
      .returning();
    await addAdvisory("GHSA-rout-0000-0001", [{ ecosystem: "npm", name: "routed", ranges: semver("2.0.0") }], { summary: "<script>alert(1)</script> in a summary" });
    const { repoId } = await repoWithSnapshot(T.member, [{ ecosystem: "npm", name: "routed", version: "1.0.0" }], { projectId: project.id });
    await matchNow(repoId);

    const app = express();
    app.use((req, _res, next) => {
      (req as unknown as { userId: string }).userId = String(req.headers["x-user"]);
      (req as unknown as { log: { info: () => void } }).log = { info: () => undefined };
      next();
    });
    app.use("/api", dependenciesRouter);
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const bodies: string[] = [];
    const call = async (method: string, path: string, user: string) => {
      const r = await fetch(`${base}${path}`, { method, headers: { "x-user": user } });
      const text = await r.text();
      bodies.push(text);
      return { status: r.status, body: text ? JSON.parse(text) : null, text };
    };
    try {
      const member = await call("GET", `/repositories/${repoId}/dependencies/findings`, T.member);
      check("a member reads the list", member.status === 200 && member.body.findings.length === 1, member.text.slice(0, 200));
      check("...and is not offered Read again", member.body.canReadAgain === false);
      const memberPost = await call("POST", `/repositories/${repoId}/dependencies/read`, T.member);
      check("...and the server refuses it: 403 admin_only", memberPost.status === 403 && memberPost.body.failure?.code === "admin_only");
      const admin = await call("GET", `/repositories/${repoId}/dependencies/findings`, T.admin);
      check("an admin reads the list and is offered Read again", admin.status === 200 && admin.body.canReadAgain === true);
      const summary = await call("GET", `/repositories/${repoId}/dependencies`, T.member);
      check("the summary carries the chip counts", summary.status === 200 && summary.body.matches?.affected === 1, JSON.stringify(summary.body.matches));
      for (const [m, p] of [
        ["GET", `/repositories/${repoId}/dependencies/findings`],
        ["GET", `/repositories/${repoId}/dependencies`],
        ["POST", `/repositories/${repoId}/dependencies/read`],
      ] as const) {
        const r = await call(m, p, T.outsider);
        check(`an outsider gets "not found": ${m} ${p.replace(String(repoId), ":repoId")}`, r.status === 404 && !r.text.includes("MATCH") && !r.text.includes("routed"));
      }
      check("advisory text is passed as data, never turned into markup by the server", member.body.findings[0].summary === "<script>alert(1)</script> in a summary");
      const joined = bodies.join("\n");
      check("no response carries a user id", !Object.values(T).some((id) => joined.includes(id)) && !joined.includes(OWNER));
    } finally {
      server.close();
    }
  }

  console.log("Speed: 1,500 packages against an npm table the size of the real one");
  await reset();
  {
    // 234,000 npm advisories, one package each, over 234,000 names; the
    // repository's 1,500 packages hit 300 of them.
    await db.execute(sql`
      INSERT INTO security_advisories (advisory_id, source, severity, modified_at)
      SELECT 'GHSA-perf-' || g, 'osv', 'HIGH', now() FROM generate_series(1, 234000) g`);
    await db.execute(sql`
      INSERT INTO security_advisory_packages (advisory_id, ecosystem, name, ranges, versions, seq)
      SELECT a.id, 'npm', 'pkg-' || substr(a.advisory_id, 11), ${JSON.stringify(semver("2.0.0"))}::jsonb, '{}', 0
        FROM security_advisories a`);
    await db.execute(sql`ANALYZE security_advisories`);
    await db.execute(sql`ANALYZE security_advisory_packages`);
    const deps: Dep[] = Array.from({ length: 1500 }, (_, i) => ({
      ecosystem: "npm",
      name: i < 300 ? `pkg-${i * 700 + 1}` : `unlisted-${i}`,
      version: "1.0.0",
    }));
    const { repoId } = await repoWithSnapshot(OWNER, deps);
    const plan = await db.execute<{ "QUERY PLAN": string }>(sql`
      EXPLAIN SELECT ap.advisory_id FROM security_advisory_packages ap
        JOIN security_advisories a ON a.id = ap.advisory_id AND a.withdrawn_at IS NULL
       WHERE ap.ecosystem = 'npm' AND ap.name IN (SELECT jsonb_array_elements_text('["pkg-1","pkg-701"]'::jsonb))`);
    const planText = plan.rows.map((r) => r["QUERY PLAN"]).join("\n");
    check("the name lookup uses the (ecosystem, name) index", /security_advisory_packages_lookup/.test(planText), planText);
    const started = Date.now();
    const out = await matchNow(repoId);
    const ms = Date.now() - started;
    check("all 300 listed packages are found", out?.findings === 300, JSON.stringify(out));
    console.log(`  time  full match of 1,500 packages against 234,000 npm advisories: ${ms} ms`);
    const read = Date.now();
    await dependencyFindings(checked(repoId));
    console.log(`  time  reading the result for the screen: ${Date.now() - read} ms`);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  await pool.end();
  process.exit(fail > 0 ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await pool.end();
  process.exit(1);
});
