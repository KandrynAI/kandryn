import { test } from "node:test";
import assert from "node:assert/strict";
import { computeFileDiff } from "./diffService.js";
import {
  FILE_START_CHARS,
  INTRODUCED_DISTANCE,
  REGION_CONTEXT_LINES,
  SCAN_CHAR_BUDGET,
  labelFinding,
  parseLineRef,
  prepareScanFile,
} from "./aegisRegions.js";

/** A file of n numbered lines, "line 1" .. "line n". */
function file(n: number, edit: (i: number) => string = (i) => `line ${i}`): string {
  return Array.from({ length: n }, (_, k) => edit(k + 1)).join("\n") + "\n";
}

function edited(before: string, after: string, budget?: number) {
  return prepareScanFile(
    { filePath: "src/a.ts", op: "edit", content: after, diff: computeFileDiff(before, after).hunks },
    budget,
  );
}

test("the budget and distances are the ones the brief names", () => {
  assert.equal(SCAN_CHAR_BUDGET, 16_000);
  assert.equal(REGION_CONTEXT_LINES, 40);
  assert.equal(INTRODUCED_DISTANCE, 3);
});

test("a short edited file is sent whole, numbered, with the change marked", () => {
  const before = file(5);
  const after = file(5, (i) => (i === 3 ? "line 3 changed" : `line ${i}`));
  const p = edited(before, after);
  assert.equal(p.mode, "whole");
  assert.equal(p.partial, null);
  assert.deepEqual(p.text.split("\n"), [
    "1   line 1",
    "2   line 2",
    "  - line 3",
    "3 + line 3 changed",
    "4   line 4",
    "5   line 5",
  ]);
  assert.deepEqual([...p.addedLines], [3]);
});

test("a created file is sent whole, every line marked added", () => {
  const p = prepareScanFile({ filePath: "src/new.ts", op: "create", content: "a\nb\n", diff: null });
  assert.equal(p.mode, "whole");
  assert.equal(p.text, "1 + a\n2 + b");
  assert.equal(labelFinding(p, 2), "introduced");
});

// 300 lines of 60 characters: about 19,500 characters numbered, over the budget.
const LONG = file(300, (i) => `const value${String(i).padStart(3, "0")} = computeSomethingReasonablyLong(${i}); // pad`);

test("one hunk: the change with 40 lines either side, line numbers intact", () => {
  const after = LONG.replace("computeSomethingReasonablyLong(150)", "computeSomethingElse(150)");
  const p = edited(LONG, after);
  assert.equal(p.mode, "regions");
  assert.equal(p.regions.length, 1);
  assert.equal(p.regions[0].start, 110);
  assert.equal(p.regions[0].end, 190);
  // The region, numbered 110 to 190, after the file's start (its own part).
  const parts = p.text.split("\n...\n");
  const region = parts[parts.length - 1].split("\n").filter((l) => /^\s*\d+ /.test(l));
  assert.equal(region.length, 81);
  assert.match(region[0], /^110 {3}const value110/);
  assert.match(p.text, /^150 \+ const value150 = computeSomethingElse/m);
  assert.match(p.text, /^ {4}- const value150 = computeSomethingReasonablyLong\(150\)/m);
  assert.equal(p.partial, null);
});

test("several hunks far apart stay separate regions; overlapping ones merge", () => {
  const far = LONG.replace("(20);", "(20) + 1;").replace("(250);", "(250) + 1;");
  const p = edited(LONG, far);
  assert.deepEqual(p.regions.map((r) => [r.start, r.end]), [[1, 60], [210, 290]]);
  assert.match(p.text, /\n\.\.\.\n/);

  const near = LONG.replace("(100);", "(100) + 1;").replace("(150);", "(150) + 1;");
  const q = edited(LONG, near);
  assert.deepEqual(q.regions.map((r) => [r.start, r.end]), [[60, 190]]);
});

