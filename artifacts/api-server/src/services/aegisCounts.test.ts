import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countFindings,
  gateSummary,
  normalizeAegisScan,
  orderFindings,
  originLabel,
  scanAgainRefusal,
} from "../../../../shared/types/aegisCounts.js";
import type { AegisFinding, AegisScanResult } from "../../../../shared/types/aegisResult.js";
import { carryForwardFindings, parseFileScan, runAegisScan, type PerFileScan } from "./aegisService.js";
import { computeFileDiff } from "./diffService.js";
import { describeFailure } from "./failureCopy.js";

/**
 * SEC-1: informational notes are not findings, findings are counted as new or
 * already in the file, and the gate decision does not move.
 */

let n = 0;
const f = (severity: AegisFinding["severity"], origin?: AegisFinding["origin"], filePath = "a.ts"): AegisFinding => ({
  id: `aegis-${++n}`,
  severity,
  owasp: "A03:Injection",
  filePath,
  title: `t${n}`,
  detail: "d",
  remediation: "r",
  ...(origin ? { origin } : {}),
});

function scan(findings: AegisFinding[], extra: Partial<AegisScanResult> = {}): AegisScanResult {
  const crit = findings.filter((x) => x.severity === "critical").length;
  const high = findings.filter((x) => x.severity === "high").length;
  return {
    summary: "",
    findings,
    criticalCount: crit,
    highCount: high,
    mediumCount: findings.filter((x) => x.severity === "medium").length,
    lowCount: findings.filter((x) => x.severity === "low").length,
    gateDecision: crit + high > 0 ? "blocked" : "approved",
    gateReason: "stored",
    scannedFiles: ["a.ts"],
    unscannedFiles: [],
    filesTotal: 1,
    filesScanned: 1,
    generatedAt: "2026-12-01T00:00:00Z",
    ...extra,
  };
}

// ---------------------------------------------------------------- parser

test("the parser moves info to observations, whatever the prompt offered", () => {
  const raw = JSON.stringify({
    summary: "s",
    findings: [
      { severity: "info", title: "Uses a CSS variable", detail: "fine", lineRef: "L3" },
      { severity: "high", owasp: "A03:Injection", title: "SQL built by concatenation", lineRef: 12 },
    ],
    observations: [{ title: "Style only", detail: "x", lineRef: 4 }],
  });
  const p = parseFileScan(raw, "src/x.ts");
  assert.deepEqual(p.findings.map((x) => x.severity), ["high"]);
  assert.equal(p.findings[0].lineRef, "L12", "a numeric lineRef is kept in the stored string form");
  assert.deepEqual(
    p.observations?.map((o) => [o.title, o.filePath, o.lineRef]),
    [["Uses a CSS variable", "src/x.ts", "L3"], ["Style only", "src/x.ts", "L4"]],
  );
  // The baseline keeps the original shape of an info note to store as before.
  assert.deepEqual(p.infoNotes?.map((x) => [x.severity, x.title]), [["info", "Uses a CSS variable"]]);
});

test("a malformed observations list does not cost the file its scan", () => {
  const p = parseFileScan(JSON.stringify({ summary: "s", findings: [], observations: "nope" }), "a.ts");
  assert.deepEqual(p.observations, []);
});

test("an old stored scan is read the same way: info becomes an observation and stops counting", () => {
  // Run 48's shape: a clean stylesheet with two informational notes.
  const old = scan([f("info"), f("info")], { gateReason: "2 finding(s) across 1 file(s), none critical/high." });
  const read = normalizeAegisScan(old);
  assert.equal(read.findings.length, 0);
  assert.equal(read.observations?.length, 2);
  assert.equal(read.gateReason, "Approved: no new findings.");
  assert.equal(read.gateDecision, "approved");
  // Idempotent, and the stored object is not touched.
  assert.deepEqual(normalizeAegisScan(read), read);
  assert.equal(old.findings.length, 2);
});

test("counts exclude observations and split new from already in the file", () => {
  const c = countFindings([f("info"), f("high", "introduced"), f("low", "unknown"), f("medium", "existing"), f("low")]);
  assert.deepEqual(c.new, { critical: 0, high: 1, medium: 0, low: 1, total: 2 });
  assert.deepEqual(c.existing, { critical: 0, high: 0, medium: 1, low: 0, total: 1 });
  assert.deepEqual(c.unlabelled, { critical: 0, high: 0, medium: 0, low: 1, total: 1 });
});

// ---------------------------------------------------------------- wording

