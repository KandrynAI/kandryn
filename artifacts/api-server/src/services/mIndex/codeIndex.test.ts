import { test } from "node:test";
import assert from "node:assert/strict";
import { isPackageListPath, packageFor, parsePackageList, routineFolder } from "./packages.js";
import { DESCRIPTION_MAX, descriptionFromText, unitRecord } from "./unitRecord.js";
import { buildFinderIndex, findRoutines, labelReading, type FinderUnit } from "./finder.js";
import { readRoutine } from "./readRoutine.js";
import type { MRoutine } from "./types.js";

// Every sample below is written for this test. None is copied from any
// real repository.

const LIST = [
  "Package Name,Directory Name,Prefixes,File Numbers",
  "Garden Planner,Garden Planner,GP,9001",
  ",,GPZ,9001.1",
  ",,!GPX,",
  "Garden Extras,Garden Extras,GPX,",
  '"Tools, Misc",Tools,TL,9100',
].join("\n");

test("packages: the list is read with continuation rows, exclusions and quoted names", () => {
  const p = parsePackageList(LIST);
  assert.equal(p.length, 3);
  assert.deepEqual(p[0], {
    name: "Garden Planner",
    folder: "Garden Planner",
    prefixes: ["GP", "GPZ"],
    excludedPrefixes: ["GPX"],
    fileNumbers: ["9001", "9001.1"],
  });
  assert.equal(p[2].name, "Tools, Misc");
  assert.deepEqual(parsePackageList("no,header,here\nx,y,z"), []);
  assert.deepEqual(parsePackageList(42 as unknown as string), []);
  assert.ok(isPackageListPath("Packages.csv"));
  assert.ok(isPackageListPath("deep/packages.CSV"));
  assert.ok(!isPackageListPath("Packages.csv.bak"));
});

test("packages: list by folder, then by longest prefix, then folder, then name prefix", () => {
  const p = parsePackageList(LIST);
  assert.deepEqual(packageFor("Packages/Garden Planner/Routines/GPA1.m", "GPA1", p), { name: "Garden Planner", source: "packages_csv" });
  // No folder match: prefix. GPX is excluded from Garden Planner and belongs to Extras.
  assert.deepEqual(packageFor("src/GPXRUN.m", "GPXRUN", p), { name: "Garden Extras", source: "packages_csv" });
  assert.deepEqual(packageFor("src/GPRUN.m", "GPRUN", p), { name: "Garden Planner", source: "packages_csv" });
  // Without a list: the folder above Routines, else the parent folder.
  assert.deepEqual(packageFor("Packages/Other/Routines/ABC.m", "ABC", []), { name: "Other", source: "folder" });
  assert.deepEqual(packageFor("lib/ABC.m", "ABC", []), { name: "lib", source: "folder" });
  // At the root with no list: the name's first two characters.
  assert.deepEqual(packageFor("ABCD.m", "ABCD", []), { name: "AB", source: "prefix" });
  assert.deepEqual(packageFor("_ZZTOP.m", "%ZZTOP", []), { name: "ZZ", source: "prefix" });
  assert.equal(routineFolder("Routines/X.m"), null);
});

const ROUTINE = [
  "GPWATER ;garden/team - watering planner helpers ;2026",
  " ;;1.0;GARDEN PLANNER;**3**;Jan 01, 2026;Build 4",
  "NEXTDAY(BED) ; next watering day for a bed",
  " N D S D=$$NOW^TLDATE()",
  " D LOG^GPLOG(BED),SAVE",
  " S ^GPBED(BED,1)=D K ^TMPGP($J)",
  " Q D",
  "SAVE ; store",
  " S ^GPBED(BED,2)=1",
  " X ^GPCODE(1)",
  " Q",
].join("\n");

function routine(text = ROUTINE, file = "GPWATER.m"): MRoutine {
  const r = readRoutine(text, file);
  assert.equal(r.status, "m_routine");
  return r as MRoutine;
}

test("unit record: names, calls out, data, flags; one description line and no other text", () => {
  const rec = unitRecord(routine(), ROUTINE, "Packages/Garden Planner/Routines/GPWATER.m", { name: "Garden Planner", source: "packages_csv" });
  assert.equal(rec.name, "GPWATER");
  assert.equal(rec.description, "garden/team - watering planner helpers ;2026");
  assert.deepEqual(rec.entryPoints.map((e) => e[0]), ["GPWATER", "NEXTDAY", "SAVE"]);
  assert.deepEqual(rec.entryPoints[1], ["NEXTDAY", 3, ["BED"]]);
  // Only calls to other routines; the local DO SAVE is not kept.
  assert.deepEqual(rec.calls.map((c) => [c[0], c[2]]).sort(), [["m:entry:LOG^GPLOG", "d"], ["m:entry:NOW^TLDATE", "x"]]);
  assert.deepEqual(rec.calleeKeys, ["m:entry:LOG^GPLOG", "m:entry:NOW^TLDATE", "m:routine:GPLOG", "m:routine:TLDATE"]);
  assert.deepEqual(rec.dataRefs.find((d) => d[0] === "GPBED"), ["GPBED", "s", 2]);
  assert.equal(rec.unresolvedLines, 1);
  assert.equal(rec.lineCount, 11);
  // Comments reach the record, tied to their label; no code line does.
  assert.deepEqual(rec.labelComments, [["NEXTDAY", "next watering day for a bed"], ["SAVE", "store"]]);
  assert.equal(rec.headerComment, null);
  const stored = JSON.stringify(rec);
  for (const fragment of ["$$NOW", "K ^TMPGP", "GARDEN PLANNER;**3**", "LOG^GPLOG(BED)", "X ^GPCODE"]) {
    assert.ok(!stored.includes(fragment), fragment);
  }
});

