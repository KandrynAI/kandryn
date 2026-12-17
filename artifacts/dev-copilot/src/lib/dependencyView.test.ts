import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STATE_WORDS,
  chipText,
  formatDay,
  isSettling,
  lifecycleLine,
  nothingFoundLine,
  notCheckedLine,
  panelState,
  partialLine,
  refreshedLine,
  safeAdvisoryLink,
  severityLabel,
  staleLine,
  topLine,
  filterFindings,
} from "./dependencyView.ts";
import type { DependencyFindingsResult, DependencyFinding } from "@/services/api";

const totals = {
  packages: 1500,
  affected: 0,
  possiblyAffected: 0,
  notComparable: 0,
  exploited: 0,
  malicious: 0,
  pastEndOfLife: 0,
  endingSoon: 0,
  notCheckedPackages: 0,
  notCheckedFiles: 0,
};

function result(over: Partial<DependencyFindingsResult> = {}): DependencyFindingsResult {
  return {
    inventory: {
      repositoryId: 1,
      status: "ready",
      requested: false,
      snapshotId: 9,
      commit: "abc",
      readAt: "2026-12-15T10:00:00Z",
      failure: null,
      counts: [],
      manifests: [],
    },
    matched: {
      snapshotId: 9,
      readAt: "2026-12-15T10:00:00Z",
      commit: "abc",
      status: "ready",
      unreadFiles: 0,
      matchedAt: "2026-12-15T10:05:00Z",
      state: "matched",
      failure: null,
    },
    matching: false,
    totals,
    findings: [],
    findingsNotShown: 0,
    ecosystems: [{ ecosystem: "npm", label: "npm", packages: 1500, checked: true }],
    notCheckedFiles: [],
    lifecycle: [],
    data: { refreshedAt: "2026-12-15T03:00:00Z", stale: [], neverLoaded: [] },
    canReadAgain: false,
    ...over,
  };
}

test("every state has its own words", () => {
  assert.equal(panelState(result({ matched: null, inventory: { ...result().inventory, status: "none" } })), "not_read");
  assert.equal(panelState(result({ matched: null, inventory: { ...result().inventory, status: "none", requested: true } })), "reading");
  assert.equal(panelState(result({ matched: null, inventory: { ...result().inventory, status: "reading" } })), "reading");
  assert.equal(panelState(result({ matched: null, inventory: { ...result().inventory, status: "failed" } })), "read_failed");
  assert.equal(panelState(result({ matched: { ...result().matched!, state: "not_matched", matchedAt: null } })), "not_matched");
  assert.equal(panelState(result({ matching: true, matched: { ...result().matched!, state: "not_matched", matchedAt: null } })), "matching");
  assert.equal(panelState(result({ matched: { ...result().matched!, state: "failed" } })), "match_failed");
  assert.equal(panelState(result()), "matched");
  const words = Object.entries(STATE_WORDS).filter(([k]) => k !== "matched").map(([, v]) => v);
  assert.equal(new Set(words).size, words.length, "no two states share wording");
  for (const w of words) assert.ok(w.length > 10);
});

test("nothing found says no known vulnerabilities and never 'secure'", () => {
  assert.equal(nothingFoundLine(totals), "No known vulnerabilities in 1,500 packages.");
  assert.equal(nothingFoundLine({ ...totals, affected: 1 }), null);
  const all = [nothingFoundLine(totals), ...Object.values(STATE_WORDS), ...topLine(totals), refreshedLine(result().data)].join(" ");
  assert.ok(!/secure|safe\b/i.test(all));
});

test("the top line counts each thing the brief asks for", () => {
  const line = topLine({ ...totals, affected: 3, possiblyAffected: 2, exploited: 1, malicious: 1, pastEndOfLife: 1 }).join(" · ");
  assert.equal(line, "1,500 packages read · 3 affected · 2 possibly affected · 1 known to be exploited · 1 malicious · 1 runtime or framework past end of life");
});

test("data older than 3 days for any source shows an amber line naming how old", () => {
  assert.equal(staleLine(result().data), null);
  const stale = staleLine({
    refreshedAt: "2026-12-10T00:00:00Z",
    neverLoaded: [],
    stale: [{ source: "osv:npm", label: "npm advisories", lastSuccessAt: "2026-12-10T00:00:00Z", ageDays: 6 }],
  });
  assert.equal(stale, "Some vulnerability data is out of date: npm advisories 6 days old. Recent advisories may be missing.");
  assert.equal(refreshedLine(result().data), "Vulnerability data last refreshed 15 Dec 2026");
  assert.match(refreshedLine({ refreshedAt: null, stale: [], neverLoaded: [{ source: "kev", label: "x", lastSuccessAt: null, ageDays: null }] }), /not finished loading/);
});