test("wording for each combination", () => {
  const cases: Array<[AegisScanResult, string]> = [
    [scan([]), "Approved: no new findings."],
    [scan([f("medium", "existing"), f("low", "existing")]), "Approved: no new findings. 2 already in the file."],
    [scan([f("low", "introduced")]), "Approved: 1 new finding, none critical or high."],
    [scan([f("low", "unknown"), f("medium", "introduced"), f("low", "existing")]), "Approved: 2 new findings, none critical or high. 1 already in the file."],
    [scan([f("high", "introduced")]), "Blocked: 1 new high finding."],
    [scan([f("high", "unknown")]), "Blocked: 1 new high finding."],
    [scan([f("critical", "introduced"), f("high", "introduced"), f("high", "introduced")]), "Blocked: 1 new critical and 2 new high findings."],
    [scan([f("high", "introduced"), f("low", "existing"), f("medium", "existing")]), "Blocked: 1 new high finding. 2 already in the file."],
    [scan([f("high", "existing")]), "Blocked by a high finding that was already in this file."],
    [scan([f("critical", "existing")]), "Blocked by a critical finding that was already in this file."],
    [scan([f("high", "existing", "a.ts"), f("high", "existing", "b.ts")]), "Blocked by 2 high findings that were already in these files."],
    [scan([f("critical", "existing"), f("high", "existing")]), "Blocked by 2 findings, 1 critical and 1 high, that were already in this file."],
    [scan([f("low", "introduced")], { partialFiles: [{ filePath: "a.ts", unsentRanges: [[1, 9]] }] }), "Approved: 1 new finding, none critical or high. 1 file partly scanned."],
    // Scans from before SEC-1 carry no origin and are not called new.
    [scan([f("medium"), f("low")]), "Approved: 2 findings, none critical or high."],
    [scan([f("high")]), "Blocked: 1 high finding."],
  ];
  for (const [s, want] of cases) assert.equal(gateSummary(s), want);
});

test("a status description stays inside GitHub's 140 characters in the long cases", () => {
  const s = scan(
    [f("critical", "introduced"), f("high", "introduced"), f("medium", "existing", "b.ts"), f("low", "existing", "c.ts")],
    { partialFiles: [{ filePath: "a.ts", unsentRanges: [[1, 2]] }, { filePath: "b.ts", unsentRanges: [[1, 2]] }] },
  );
  assert.ok(gateSummary(s).length <= 140, gateSummary(s));
});

test("a scan blocked by an unscanned file keeps its stored reason", () => {
  const s = scan([], { gateDecision: "blocked", unscannedFiles: ["a.ts"], gateReason: "Could not scan 1 of 1 file(s): a.ts. Gate blocked (fail-closed)." });
  assert.equal(normalizeAegisScan(s).gateReason, s.gateReason);
});

test("labels in words, new findings listed first", () => {
  assert.equal(originLabel("introduced"), "New");
  assert.equal(originLabel("existing"), "Already in the file");
  assert.equal(originLabel("unknown"), "Location not given");
  assert.equal(originLabel(undefined), null);
  const list = [f("critical", "existing"), f("low", "introduced"), f("high", "unknown"), f("medium")];
  assert.deepEqual(orderFindings(list).map((x) => [x.severity, x.origin ?? "-"]), [
    ["high", "unknown"],
    ["low", "introduced"],
    ["medium", "-"],
    ["critical", "existing"],
  ]);
});

// ---------------------------------------------------------------- gate unchanged

/** The gate exactly as it was decided before SEC-1, for comparison. */
function gateBefore(findings: Array<{ severity: string }>, unscanned: number): "approved" | "blocked" {
  const severe = findings.filter((x) => x.severity === "critical" || x.severity === "high").length;
  return unscanned > 0 || severe > 0 ? "blocked" : "approved";
}

const LONG = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
const AFTER = LONG.replace("line 100\n", "line 100 changed\n");
const DIFF = computeFileDiff(LONG, AFTER).hunks;
const file = { filePath: "a.ts", code: AFTER, op: "edit" as const, diff: DIFF };
const base = { itemTitle: "t", itemType: "task", acceptanceCriteria: [] as string[] };
const reply = (findings: Array<{ severity: AegisFinding["severity"]; lineRef?: string }>): PerFileScan => ({
  filePath: "a.ts",
  summary: "",
  findings: findings.map((x, i) => ({ ...x, owasp: "A03:Injection", filePath: "a.ts", title: `t${i}`, detail: "", remediation: "" })),
});