test("a long file that does not fit: whole regions only, largest change first, the rest reported", () => {
  // Three changes far apart; the middle one is the largest (three lines).
  const after = LONG
    .replace("(20);", "(20) + 1;")
    .replace("(150);", "(150) + 1;")
    .replace("(151);", "(151) + 1;")
    .replace("(152);", "(152) + 1;")
    .replace("(280);", "(280) + 1;");
  // Room for one region of ~85 lines (about 6,000 characters), not two.
  const p = edited(LONG, after, 7_000);
  assert.equal(p.mode, "regions");
  assert.deepEqual(p.regions.map((r) => [r.start, r.end, r.size]), [[1, 60, 2], [110, 192, 6], [240, 300, 2]]);
  // The largest change went in whole; the other two were not cut, only left out.
  assert.ok(p.sentLines.has(110) && p.sentLines.has(192));
  assert.ok(!p.sentLines.has(60) && !p.sentLines.has(240));
  // The budget left over went to the file's start, as far as it reached.
  const startSent = Math.max(...[...p.sentLines].filter((k) => k < 110));
  assert.ok(startSent > 1 && startSent < 60, String(startSent));
  for (let k = 1; k <= startSent; k++) assert.ok(p.sentLines.has(k), `line ${k}`);
  // Unsent: the rest of the file's start (through the region's first line), and the last region.
  assert.ok(LONG.slice(0, FILE_START_CHARS).split("\n").length >= 110);
  assert.deepEqual(p.partial, { filePath: "src/a.ts", unsentRanges: [[startSent + 1, 109], [240, 300]] });
  assert.ok(p.text.length <= 7_000);
});

test("a region larger than the whole budget sends its first lines and reports the rest", () => {
  const big = file(2_000, (i) => `export const created${i} = ${i};`);
  const p = prepareScanFile({ filePath: "src/big.ts", op: "create", content: big, diff: null });
  assert.equal(p.mode, "regions");
  assert.ok(p.text.length <= SCAN_CHAR_BUDGET);
  const last = Math.max(...p.sentLines);
  assert.deepEqual(p.partial, { filePath: "src/big.ts", unsentRanges: [[last + 1, 2_000]] });
  assert.equal(labelFinding(p, last), "introduced");
  assert.equal(labelFinding(p, last + 1), "unknown");
});

test("before SEC-1 a change near the bottom of a long file was never read; now it is", () => {
  const after = LONG.replace("(295);", "(295) + userInput;");
  // What the scanner used to be sent: the first 8,000 characters.
  assert.ok(!after.slice(0, 8000).includes("userInput"));
  const p = edited(LONG, after);
  assert.match(p.text, /^295 \+ .*userInput/m);
});

test("region mode adds the file's start in the budget left: what the scanner read before SEC-1", () => {
  const after = LONG.replace("(295);", "(295) + userInput;");
  const p = edited(LONG, after);
  assert.equal(p.mode, "regions");
  // The lines that start inside the first 8,000 characters the old scan read.
  const oldStart = LONG.slice(0, FILE_START_CHARS).split("\n").length;
  for (let k = 1; k <= oldStart; k++) assert.ok(p.sentLines.has(k), `line ${k}`);
  assert.ok(!p.sentLines.has(oldStart + 1));
  // Numbered like the rest, and separated from the region by its own marker.
  const parts = p.text.split("\n...\n");
  assert.equal(parts.length, 2);
  assert.match(parts[0], /^ {2}1 {3}const value001/);
  assert.match(parts[1], /^255 {3}const value255/);
  assert.ok(p.text.length <= SCAN_CHAR_BUDGET);
  // Nothing was left out: the start is fully sent, and so is the region.
  assert.equal(p.partial, null);
  // A finding there is away from the change: already in the file.
  assert.equal(labelFinding(p, 5), "existing");
  assert.equal(labelFinding(p, 295), "introduced");
});

