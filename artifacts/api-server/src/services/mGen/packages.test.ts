/**
 * M-3d: which packages an M run touches, worked out from the routine index.
 * Pure: the rows below stand in for the index. Every routine and package name
 * here is made up for the test.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { calleeRoutine, mPackageRunbookLines, summarizePackages, PACKAGES_SHOWN, type PackageUnit, type PackagesInput } from "./packagesCore.js";
import { declineRunbook } from "./decline.js";
import { packagesLine } from "../../../../../shared/types/mPackages.js";
import { describeFailure } from "../failureCopy.js";

process.env.DATABASE_URL ??= "postgres://unused@127.0.0.1:1/unused";
const { withPackagesAtTop } = await import("../narratiaService.js");

const unit = (name: string, pkg: string | null, folder: string, callees: string[] = [], source: PackageUnit["packageSource"] = "packages_csv"): PackageUnit => ({
  name,
  path: `Packages/${folder}/Routines/${name}.m`,
  package: pkg,
  packageSource: source,
  callees,
});
const path = (folder: string, name: string) => `Packages/${folder}/Routines/${name}.m`;

const base = (over: Partial<PackagesInput>): PackagesInput => ({
  indexAvailable: true,
  units: [],
  packageList: [],
  owned: null,
  planPaths: [],
  plannerCandidatePaths: [],
  candidates: [],
  declined: false,
  ...over,
});

test("one package, owned", () => {
  const p = summarizePackages(
    base({
      units: [unit("ZZSA1", "Sample Appointments", "Sample Appointments")],
      owned: { packages: ["sample appointments"], prefixes: [] },
      planPaths: [path("Sample Appointments", "ZZSA1")],
      candidates: [{ id: 1, paths: [path("Sample Appointments", "ZZSA1")] }],
    }),
  );
  assert.equal(p.status, "ready");
  assert.deepEqual(p.touched.items, [{ name: "Sample Appointments", folder: null, owned: true }]);
  assert.deepEqual(p.callsInto.items, []);
  assert.deepEqual(p.strays, {});
  assert.deepEqual(mPackageRunbookLines(p), ["Packages touched: Sample Appointments (owned by this project)"]);
});

test("two packages, one not owned; a call into a third", () => {
  const p = summarizePackages(
    base({
      units: [
        unit("ZZSA1", "Sample Appointments", "Sample Appointments", ["ZZSB1", "ZZKN1", "ZZSA2"]),
        unit("ZZSB1", "Sample Billing", "Sample Billing"),
        unit("ZZKN1", "Sample Kernel", "Sample Kernel"),
        unit("ZZSA2", "Sample Appointments", "Sample Appointments"),
      ],
      owned: { packages: [], prefixes: ["ZZSA"] },
      planPaths: [path("Sample Appointments", "ZZSA1"), path("Sample Billing", "ZZSB1")],
      candidates: [{ id: 7, paths: [path("Sample Appointments", "ZZSA1"), path("Sample Billing", "ZZSB1")] }],
    }),
  );
  assert.deepEqual(
    p.touched.items.map((i) => [i.name, i.owned]),
    [["Sample Appointments", true], ["Sample Billing", false]],
  );
  // ZZSB1 is changed, ZZSA2 is in a touched package: only the kernel package remains.
  assert.deepEqual(p.callsInto.items, [{ name: "Sample Kernel", folder: null, owned: false }]);
  assert.deepEqual(mPackageRunbookLines(p), [
    "Packages touched: Sample Appointments (owned by this project), Sample Billing (not owned)",
    "Calls into: Sample Kernel (not owned)",
  ]);
});

test("a candidate that changes a package the plan did not name is a stray; the other is not", () => {
  const p = summarizePackages(
    base({
      units: [unit("ZZSA1", "Sample Appointments", "Sample Appointments"), unit("ZZSB1", "Sample Billing", "Sample Billing")],
      planPaths: [path("Sample Appointments", "ZZSA1")],
      candidates: [
        { id: 1, paths: [path("Sample Appointments", "ZZSA1")] },
        { id: 2, paths: [path("Sample Appointments", "ZZSA1"), path("Sample Billing", "ZZSB1")] },
      ],
    }),
  );
  assert.deepEqual(Object.keys(p.strays), ["2"]);
  assert.deepEqual(p.strays[2], [{ name: "Sample Billing", folder: null, owned: false }]);
  // Both still count as touched.
  assert.equal(p.touched.items.length, 2);
  assert.match(describeFailure("m_package_outside_plan").sentence, /package the plan did not name/);
});

test("a declined run: only the packages considered, from the plan or the planner's candidates", () => {
  const units = [unit("ZZSA1", "Sample Appointments", "Sample Appointments"), unit("ZZSB1", "Sample Billing", "Sample Billing")];
  const fromCandidates = summarizePackages(
    base({ units, declined: true, plannerCandidatePaths: [path("Sample Appointments", "ZZSA1"), path("Sample Billing", "ZZSB1")] }),
  );
  assert.deepEqual(fromCandidates.touched.items, []);
  assert.deepEqual(fromCandidates.considered!.items.map((i) => i.name), ["Sample Appointments", "Sample Billing"]);
  assert.deepEqual(mPackageRunbookLines(fromCandidates), [
    "Packages considered: Sample Appointments (not owned), Sample Billing (not owned)",
  ]);
  const fromPlan = summarizePackages(
    base({ units, declined: true, planPaths: [path("Sample Billing", "ZZSB1")], plannerCandidatePaths: [path("Sample Appointments", "ZZSA1")] }),
  );
  assert.deepEqual(fromPlan.considered!.items.map((i) => i.name), ["Sample Billing"]);
  const none = summarizePackages(base({ declined: true }));
  assert.deepEqual(mPackageRunbookLines(none), ["Packages considered: None named"]);
  const book = declineRunbook([{ who: "Planner", reason: "A data extract, not a routine change.", needed: [] }], mPackageRunbookLines(fromCandidates));
  const lines = book.split("\n");
  assert.equal(lines[0], "# No code change proposed");
  assert.ok(lines.indexOf("Packages considered: Sample Appointments (not owned), Sample Billing (not owned)") < lines.indexOf("## Why"));
});

test("no package list: each routine shows its folder; a routine at the root says so", () => {
  const p = summarizePackages(
    base({
      units: [
        unit("ZZSA1", "Sample Appointments", "Sample Appointments", ["ZZX"], "folder"),
        { name: "ZZX", path: "ZZX.m", package: "ZZ", packageSource: "prefix", callees: [] },
      ],
      owned: { packages: ["Sample Appointments"], prefixes: [] },
      planPaths: [path("Sample Appointments", "ZZSA1")],
    }),
  );
  assert.deepEqual(p.touched.items, [{ name: null, folder: "Sample Appointments", owned: true }]);
  assert.deepEqual(p.callsInto.items, [{ name: null, folder: null, owned: false }]);
  assert.deepEqual(mPackageRunbookLines(p), [
    "Packages touched: No package (by folder): Sample Appointments (owned by this project)",
    "Calls into: No package (by folder): repository root (not owned)",
  ]);
});

test("a new routine the index does not hold is placed by the package list's prefixes", () => {
  const p = summarizePackages(
    base({
      packageList: [{ name: "Sample Appointments", folder: "Sample Appointments", prefixes: ["ZZSA"], excludedPrefixes: [], fileNumbers: [] }],
      planPaths: ["Packages/Elsewhere/Routines/ZZSANEW.m"],
    }),
  );
  assert.deepEqual(p.touched.items, [{ name: "Sample Appointments", folder: null, owned: false }]);
});

test("no index: nothing is said but that", () => {
  const p = summarizePackages(base({ indexAvailable: false, planPaths: [path("A", "ZZA")] }));
  assert.equal(p.status, "no_index");
  assert.deepEqual(mPackageRunbookLines(p), []);
  assert.match(describeFailure("m_packages_unknown").sentence, /routine index is not available/);
});

test("long lists are capped with a count", () => {
  const units = Array.from({ length: PACKAGES_SHOWN + 3 }, (_, i) => unit(`ZZP${i}`, `Sample ${i}`, `F${i}`));
  const p = summarizePackages(base({ units, planPaths: units.map((u) => u.path) }));
  assert.equal(p.touched.items.length, PACKAGES_SHOWN);
  assert.equal(p.touched.more, 3);
  assert.match(packagesLine("Packages touched", p.touched), /, and 3 more$/);
});

test("non-routine files are not packages; callee keys read both shapes", () => {
  const p = summarizePackages(base({ planPaths: ["README.md"] }));
  assert.deepEqual(p.touched.items, []);
  assert.equal(calleeRoutine("m:entry:EN^ZZSA1"), "ZZSA1");
  assert.equal(calleeRoutine("m:routine:%ZZU"), "%ZZU");
  assert.equal(calleeRoutine("m:global:^ZZ"), null);
});

test("the runbook carries the lines under its title, and is unchanged without them", () => {
  const md = "# Runbook\n\nText.\n\n## Steps\n1. x";
  assert.equal(withPackagesAtTop(md, []), md);
  const out = withPackagesAtTop(md, ["Packages touched: A (not owned)", "Calls into: B (not owned)"]);
  assert.equal(out.split("\n").slice(0, 4).join("\n"), "# Runbook\n\nPackages touched: A (not owned)\nCalls into: B (not owned)");
  assert.equal(withPackagesAtTop("No title.", ["Packages touched: A (not owned)"]), "Packages touched: A (not owned)\n\nNo title.");
});

test("no wording claims the change is compliant, correct or safe", () => {
  const text = [describeFailure("m_packages_unknown"), describeFailure("m_package_outside_plan")]
    .map((c) => `${c.sentence} ${c.action}`)
    .join(" ");
  assert.doesNotMatch(text, /\b(compliant|correct|safe)\b/i);
});