test("the gate decision is identical on fixtures, including when the only high finding was already there", async () => {
  const fixtures: Array<Array<{ severity: AegisFinding["severity"]; lineRef?: string }>> = [
    [],
    [{ severity: "low", lineRef: "L100" }],
    [{ severity: "high", lineRef: "L100" }],
    [{ severity: "high", lineRef: "L20" }], // already in the file, far from the change
    [{ severity: "critical" }], // no location
    [{ severity: "medium", lineRef: "L101" }, { severity: "high", lineRef: "L180" }],
  ];
  for (const fx of fixtures) {
    const s = await runAegisScan({ ...base, files: [file] }, {}, { scanFile: async () => reply(fx) });
    assert.equal(s.gateDecision, gateBefore(fx, 0), JSON.stringify(fx));
  }
  const onlyExisting = await runAegisScan({ ...base, files: [file] }, {}, { scanFile: async () => reply([{ severity: "high", lineRef: "L20" }]) });
  assert.equal(onlyExisting.findings[0].origin, "existing");
  assert.equal(onlyExisting.gateDecision, "blocked");
  assert.equal(onlyExisting.gateReason, "Blocked by a high finding that was already in this file.");
});

test("the server labels findings from the stored diff; the model's lineRef is only an input", async () => {
  const s = await runAegisScan({ ...base, files: [file] }, {}, {
    scanFile: async () =>
      reply([
        { severity: "medium", lineRef: "L100" },
        { severity: "medium", lineRef: "L103" },
        { severity: "medium", lineRef: "L104" },
        { severity: "medium" },
        { severity: "medium", lineRef: "L999" },
      ]),
  });
  assert.deepEqual(s.findings.map((x) => [x.origin, x.line ?? null, x.lineRef ?? null]), [
    ["introduced", 100, "L100"],
    ["introduced", 103, "L103"],
    ["existing", 104, "L104"],
    ["unknown", null, null],
    ["unknown", null, null],
  ]);
});

test("a scan's findings never include info, and observations are kept apart", async () => {
  const s = await runAegisScan({ ...base, files: [file] }, {}, {
    scanFile: async () => ({ ...reply([]), observations: [{ filePath: "a.ts", title: "o", detail: "" }] }),
  });
  assert.equal(s.findings.length, 0);
  assert.equal(s.observations?.length, 1);
  assert.equal(s.gateReason, "Approved: no new findings.");
});

test("a partly scanned file counts as scanned for the gate", async () => {
  const big = Array.from({ length: 3000 }, (_, i) => `export const v${i} = ${i};`).join("\n");
  const s = await runAegisScan(
    { ...base, files: [{ filePath: "big.ts", code: big, op: "create" }] },
    {},
    { scanFile: async () => ({ filePath: "big.ts", summary: "", findings: [] }) },
  );
  assert.equal(s.gateDecision, "approved");
  assert.deepEqual(s.scannedFiles, ["big.ts"]);
  assert.equal(s.partialFiles?.length, 1);
});

test("an existing high finding near the top of a file over 16,000 characters still blocks", async () => {
  // 400 lines, about 26,000 characters numbered: region mode. The change is at
  // the bottom; the flaw is on line 5, where it was before the change.
  const lines = Array.from({ length: 400 }, (_, i) => `export const value${String(i + 1).padStart(3, "0")} = computeSomething(${i + 1}); // pad`);
  lines[4] = 'export const sql = "SELECT * FROM t WHERE id = " + req.query.id; // pad pad pad pad';
  const before = lines.join("\n") + "\n";
  const after = before.replace("computeSomething(390);", "computeSomething(390) + 1;");
  const big = { filePath: "big.ts", code: after, op: "edit" as const, diff: computeFileDiff(before, after).hunks };
  let sent = "";
  const s = await runAegisScan({ ...base, files: [big] }, {}, {
    scanFile: async (pf) => {
      sent = pf.prepared.text;
      assert.equal(pf.prepared.mode, "regions");
      // The scanner reports the flaw only if it was shown the line.
      const shown = /^\s*5 {3}export const sql/m.test(sent);
      return {
        filePath: "big.ts",
        summary: "",
        findings: shown
          ? [{ severity: "high", owasp: "A03:Injection", filePath: "big.ts", title: "SQL built from a query parameter", detail: "", remediation: "", lineRef: 5 as unknown as string }]
          : [],
      };
    },
  });
  assert.match(sent, /^\s*390 \+/m, "the change is sent");
  assert.equal(s.findings.length, 1, "the flaw at the top was shown and reported");
  assert.equal(s.findings[0].origin, "existing");
  assert.equal(s.gateDecision, "blocked");
  assert.equal(s.gateReason, "Blocked by a high finding that was already in this file.");
  assert.equal(s.partialFiles?.length ?? 0, 0);
});

