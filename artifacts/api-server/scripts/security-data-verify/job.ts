/**
 * Security data (0059, SD-1a): data-layer checks.
 *
 * The unit tests beside the source cover the parsers, the cursor, the
 * freshness rule and the alert rule without a database. These cover what only
 * Postgres can say: the claim under a real race (with the regression planted),
 * a stale claim retaken, npm held back until it is seeded, a full step run
 * twice leaving the same rows, the cursor fetching only what changed, a
 * withdrawn record marked, another ecosystem never written, a source that is
 * down keeping its rows and recording a code, and one alert, not one per tick.
 *
 * Every request goes to a fake fetch that serves recorded-shape fixtures and
 * refuses anything it does not know. Needs DATABASE_URL. Truncates the seven
 * security data tables. See README.md.
 */

import { gzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import { claimSource, ensureStateRows, readState } from "../../src/services/securityData/store.js";
import { readSecurityDataReport, runSecurityDataStep } from "../../src/services/securityData/job.js";
import { ALL_SOURCES, ALLOWED_HOSTS, ECOSYSTEMS, type Ecosystem } from "../../src/services/securityData/sources.js";
import { LIFECYCLE_PRODUCTS } from "../../src/services/securityData/lifecycleProducts.js";
import type { FetchImpl } from "../../src/services/securityData/fetcher.js";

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

// ---------------------------------------------------------------- the fake feeds

const OSV = "https://storage.googleapis.com/osv-vulnerabilities";

interface FakeRecord {
  id: string;
  modified: string;
  ecosystem: string;
  name: string;
  cve?: string;
  withdrawn?: string;
}

class Feeds {
  records = new Map<Ecosystem, FakeRecord[]>();
  down = new Set<string>(); // URL prefixes answering 503
  requested: string[] = [];
  kevVersion = "2026.12.11";

  constructor() {
    for (const eco of ECOSYSTEMS) {
      const list: FakeRecord[] = [];
      for (let i = 0; i < 5; i++) {
        list.push({ id: `GHSA-${eco.toLowerCase()}-${i}`, modified: `2026-12-0${i + 1}T10:00:00.5Z`, ecosystem: eco, name: `${eco.toLowerCase()}-pkg-${i}`, cve: `CVE-2026-${eco.length}${i}00` });
      }
      this.records.set(eco, list);
    }
    // In Go's change list, but every affected package is in an ecosystem
    // Kandryn does not store: the record must never be written.
    this.records.get("Go")!.push({ id: "RUSTSEC-2026-0001", modified: "2026-12-06T10:00:00Z", ecosystem: "crates.io", name: "serde" });
  }

  record(r: FakeRecord): unknown {
    return {
      id: r.id,
      modified: r.modified,
      published: "2026-01-01T00:00:00Z",
      ...(r.withdrawn ? { withdrawn: r.withdrawn } : {}),
      aliases: r.cve ? [r.cve] : [],
      summary: `Example advisory ${r.id}`,
      affected: [
        { package: { name: r.name, ecosystem: r.ecosystem }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "9.9.9" }] }] },
        { package: { name: "noise", ecosystem: "Debian:12" }, versions: ["1"] },
      ],
      database_specific: { severity: "HIGH", cwe_ids: ["CWE-79"] },
    };
  }

  kev(): unknown {
    const vulns = Array.from({ length: 600 }, (_, i) => ({ cveID: `CVE-2020-${String(10000 + i)}`, dateAdded: "2021-11-03", dueDate: "2021-11-17", knownRansomwareCampaignUse: "Unknown", cwes: [] }));
    vulns.push({ cveID: "CVE-2026-5100", dateAdded: "2026-12-01", dueDate: "2026-12-22", knownRansomwareCampaignUse: "Known", cwes: [] });
    return { catalogVersion: this.kevVersion, vulnerabilities: vulns };
  }

  epss(): Buffer {
    const rows = Array.from({ length: 12_000 }, (_, i) => `CVE-2000-${String(10000 + i)},0.00100,0.10000`);
    rows.push("CVE-2026-5100,0.91000,0.99000", "CVE-2026-2200,0.02000,0.50000", "CVE-2026-3200,0.03000,0.60000", "CVE-2020-10000,0.50000,0.90000");
    return gzipSync(Buffer.from(["#model_version:v2026.06.15,score_date:2026-12-12T12:00:23Z", "cve,epss,percentile", ...rows].join("\n")));
  }

  lifecycle(product: string): unknown {
    return { result: { name: product, releases: [{ name: "1", releaseDate: "2025-01-01", isLts: true, eolFrom: "2027-01-01", isEol: false, latest: { name: "1.2.3" } }] } };
  }

  readonly fetch: FetchImpl = async (url) => {
    this.requested.push(url);
    for (const p of this.down) if (url.startsWith(p)) return new Response("", { status: 503 });
    if (url === "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json") return Response.json(this.kev());
    if (url === "https://epss.empiricalsecurity.com/epss_scores-current.csv.gz") {
      return new Response(null, { status: 302, headers: { location: "/epss_scores-2026-12-12.csv.gz" } });
    }
    if (url === "https://epss.empiricalsecurity.com/epss_scores-2026-12-12.csv.gz") return new Response(new Uint8Array(this.epss()));
    const eol = url.match(/^https:\/\/endoflife\.date\/api\/v1\/products\/([a-z0-9.-]+)$/);
    if (eol) return Response.json(this.lifecycle(eol[1]));
    const list = url.match(/^https:\/\/storage\.googleapis\.com\/osv-vulnerabilities\/([A-Za-z]+)\/modified_id\.csv$/);
    if (list) {
      const recs = [...(this.records.get(list[1] as Ecosystem) ?? [])].sort((a, b) => (a.modified < b.modified ? 1 : -1));
      return new Response(recs.map((r) => `${r.modified},${r.id}`).join("\n") + "\n");
    }
    const rec = url.match(/^https:\/\/storage\.googleapis\.com\/osv-vulnerabilities\/([A-Za-z]+)\/([A-Za-z0-9._-]+)\.json$/);
    if (rec) {
      const r = this.records.get(rec[1] as Ecosystem)?.find((x) => x.id === rec[2]);
      return r ? Response.json(this.record(r)) : new Response("", { status: 404 });
    }
    throw new Error(`the fake refuses an unknown URL: ${url}`);
  };
}