test("partial reads and unchecked ecosystems are counted", () => {
  assert.equal(partialLine(result()), null);
  assert.equal(partialLine(result({ matched: { ...result().matched!, status: "partial", unreadFiles: 2 } })), "2 dependency files could not be read, so some packages may be missing from this list.");
  assert.equal(notCheckedLine(result()), null);
  assert.equal(
    notCheckedLine(result({ totals: { ...totals, notCheckedFiles: 3 } })),
    "Not checked: 3 files in an ecosystem or file format Kandryn does not check yet.",
  );
});

test("a link is kept only on the fixed hosts", () => {
  assert.equal(safeAdvisoryLink("https://github.com/advisories/GHSA-x"), "https://github.com/advisories/GHSA-x");
  assert.equal(safeAdvisoryLink("https://osv.dev/vulnerability/PYSEC-1"), "https://osv.dev/vulnerability/PYSEC-1");
  assert.equal(safeAdvisoryLink("https://evil.example/x"), null);
  assert.equal(safeAdvisoryLink("javascript:alert(1)"), null);
  assert.equal(safeAdvisoryLink("http://github.com/x"), null);
});

test("severity as the data gives it, or Not rated", () => {
  assert.equal(severityLabel("MODERATE"), "Moderate");
  assert.equal(severityLabel(null), "Not rated");
});

test("the chip names the most pressing count, and nothing before a match", () => {
  assert.equal(chipText(undefined), null);
  assert.equal(chipText({ ...result().inventory, matches: null }), null);
  assert.deepEqual(chipText({ ...result().inventory, matches: { affected: 3, possiblyAffected: 1, exploited: 0, malicious: 0 } }), { text: "3 affected", warn: true });
  assert.deepEqual(chipText({ ...result().inventory, matches: { affected: 3, possiblyAffected: 0, exploited: 0, malicious: 1 } }), { text: "1 malicious", warn: true });
  assert.deepEqual(chipText({ ...result().inventory, matches: { affected: 0, possiblyAffected: 0, exploited: 0, malicious: 0 } }), { text: "None known", warn: false });
});

test("filters by state and ecosystem; polls only while something is in progress", () => {
  const f = (state: DependencyFinding["state"], ecosystem: string) => ({ state, ecosystem }) as DependencyFinding;
  const rows = [f("affected", "npm"), f("possibly_affected", "PyPI"), f("not_comparable", "npm")];
  assert.equal(filterFindings(rows, { state: "affected", ecosystem: "all" }).length, 1);
  assert.equal(filterFindings(rows, { state: "all", ecosystem: "npm" }).length, 2);
  assert.equal(isSettling(result()), false);
  assert.equal(isSettling(result({ inventory: { ...result().inventory, requested: true } })), true);
});

test("end-of-life lines and dates", () => {
  assert.equal(formatDay("2025-04-30"), "30 Apr 2025");
  assert.equal(
    lifecycleLine({ kind: "runtime", name: "node", version: "18.19.0", source: ".nvmrc", product: "nodejs", cycle: "18", eolDate: "2025-04-30", state: "past" }),
    "node 18.19.0 reached end of life on 30 Apr 2025.",
  );
  assert.equal(
    lifecycleLine({ kind: "runtime", name: "node", version: "22.4.1", source: ".nvmrc", product: "nodejs", cycle: "22", eolDate: "2027-04-30", state: "soon" }),
    "node 22.4.1 reaches end of life on 30 Apr 2027.",
  );
});

test("an M repository says there is nothing to check, never an empty or zero result (M-1)", () => {
  const r = result({
    inventory: {
      repositoryId: 1,
      status: "not_applicable",
      notApplicable: { code: "dependency_m_no_manifest", sentence: "M has no package manifest, so there is nothing to check.", action: "Nothing needs to be done." },
      requested: false,
      snapshotId: null,
      commit: null,
      readAt: null,
      failure: null,
      counts: [],
      manifests: [],
    },
    matched: null,
    totals: { ...totals, packages: 0 },
  });
  assert.equal(panelState(r), "not_applicable");
  assert.equal(isSettling(r), false);
  assert.equal(STATE_WORDS.not_applicable, "M has no package manifest, so there is nothing to check.");
  // Even with a stale matched block, nothing reads as checked.
  assert.equal(panelState({ ...r, matched: result().matched }), "not_applicable");
});