// ---------------------------------------------------------------- scan again

test("scan again: a finding with a ticket keeps it, so no ticket is filed twice", () => {
  const prev: AegisFinding[] = [
    { ...f("high", "introduced"), line: 40, lineRef: "L40", plmTicketKey: "PAY-1", plmTicketUrl: "u1", pushedToBoard: true },
    { ...f("critical", "introduced"), title: "Hardcoded key", lineRef: "L7", plmTicketKey: "PAY-2", remediationRunId: 9 },
  ];
  const next: AegisFinding[] = [
    { ...f("high", "introduced"), title: "Reworded by the model", line: 42, lineRef: "L42" },
    { ...f("critical", "unknown"), title: "hardcoded key " },
    { ...f("high", "introduced"), line: 120, lineRef: "L120" },
  ];
  const out = carryForwardFindings(prev, next);
  assert.equal(out[0].plmTicketKey, "PAY-1", "same file and category, within 3 lines");
  assert.equal(out[0].pushedToBoard, true);
  assert.equal(out[1].plmTicketKey, "PAY-2", "no line on one side: matched by title");
  assert.equal(out[1].remediationRunId, 9);
  assert.equal(out[2].plmTicketKey, undefined, "a new finding gets its own ticket");
  // Each previous ticket is used once.
  const twice = carryForwardFindings(prev.slice(0, 1), [next[0], { ...next[0], id: "x" }]);
  assert.deepEqual(twice.map((x) => x.plmTicketKey ?? null), ["PAY-1", null]);
});

test("scan again: a different file or category never inherits a ticket", () => {
  const prev: AegisFinding[] = [{ ...f("high", "introduced"), line: 10, plmTicketKey: "PAY-1" }];
  assert.equal(carryForwardFindings(prev, [{ ...f("high", "introduced", "b.ts"), line: 10 }])[0].plmTicketKey, undefined);
  assert.equal(carryForwardFindings(prev, [{ ...f("high", "introduced"), owasp: "A07:Authentication Failures", line: 10 }])[0].plmTicketKey, undefined);
});

test("scan again: refused on a gate a critical or high finding blocks, and on an overridden one", () => {
  const blockedNew = scan([f("high", "introduced")]);
  const blockedOld = scan([f("critical", "existing")]);
  const legacy = scan([f("high")]);
  assert.equal(scanAgainRefusal({ securityGate: "blocked", securityScan: blockedNew }), "blocked");
  assert.equal(scanAgainRefusal({ securityGate: "blocked", securityScan: blockedOld }), "blocked");
  assert.equal(scanAgainRefusal({ securityGate: "blocked", securityScan: legacy }), "blocked");
  assert.equal(scanAgainRefusal({ securityGate: "approved", securityScan: blockedNew }), "overridden");
  // Offered: approved, partly scanned, and blocked only because a file could not be scanned.
  assert.equal(scanAgainRefusal({ securityGate: "approved", securityScan: scan([f("medium", "introduced")]) }), null);
  assert.equal(
    scanAgainRefusal({ securityGate: "approved", securityScan: scan([], { partialFiles: [{ filePath: "a.ts", unsentRanges: [[1, 9]] }] }) }),
    null,
  );
  assert.equal(
    scanAgainRefusal({ securityGate: "blocked", securityScan: scan([f("low", "introduced")], { gateDecision: "blocked", unscannedFiles: ["b.ts"] }) }),
    null,
  );
  // A high finding beside an unscanned file is still blocked by a finding.
  assert.equal(
    scanAgainRefusal({ securityGate: "blocked", securityScan: scan([f("high", "existing")], { unscannedFiles: ["b.ts"] }) }),
    "blocked",
  );
  assert.equal(scanAgainRefusal({ securityGate: null, securityScan: null }), null);
});

test("scan again: the refusals are worded through failureCopy, and name the way out", () => {
  const blocked = describeFailure("scan_again_blocked");
  assert.equal(blocked.code, "scan_again_blocked");
  assert.match(blocked.sentence, /cannot be scanned again/);
  assert.match(blocked.action, /override/);
  const overridden = describeFailure("scan_again_overridden");
  assert.equal(overridden.code, "scan_again_overridden");
  assert.match(overridden.sentence, /overridden/);
});