// ---------------------------------------------------------------- helpers

async function reset() {
  await db.execute(sql`TRUNCATE security_advisories, security_advisory_packages, security_kev, security_epss,
    security_lifecycle, security_data_state, security_data_change_log RESTART IDENTITY CASCADE`);
  await ensureStateRows();
}

async function snapshot(): Promise<string> {
  const q = async (s: ReturnType<typeof sql>) => (await db.execute(s)).rows;
  return JSON.stringify({
    adv: await q(sql`SELECT id, advisory_id, is_malicious, aliases, summary, severity, cvss_vector, cwe_ids, published_at, modified_at, withdrawn_at, updated_at FROM security_advisories ORDER BY id`),
    pkg: await q(sql`SELECT p.id, a.advisory_id, p.ecosystem, p.name, p.ranges, p.versions, p.seq FROM security_advisory_packages p JOIN security_advisories a ON a.id = p.advisory_id ORDER BY p.id`),
    kev: await q(sql`SELECT cve_id, date_added, due_date, ransomware_use, cwe_ids, catalog_version FROM security_kev ORDER BY cve_id`),
    epss: await q(sql`SELECT cve_id, score, percentile, as_of FROM security_epss ORDER BY cve_id`),
    eol: await q(sql`SELECT product, cycle, release_date, support_until, eol_date, eol_flag, latest, lts FROM security_lifecycle ORDER BY product, cycle`),
    log: await q(sql`SELECT source, change, record_id FROM security_data_change_log ORDER BY id`),
    counts: await q(sql`SELECT source, record_count, cursor FROM security_data_state ORDER BY source`),
  });
}

/** Make every source due again without touching its data. */
async function makeDue(where = sql`true`) {
  await db.execute(sql`UPDATE security_data_state SET last_success_at = now() - interval '25 hours', claimed_at = NULL WHERE ${where}`);
}

const FAR = () => Date.now() + 600_000;

// ---------------------------------------------------------------- checks