test("when the regions leave less room than the file's start, what fits is sent and the rest reported", () => {
  const after = LONG.replace("(295);", "(295) + userInput;");
  // The region is about 3,200 characters; 5,000 leaves room for part of the start only.
  const p = edited(LONG, after, 5_000);
  assert.ok(p.text.length <= 5_000);
  assert.ok(p.sentLines.has(1) && p.sentLines.has(295));
  const startSent = Math.max(...[...p.sentLines].filter((k) => k < 255));
  const oldStart = LONG.slice(0, FILE_START_CHARS).split("\n").length;
  assert.ok(startSent < oldStart);
  assert.deepEqual(p.partial, { filePath: "src/a.ts", unsentRanges: [[startSent + 1, oldStart]] });
  assert.equal(labelFinding(p, startSent), "existing");
  assert.equal(labelFinding(p, startSent + 1), "unknown");
});

test("the file's start never repeats a line a region already sent", () => {
  const after = LONG.replace("(10);", "(10) + 1;").replace("(295);", "(295) + 1;");
  const p = edited(LONG, after);
  const numbers = p.text
    .split("\n")
    .map((l) => /^\s*(\d+) /.exec(l)?.[1])
    .filter((x): x is string => x != null);
  assert.equal(new Set(numbers).size, numbers.length);
  assert.equal(labelFinding(p, 10), "introduced");
});

test("labels: added, modified, 3 away, 4 away, another hunk, outside every hunk", () => {
  const after = LONG
    .replace("(100);", "(100) + 1;")
    .replace("(250);", "(250) + 1;")
    .replace("value101 = computeSomethingReasonablyLong(101); // pad", "value101 = computeSomethingReasonablyLong(101); // pad\nconst inserted = 1;");
  const p = edited(LONG, after);
  // 100 modified, 102 added (the insert), 251 modified (shifted by the insert).
  assert.equal(labelFinding(p, 100), "introduced", "modified line");
  assert.equal(labelFinding(p, 102), "introduced", "added line");
  assert.equal(labelFinding(p, 105), "introduced", "3 lines from an added line");
  assert.equal(labelFinding(p, 106), "existing", "4 lines from an added line");
  assert.equal(labelFinding(p, 97), "introduced", "3 lines before a change");
  assert.equal(labelFinding(p, 96), "existing", "4 lines before a change");
  assert.equal(labelFinding(p, 230), "existing", "inside the other hunk, away from its change");
  assert.equal(labelFinding(p, 180), "unknown", "outside every hunk is not sent here, so it cannot be placed");
});

test("labels in a whole file: outside every hunk is already there", () => {
  const before = file(120);
  const after = file(120, (i) => (i === 10 ? "changed" : `line ${i}`));
  const p = edited(before, after);
  assert.equal(p.mode, "whole");
  assert.equal(labelFinding(p, 10), "introduced");
  assert.equal(labelFinding(p, 100), "existing");
});

test("a deletion counts as a change where it sat", () => {
  const before = file(20);
  const after = file(20).replace("line 10\n", "");
  const p = edited(before, after);
  assert.match(p.text, /^ {3}- line 10$/m);
  assert.equal(labelFinding(p, 10), "introduced", "the line now where the removed one was");
  assert.equal(labelFinding(p, 15), "existing");
});

test("a missing or unusable lineRef has no location; one outside what was sent has none either", () => {
  const p = edited(file(10), file(10, (i) => (i === 2 ? "x" : `line ${i}`)));
  assert.equal(labelFinding(p, null), "unknown");
  assert.equal(labelFinding(p, 11), "unknown");
  for (const raw of [undefined, null, "", "near the top", "src/a.ts:L4", "L0", -3, 2.5, "4 or 5"]) {
    assert.equal(parseLineRef(raw), null, String(raw));
  }
  assert.equal(parseLineRef(42), 42);
  assert.equal(parseLineRef("42"), 42);
  assert.equal(parseLineRef("L42"), 42);
  assert.equal(parseLineRef("L42-L45"), 42);
});

test("an edit with no stored diff is sent and every placed finding counts as introduced", () => {
  const p = prepareScanFile({ filePath: "a.ts", op: "edit", content: "a\nb\n", diff: null });
  assert.equal(p.hasDiff, false);
  assert.equal(p.text, "1   a\n2   b");
  assert.equal(labelFinding(p, 2), "introduced");
  assert.equal(labelFinding(p, 3), "unknown");
});
