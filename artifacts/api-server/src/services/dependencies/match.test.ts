import { test } from "node:test";
import assert from "node:assert/strict";
import { ECOSYSTEM_SPECS, ecosystemSpec, normalizeName, CHECKED_ECOSYSTEMS } from "./ecosystems.js";
import { ECOSYSTEMS } from "./types.js";
import { compareFindings, cycleFor, lifecycleCheck, matchPackage, rangeIntervals, type Sortable } from "./matchCore.js";
import { mavenCompare } from "./versions/maven.js";
import { pep440Compare, pep440Declared } from "./versions/pep440.js";
import { nugetCompare } from "./versions/nuget.js";
import { advisoryLink, ADVISORY_LINK_HOSTS } from "./advisoryLink.js";

const spec = (e: string) => ecosystemSpec(e)!;
const exact = (version: string) => ({ version, exact: true });
const ranged = (version: string) => ({ version, exact: false });
const adv = (type: string, events: Array<Record<string, string>>, versions: string[] = []) => ({
  ranges: [{ type, events }],
  versions,
});

test("the ecosystem list covers every ecosystem the inventory can produce", () => {
  for (const e of ECOSYSTEMS) assert.ok(CHECKED_ECOSYSTEMS.includes(e), `${e} is read by the inventory but missing from ecosystems.ts`);
  assert.equal(new Set(ECOSYSTEM_SPECS.map((s) => s.ecosystem)).size, ECOSYSTEM_SPECS.length);
  for (const s of ECOSYSTEM_SPECS) {
    assert.ok(s.files.length > 0 && s.rangeTypes.length > 0 && s.label && s.dataName && s.rule, s.ecosystem);
  }
  assert.equal(ecosystemSpec("RubyGems"), null, "an ecosystem not in the list is not checked");
});

// ---- One block per ecosystem: affected, just outside, possibly affected (a
// declared range), unparseable, and the fixed version. Withdrawn advisories are
// filtered in SQL; dependency-verify covers them against a database.

test("npm", () => {
  const s = spec("npm");
  const a = adv("SEMVER", [{ introduced: "0" }, { fixed: "4.17.21" }]);
  assert.deepEqual(matchPackage(s, exact("4.17.20"), a), { state: "affected", fixedVersion: "4.17.21" });
  assert.equal(matchPackage(s, exact("4.17.21"), a), null, "the fixed version itself is outside");
  assert.deepEqual(matchPackage(s, ranged("^4.17.0"), a), { state: "possibly_affected", fixedVersion: "4.17.21" });
  assert.equal(matchPackage(s, ranged("^4.17.21"), a), null);
  assert.deepEqual(matchPackage(s, ranged("*"), a)?.state, "possibly_affected");
  assert.deepEqual(matchPackage(s, exact("not.a.version"), a), { state: "not_comparable", fixedVersion: null });
  assert.deepEqual(matchPackage(s, ranged("github:owner/repo"), a), { state: "not_comparable", fixedVersion: null });
  // A prerelease of the fix is still affected.
  assert.equal(matchPackage(s, exact("4.17.21-beta.1"), a)?.state, "affected");
});

test("NuGet", () => {
  const s = spec("NuGet");
  const a = adv("ECOSYSTEM", [{ introduced: "0" }, { fixed: "13.0.1" }]);
  assert.deepEqual(matchPackage(s, exact("12.0.3"), a), { state: "affected", fixedVersion: "13.0.1" });
  assert.equal(matchPackage(s, exact("13.0.1"), a), null);
  assert.equal(matchPackage(s, exact("13.0.1.0"), a), null, "a fourth zero part is the same version");
  assert.deepEqual(matchPackage(s, ranged("[12.0,13.0.2)"), a), { state: "possibly_affected", fixedVersion: "13.0.1" });
  assert.equal(matchPackage(s, ranged("12.0.1"), a)?.state, "possibly_affected", "a bare version is a minimum");
  assert.equal(matchPackage(s, ranged("13.0.1"), a), null);
  assert.deepEqual(matchPackage(s, exact("1.2.3.4.5"), a), { state: "not_comparable", fixedVersion: null });
  assert.equal(nugetCompare("1.0.0-Beta", "1.0.0-beta"), 0, "prerelease labels ignore case");
  assert.equal(nugetCompare("1.0.0-beta", "1.0.0"), -1);
});