async function claims() {
  console.log("claim");
  await reset();
  const race = await Promise.all(Array.from({ length: 5 }, () => claimSource("osv:Go")));
  check("five racing claims on one source: exactly one wins", race.filter(Boolean).length === 1, JSON.stringify(race));
  check("a second claim inside the stale window is refused", (await claimSource("osv:Go")) === false);

  // The regression, planted: the same UPDATE without the claimed_at condition
  // lets every racer through, so the check above is measuring the condition.
  const planted = await Promise.all(
    Array.from({ length: 5 }, () =>
      db.execute(sql`UPDATE security_data_state SET claimed_at = now() WHERE source = 'osv:Go' RETURNING source`).then((r) => r.rows.length > 0),
    ),
  );
  check("planted regression (claim condition removed) lets several win", planted.filter(Boolean).length > 1, JSON.stringify(planted));

  await db.execute(sql`UPDATE security_data_state SET claimed_at = now() - interval '5 minutes' WHERE source = 'osv:Go'`);
  check("a claim older than 4 minutes is retaken", (await claimSource("osv:Go")) === true);

  await db.execute(sql`UPDATE security_data_state SET claimed_at = NULL, last_success_at = now() - interval '2 hours' WHERE source = 'kev'`);
  check("a source loaded under 24 hours ago is not due", (await claimSource("kev")) === false);
  await db.execute(sql`UPDATE security_data_state SET last_success_at = now() - interval '25 hours' WHERE source = 'kev'`);
  check("a source loaded over 24 hours ago is due", (await claimSource("kev")) === true);

  check("npm is never claimed by the dispatcher before its seed has set a cursor", (await claimSource("osv:npm")) === false);
  await db.execute(sql`UPDATE security_data_state SET cursor = '2026-12-01T00:00:00.000000000Z|' WHERE source = 'osv:npm'`);
  check("npm is claimed once seeded", (await claimSource("osv:npm")) === true);

  console.log("two ticks");
  await reset();
  const feeds = new Feeds();
  const [a, b] = await Promise.all([runSecurityDataStep(FAR(), { fetchImpl: feeds.fetch, sendAlert: async () => true }), runSecurityDataStep(FAR(), { fetchImpl: feeds.fetch, sendAlert: async () => true })]);
  const loaded = [...a.loaded, ...b.loaded].sort();
  const expected = ALL_SOURCES.filter((s) => s !== "osv:npm").slice().sort();
  check("two concurrent ticks load each source exactly once between them", JSON.stringify(loaded) === JSON.stringify(expected), JSON.stringify({ a: a.loaded, b: b.loaded }));
  const changeLists = feeds.requested.filter((u) => u.endsWith("modified_id.csv"));
  check("each change list was read once, so no source had two workers", changeLists.length === new Set(changeLists).size, String(changeLists.length));
}