test("unit record: the description is cut to 200 characters and cleaned", () => {
  const long = `LONGONE ;${"x".repeat(300)}\n Q`;
  assert.equal(descriptionFromText(long)!.length, DESCRIPTION_MAX);
  assert.equal(descriptionFromText("NOCOMMENT\n Q"), null);
  assert.equal(descriptionFromText("A ;  two\tspaced  \u0007words "), "two spaced words");
});

function unit(name: string, over: Partial<FinderUnit> = {}): FinderUnit {
  return {
    name,
    path: `r/${name}.m`,
    package: null,
    description: null,
    labels: [name],
    callees: [],
    doNotModify: false,
    compiled: false,
    testUnit: false,
    ...over,
  };
}

const UNITS: FinderUnit[] = [
  unit("GPWATER", { package: "Garden Planner", description: "watering planner helpers", labels: ["GPWATER", "NEXTDAY", "SAVE"], callees: ["GPLOG", "TLDATE"] }),
  unit("GPLOG", { package: "Garden Planner", description: "planner event log", labels: ["GPLOG", "LOG"] }),
  unit("GPSEED", { package: "Garden Planner", description: "seed catalog lookups", labels: ["GPSEED", "FIND"], callees: ["GPLOG"] }),
  unit("TLDATE", { package: "Tools", description: "date and time utilities", labels: ["TLDATE", "NOW", "FMTTIME"] }),
  unit("TLSTR", { package: "Tools", description: "string padding utilities", labels: ["TLSTR", "PADRIGHT"], doNotModify: true }),
  unit("TLGEN1", { package: "Tools", description: "generated report template", labels: ["TLGEN1"], compiled: true }),
  unit("ZZOTHER", { description: "unrelated", labels: ["ZZOTHER"] }),
];
const INDEX = buildFinderIndex(UNITS, [
  { name: "Garden Planner", prefixes: ["GP"] },
  { name: "Tools", prefixes: ["TL"] },
]);
const names = (text: string, n = 5) => findRoutines(text, INDEX, n).map((r) => r.name);

test("finder: a routine named in the text comes first, with the reason", () => {
  const found = findRoutines("Fix the rounding in GPSEED", INDEX, 5);
  assert.equal(found[0].name, "GPSEED");
  assert.deepEqual(found[0].reasons[0], { kind: "named", written: "GPSEED" });
});

test("finder: LABEL^ROUTINE written in the text", () => {
  const found = findRoutines("The call NOW^TLDATE returns the wrong hour", INDEX, 5);
  assert.equal(found[0].name, "TLDATE");
  assert.deepEqual(found[0].reasons[0], { kind: "named", written: "NOW^TLDATE" });
});

test("finder: a package named in the text lifts its matching routines", () => {
  const found = findRoutines("Garden planner: the event log loses entries", INDEX, 5);
  assert.equal(found[0].name, "GPLOG");
  assert.ok(found[0].reasons.some((r) => r.kind === "leading_package" && r.package === "Garden Planner" && r.rank === 1));
});

test("finder: description and label text match", () => {
  assert.equal(names("Seed catalog lookups are slow")[0], "GPSEED");
  // PADRIGHT reads as "pad" + "right".
  assert.deepEqual(labelReading("PADRIGHT", ["pad", "text", "right"]), ["pad", "right"]);
  assert.equal(labelReading("ACTION", ["active", "onward"]), null);
  assert.equal(names("Pad the text on the right")[0], "TLSTR");
});

test("finder: one step out to callers and callees of the best match", () => {
  const found = findRoutines("watering planner helpers break", INDEX, 10);
  assert.equal(found[0].name, "GPWATER");
  const callee = found.find((r) => r.name === "TLDATE");
  assert.ok(callee?.reasons.some((r) => r.kind === "called_by" && r.routine === "GPWATER"));
  const byLog = findRoutines("GPLOG", INDEX, 10);
  const caller = byLog.find((r) => r.name === "GPSEED");
  assert.ok(caller?.reasons.some((r) => r.kind === "calls" && r.routine === "GPLOG"));
});

test("finder: do-not-modify and compiled routines are flagged, never dropped", () => {
  const pad = findRoutines("TLSTR", INDEX, 3)[0];
  assert.equal(pad.name, "TLSTR");
  assert.equal(pad.doNotModify, true);
  const gen = findRoutines("TLGEN1", INDEX, 3)[0];
  assert.equal(gen.compiled, true);
});

test("finder: empty or hostile input gives nothing and never throws", () => {
  assert.deepEqual(findRoutines("", INDEX), []);
  assert.deepEqual(findRoutines(undefined as unknown as string, INDEX), []);
  assert.doesNotThrow(() => findRoutines("^".repeat(50_000), INDEX));
  assert.deepEqual(findRoutines("anything", buildFinderIndex([])), []);
});