test("Maven", () => {
  const s = spec("Maven");
  const a = adv("ECOSYSTEM", [{ introduced: "2.0-beta9" }, { fixed: "2.15.0" }]);
  assert.deepEqual(matchPackage(s, exact("2.14.1"), a), { state: "affected", fixedVersion: "2.15.0" });
  assert.equal(matchPackage(s, exact("2.15.0"), a), null);
  assert.equal(matchPackage(s, exact("1.2.17"), a), null, "below introduced");
  assert.deepEqual(matchPackage(s, ranged("[2.10,2.16)"), a), { state: "possibly_affected", fixedVersion: "2.15.0" });
  assert.equal(matchPackage(s, ranged("[2.15.0,)"), a), null);
  assert.deepEqual(matchPackage(s, exact("${log4j.version}"), a), { state: "not_comparable", fixedVersion: null });
  // ComparableVersion's order.
  const order = ["1.0-alpha1", "1.0-beta1", "1.0-milestone1", "1.0-rc1", "1.0-SNAPSHOT", "1.0", "1.0-sp1", "1.0.1"];
  for (let i = 1; i < order.length; i++) assert.equal(mavenCompare(order[i - 1], order[i]), -1, `${order[i - 1]} < ${order[i]}`);
  assert.equal(mavenCompare("1.0", "1.0.0"), 0);
  assert.equal(mavenCompare("1", "1-ga"), 0);
  assert.equal(mavenCompare("2.0-beta9", "2.0"), -1);
  assert.equal(mavenCompare("1.0-cr1", "1.0-rc1"), 0);
});

test("PyPI", () => {
  const s = spec("PyPI");
  const a = adv("ECOSYSTEM", [{ introduced: "0" }, { fixed: "2.32.0" }], ["2.31.0", "2.30.0"]);
  assert.deepEqual(matchPackage(s, exact("2.31.0"), a), { state: "affected", fixedVersion: "2.32.0" });
  assert.equal(matchPackage(s, exact("2.32.0"), a), null);
  assert.deepEqual(matchPackage(s, ranged(">=2.30,<3"), a), { state: "possibly_affected", fixedVersion: "2.32.0" });
  assert.equal(matchPackage(s, ranged("~=2.32.1"), a), null);
  assert.deepEqual(matchPackage(s, exact("2.x.y"), a), { state: "not_comparable", fixedVersion: null });
  // Only the enumerated list: affected when listed, outside when not.
  const listed = { ranges: [], versions: ["1.0", "1.1"] };
  assert.equal(matchPackage(s, exact("1.1.0"), listed)?.state, "affected", "1.1.0 is 1.1");
  assert.equal(matchPackage(s, exact("1.2"), listed), null);
  const order = ["1.0.dev0", "1.0a1", "1.0b1", "1.0rc1", "1.0", "1.0.post1", "1.1"];
  for (let i = 1; i < order.length; i++) assert.equal(pep440Compare(order[i - 1], order[i]), -1, `${order[i - 1]} < ${order[i]}`);
  assert.equal(pep440Compare("1.0", "1.0.0"), 0);
  assert.equal(pep440Compare("1!0.5", "2.0"), 1, "an epoch wins");
  assert.equal(pep440Declared("==1.4.*")?.[0].lo, "1.4.dev0");
  assert.equal(pep440Declared("1.0"), null, "a bare version is not a specifier");
});

test("Go", () => {
  const s = spec("Go");
  const a = adv("SEMVER", [{ introduced: "0" }, { fixed: "0.17.0" }]);
  assert.deepEqual(matchPackage(s, exact("v0.16.0"), a), { state: "affected", fixedVersion: "0.17.0" });
  assert.equal(matchPackage(s, exact("v0.17.0"), a), null);
  assert.equal(matchPackage(s, exact("v0.0.0-20210101000000-abcdef123456"), a)?.state, "affected", "a pseudo-version");
  assert.equal(matchPackage(s, exact("v1.2.3+incompatible"), adv("SEMVER", [{ introduced: "1.0.0" }, { fixed: "1.3.0" }]))?.state, "affected");
  assert.deepEqual(matchPackage(s, exact("latest"), a), { state: "not_comparable", fixedVersion: null });
  // go.mod writes exact versions only, so a Go range is never read as one: it is not comparable, never guessed.
  assert.deepEqual(matchPackage(s, ranged(">=0.16.0"), a), { state: "not_comparable", fixedVersion: null });
});

test("an unreadable advisory range is not comparable, never safe; a GIT-only range is not comparable", () => {
  const s = spec("npm");
  assert.equal(matchPackage(s, exact("1.0.0"), adv("SEMVER", [{ introduced: "0" }, { fixed: "v-one" }]))?.state, "not_comparable");
  assert.equal(matchPackage(s, exact("1.0.0"), adv("GIT", [{ introduced: "abc" }, { fixed: "def" }]))?.state, "not_comparable");
  // An unreadable range does not hide a readable one that matches.
  const both = { ranges: [{ type: "SEMVER", events: [{ introduced: "x" }] }, { type: "SEMVER", events: [{ introduced: "0" }, { fixed: "2.0.0" }] }], versions: [] };
  assert.equal(matchPackage(s, exact("1.0.0"), both)?.state, "affected");
  assert.equal(rangeIntervals(s, { type: "GIT", events: [] }), "ignored");
  // last_affected is inclusive.
  const last = adv("SEMVER", [{ introduced: "1.0.0" }, { last_affected: "1.4.0" }]);
  assert.equal(matchPackage(s, exact("1.4.0"), last)?.state, "affected");
  assert.equal(matchPackage(s, exact("1.4.1"), last), null);
  assert.equal(matchPackage(s, exact("1.4.0"), last)?.fixedVersion, null, "no fixed version is invented");
  // Events out of order are sorted first.
  assert.equal(matchPackage(s, exact("1.5.0"), adv("SEMVER", [{ fixed: "2.0.0" }, { introduced: "1.0.0" }]))?.state, "affected");
});