async function loadAndRepeat() {
  console.log("first load");
  await reset();
  const feeds = new Feeds();
  const alerts: string[] = [];
  const deps = { fetchImpl: feeds.fetch, sendAlert: async (s: string) => (alerts.push(s), true) };
  const first = await runSecurityDataStep(FAR(), deps);
  check("every source but npm loads on the first tick", first.loaded.length === ALL_SOURCES.length - 1 && first.failed.length === 0, JSON.stringify(first));

  const npmRequests = feeds.requested.filter((u) => u.includes("/npm/"));
  check("npm's data is not fetched before its seed", npmRequests.length === 0, String(npmRequests.length));
  check("every request went to an allowed host", feeds.requested.every((u) => ALLOWED_HOSTS.has(new URL(u).hostname)));
  check("no bulk export was fetched by the step", !feeds.requested.some((u) => u.endsWith("all.zip")));
  check(
    "the lifecycle source asked for exactly the mapped products",
    JSON.stringify(feeds.requested.filter((u) => u.includes("endoflife.date")).map((u) => u.split("/").pop()).sort()) === JSON.stringify([...LIFECYCLE_PRODUCTS].sort()),
  );

  const eco = await db.execute(sql`SELECT DISTINCT ecosystem FROM security_advisory_packages ORDER BY 1`);
  check("only the five ecosystems are stored", eco.rows.every((r) => (ECOSYSTEMS as readonly string[]).includes(String(r.ecosystem))), JSON.stringify(eco.rows));
  const rust = await db.execute(sql`SELECT 1 FROM security_advisories WHERE advisory_id = 'RUSTSEC-2026-0001'`);
  check("a record for another ecosystem is never written", rust.rows.length === 0);
  const debian = await db.execute(sql`SELECT 1 FROM security_advisory_packages WHERE name = 'noise'`);
  check("another ecosystem's package inside a kept record is dropped", debian.rows.length === 0);

  const log = await db.execute(sql`SELECT count(*)::int AS n FROM security_data_change_log`);
  check("a source's first load writes no change log", Number(log.rows[0].n) === 0);

  const epss = await db.execute(sql`SELECT cve_id FROM security_epss ORDER BY 1`);
  check(
    "exploit scores are kept only for CVE ids in a stored advisory or the exploited list (npm's CVE dropped: npm is not loaded)",
    JSON.stringify(epss.rows.map((r) => r.cve_id)) === JSON.stringify(["CVE-2020-10000", "CVE-2026-2200", "CVE-2026-5100"]),
    JSON.stringify(epss.rows),
  );
  const go = await readState("osv:Go");
  check("record_count counts the source's advisories", go?.recordCount === 5, String(go?.recordCount));
  check("no alert on normal success", alerts.length === 0 && !first.alerted);

  console.log("run twice");
  const before = await snapshot();
  feeds.requested = [];
  await makeDue();
  const second = await runSecurityDataStep(FAR(), deps);
  const after = await snapshot();
  check("a second full run reloads every source", second.loaded.length === ALL_SOURCES.length - 1, JSON.stringify(second));
  check("running twice leaves the same rows, ids and change log", before === after);
  const records = feeds.requested.filter((u) => /\/[A-Za-z]+\/[^/]+\.json$/.test(u) && u.startsWith(OSV));
  check("the second run fetched no advisory record: nothing was newer than the cursor", records.length === 0, String(records.length));

  console.log("cursor");
  feeds.requested = [];
  const goList = feeds.records.get("Go")!;
  goList.push({ id: "GHSA-go-new", modified: "2026-12-12T10:00:00Z", ecosystem: "Go", name: "go-new", cve: "CVE-2026-9999" });
  goList[0] = { ...goList[0], modified: "2026-12-12T11:00:00Z", withdrawn: "2026-12-12T11:00:00Z" };
  goList[1] = { ...goList[1], modified: "2026-12-12T12:00:00Z", name: "go-pkg-renamed" };
  await makeDue(sql`source = 'osv:Go'`);
  const third = await runSecurityDataStep(FAR(), deps);
  check("only the due source ran", JSON.stringify(third.loaded) === JSON.stringify(["osv:Go"]), JSON.stringify(third));
  const fetched = feeds.requested.filter((u) => u.endsWith(".json")).map((u) => u.split("/").pop()).sort();
  check("only records newer than the cursor were fetched", JSON.stringify(fetched) === JSON.stringify(["GHSA-go-0.json", "GHSA-go-1.json", "GHSA-go-new.json"]), JSON.stringify(fetched));
  const w = await db.execute(sql`SELECT withdrawn_at IS NOT NULL AS w FROM security_advisories WHERE advisory_id = 'GHSA-go-0'`);
  check("a withdrawn record is marked, not deleted", w.rows.length === 1 && w.rows[0].w === true);
  const renamed = await db.execute(sql`SELECT p.name FROM security_advisory_packages p JOIN security_advisories a ON a.id = p.advisory_id WHERE a.advisory_id = 'GHSA-go-1'`);
  check("a modified record's packages are replaced", JSON.stringify(renamed.rows.map((r) => r.name)) === JSON.stringify(["go-pkg-renamed"]));
  const changes = await db.execute(sql`SELECT change, record_id FROM security_data_change_log ORDER BY record_id`);
  check(
    "the change log records added, modified and withdrawn after the first load",
    JSON.stringify(changes.rows) === JSON.stringify([{ change: "withdrawn", record_id: "GHSA-go-0" }, { change: "modified", record_id: "GHSA-go-1" }, { change: "added", record_id: "GHSA-go-new" }]),
    JSON.stringify(changes.rows),
  );

  console.log("source down");
  const kevBefore = await db.execute(sql`SELECT count(*)::int AS n FROM security_kev`);
  feeds.down.add("https://www.cisa.gov/");
  for (let i = 1; i <= 4; i++) {
    await makeDue(sql`source = 'kev'`);
    // Keep last_success_at inside the 7-day limit so only the failures can alert.
    await db.execute(sql`UPDATE security_data_state SET last_success_at = now() - interval '25 hours' WHERE source = 'kev'`);
    const r = await runSecurityDataStep(FAR(), deps);
    if (i === 1) {
      const kevAfter = await db.execute(sql`SELECT count(*)::int AS n FROM security_kev`);
      const st = await readState("kev");
      check("a source that is down keeps its rows", Number(kevAfter.rows[0].n) === Number(kevBefore.rows[0].n) && Number(kevBefore.rows[0].n) > 0);
      check("and records the failureCopy code, not the error", st?.lastErrorCode === "security_data_unavailable" && st.consecutiveFailures === 1, JSON.stringify(st));
      check("and its last success is unchanged", r.failed.includes("kev") && st?.lastSuccessAt != null);
    }
  }
  check("several failures in a row send one alert, not one per tick", alerts.length === 1, String(alerts.length));
  const report = await readSecurityDataReport();
  const kevRow = report.sources.find((s) => s.source === "kev")!;
  check("the operator report carries the code and no error text", kevRow.errorCode === "security_data_unavailable" && !JSON.stringify(report).includes("503"), JSON.stringify(kevRow));

  feeds.down.clear();
  await makeDue(sql`source = 'kev'`);
  await runSecurityDataStep(FAR(), deps);
  const healed = await readState("kev");
  check("a success clears the code, the failure count and the alert mark", healed != null && healed.lastErrorCode == null && healed.consecutiveFailures === 0 && healed.alertedAt == null, JSON.stringify(healed));
}

async function main() {
  await claims();
  await loadAndRepeat();
  console.log(`\n${pass} passed, ${fail} failed`);
  await pool.end();
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await pool.end();
  process.exit(1);
});