test("names are compared by each ecosystem's own rule", () => {
  assert.equal(normalizeName("pep503", "Zope.Interface"), "zope-interface");
  assert.equal(normalizeName("pep503", "zope__interface"), "zope-interface");
  assert.equal(normalizeName("lower", "Newtonsoft.Json"), "newtonsoft.json");
  assert.equal(normalizeName("exact", "@Scope/Pkg"), "@Scope/Pkg");
});

test("malicious, then known exploited, then severity, then exploit likelihood", () => {
  const base: Sortable = { malicious: false, exploited: false, severity: null, epss: null, name: "a", advisoryId: "X" };
  const rows: Sortable[] = [
    { ...base, name: "low", severity: "LOW", epss: 0.9 },
    { ...base, name: "crit", severity: "CRITICAL", epss: 0.01 },
    { ...base, name: "high-likely", severity: "HIGH", epss: 0.5 },
    { ...base, name: "high", severity: "HIGH", epss: 0.1 },
    { ...base, name: "exploited", exploited: true, severity: "LOW" },
    { ...base, name: "malicious", malicious: true },
    { ...base, name: "unrated" },
  ];
  rows.sort(compareFindings);
  assert.deepEqual(rows.map((r) => r.name), ["malicious", "exploited", "crit", "high-likely", "high", "low", "unrated"]);
});

test("runtimes and frameworks against end-of-life dates", () => {
  const now = new Date("2026-12-16T00:00:00Z");
  const rows = [
    { product: "nodejs", cycle: "18", eolDate: "2025-04-30", eolFlag: true },
    { product: "nodejs", cycle: "22", eolDate: "2027-04-30", eolFlag: false },
    { product: "nodejs", cycle: "24", eolDate: "2028-04-30", eolFlag: false },
    { product: "python", cycle: "3.12", eolDate: "2028-10-31", eolFlag: false },
    { product: "react", cycle: "16", eolDate: null, eolFlag: true },
  ];
  const res = lifecycleCheck(
    {
      runtimes: [
        { name: "node", version: "18.19.0", exact: true, source: ".nvmrc" },
        { name: "node", version: "v22.4.1", exact: true, source: "a/.nvmrc" },
        { name: "node", version: "24.1.0", exact: true, source: "b/.nvmrc" },
        { name: "node", version: ">=18", exact: false, source: "package.json" },
        { name: "python", version: "3.12.4", exact: true, source: ".python-version" },
        { name: "java", version: "17", exact: true, source: "pom.xml" },
      ],
      frameworks: [
        { name: "react", version: "16.14.0", exact: true, source: "package-lock.json" },
        { name: "django", version: "4.2.0", exact: true, source: "requirements.txt" },
      ],
    },
    rows,
    now,
  );
  const by = (v: string) => res.find((r) => r.version === v)!;
  assert.equal(by("18.19.0").state, "past");
  assert.equal(by("v22.4.1").state, "soon", "ends within 6 months");
  assert.equal(by("24.1.0").state, "supported");
  assert.equal(by(">=18").state, "not_compared", "a range is never read as a version");
  assert.equal(by("3.12.4").state, "supported");
  assert.equal(by("3.12.4").cycle, "3.12");
  assert.equal(by("17").state, "not_checked", "a JDK's end of life depends on whose build it is");
  assert.equal(by("16.14.0").state, "past", "flagged end of life with no date");
  assert.equal(by("4.2.0").state, "not_checked");
  assert.equal(cycleFor("3.1.2", ["3.1", "3.12", "3"]), "3.1");
  assert.equal(cycleFor("lts/iron", ["20"]), null);
});

test("advisory links are built from the id against a fixed host list", () => {
  assert.equal(advisoryLink("GHSA-jf85-cpcp-j695"), "https://github.com/advisories/GHSA-jf85-cpcp-j695");
  assert.equal(advisoryLink("PYSEC-2023-74"), "https://osv.dev/vulnerability/PYSEC-2023-74");
  assert.equal(advisoryLink("javascript:alert(1)"), null);
  assert.equal(advisoryLink("x/../../evil"), null);
  for (const id of ["GHSA-aaaa-bbbb-cccc", "GO-2024-0001", "MAL-2025-1"]) {
    assert.ok((ADVISORY_LINK_HOSTS as readonly string[]).includes(new URL(advisoryLink(id)!).host));
  }
});
