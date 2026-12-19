/**
 * Tests for the M standards checker. Every sample below was written for this
 * file; none is copied from VistA, the VA standard or the VA checker.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRoutine, CLEAN_SUMMARY, ORIGIN_EXISTING, ORIGIN_NEW, type MCheckResult } from "./checkRoutine.js";
import { DETECTORS } from "./detectors.js";
import { M_RULES } from "./rules.js";

const L1 = "ZZT ;ACME/QA - sample checks ;Jan 02, 2026";
const L2 = " ;;1.0;ZZ SAMPLE;**1,2**;Jan 02, 2026;Build 5";

function check(body: string[], opts: { head?: string[]; file?: string; before?: string } = {}): MCheckResult {
  const head = opts.head ?? [L1, L2];
  return checkRoutine({ text: [...head, ...body].join("\n") + "\n", fileName: opts.file ?? "ZZT.m", beforeText: opts.before });
}

const ids = (r: MCheckResult) => r.findings.map((f) => f.ruleId);

function trips(rule: string, r: MCheckResult) {
  assert.ok(ids(r).includes(rule), `expected ${rule}, got ${JSON.stringify(ids(r))}`);
}
function clear(rule: string, r: MCheckResult) {
  assert.ok(!ids(r).includes(rule), `did not expect ${rule}, got ${JSON.stringify(ids(r))}`);
}

// One sample that trips each rule and one near miss that does not.
// [rule, tripping body, near-miss body, options]
type Case = [string, string[], string[], { head?: string[]; file?: string }?, { head?: string[]; file?: string }?];

const CASES: Case[] = [
  ["line1_form", [], [], { head: ["ZZT(A) ;ACME/QA - sample checks ;Jan 02, 2026", L2] }],
  ["line1_name_file", [], [], { file: "ZZU.m" }],
  ["line2_form", [], [], { head: [L1, " ;version only"] }],
  ["line2_patch_list", [], [], { head: [L1, " ;;1.0;ZZ SAMPLE;1,2;Jan 02, 2026;Build 5"] }, { head: [L1, " ;;1.0;ZZ SAMPLE;;Jan 02, 2026"] }],
  ["line_too_long", [" ;" + "x".repeat(244)], [" ;" + "x".repeat(243)]],
  ["line_bad_character", ["\tS X=1"], [" S X=1"]],
  ["trailing_blank", [" S X=1 "], [" S X=1"]],
  ["empty_line", [" "], [" ;"]],
  ["label_invalid", ["1A S X=1"], ["A1 S X=1"]],
  ["label_too_long", ["ABCDEFGHIJKLMNOPQ ;"], ["ABCDEFGHIJKLMNOP ;"]],
  ["label_duplicate", ["EN ;", " Q", "EN ;", " Q"], ["EN ;", " Q", "EN2 ;", " Q"]],
  ["label_offset", [" D EN+2"], [" W $T(EN+2)", " D EN"]],
  ["lowercase_command", [" s X=1"], [" S x=1"]],
  ["kill_argumentless", [" K"], [" K X"]],
  ["kill_exclusive", [" K (X,Y)"], [" K X,Y"]],
  ["new_argumentless", [" N"], [" N X"]],
  ["new_exclusive", [" N (X)"], [" N X,Y"]],
  ["kill_whole_global", [" K ^ZZTMP"], [" K ^ZZTMP(1)"]],
  ["vendor_function", [" S X=$ZH"], [" S X=$H"]],
  ["vendor_command", [" ZW X"], [" W X"]],
  ["view_command", [" V 0"], [" S V=0"]],
  ["break_command", [" B"], [" S B=1"]],
  ["open_command", [" O DEV"], [" S O=1"]],
  ["close_command", [" C DEV"], [" S C=1"]],
  ["halt_command", [" H"], [" H 5"]],
  ["job_command", [" J EN^ZZT"], [" D EN^ZZT"]],
  ["read_no_timeout", [" R X"], [" R X:DTIME", ' R !,"Name: ",Y:30']],
  ["lock_no_timeout", [" L +^ZZ(1)"], [" L +^ZZ(1):5", " L -^ZZ(1)"]],
  ["lock_not_incremental", [" L ^ZZ(1):5"], [" L +^ZZ(1):5", " L -^ZZ(1)"]],
  ["extended_reference", [' S X=^["ZZ"]ZZG(1)'], [" S X=^ZZG(1)"]],
  ["set_percent_global", [" S ^%ZZ(1)=1"], [" S X=^%ZZ(1)"]],
  ["unbalanced_parentheses", [" S X=$P(Y,U"], [" S X=$P(Y,U)"]],
  ["unbalanced_quotes", [' W "abc'], [' W "a""b"']],
  ["dot_depth_jump", [" I X D", " .. S Y=1"], [" I X D", " . S Y=1"]],
  ["address_literal", [' S IP="10.1.2.3"'], [' S V="1.2.3"', ' S V="300.1.2.3"']],
];

for (const [rule, bad, good, badOpts, goodOpts] of CASES) {
  test(`${rule}: trips on its sample and not on the near miss`, () => {
    trips(rule, check(bad, badOpts));
    clear(rule, check(good, goodOpts));
  });
}

test("routine_size and routine_code_size: totals over the limits trip, comments count only toward the total", () => {
  const comments = Array.from({ length: 220 }, () => " ;" + "c".repeat(98)); // about 22,000 characters, all comment
  const r = check(comments);
  trips("routine_size", r);
  clear("routine_code_size", r);

  const code = Array.from({ length: 160 }, (_, i) => ` S X${i}=` + "1".repeat(95)); // over 15,000 of code
  trips("routine_code_size", check(code));

  const small = Array.from({ length: 150 }, () => " ;" + "c".repeat(98)); // about 15,000, under both limits
  const s = check(small);
  clear("routine_size", s);
  clear("routine_code_size", s);
});

test("line2_build_changed: a changed build piece trips, an unchanged one does not", () => {
  const before = [L1, L2, " S X=1"].join("\n");
  trips("line2_build_changed", check([" S X=1"], { head: [L1, L2.replace("Build 5", "Build 6")], before }));
  clear("line2_build_changed", check([" S X=2"], { before }));
  clear("line2_build_changed", check([" S X=1"], { head: [L1, L2.replace("Build 5", "Build 6")] }));
});

test("edit_protected_routine: an edit to a routine marked not to be edited is refused; no edit is not", () => {
  const head = [L1, L2, " ;Generated code: do not edit by hand."];
  const before = [...head, " S X=1"].join("\n");
  const r = check([" S X=2"], { head, before });
  trips("edit_protected_routine", r);
  const f = r.findings.find((x) => x.ruleId === "edit_protected_routine")!;
  assert.equal(f.severity, "refuse");
  assert.equal(f.line, 4);
  assert.equal(f.origin, ORIGIN_NEW);
  clear("edit_protected_routine", check([" S X=1"], { head, before }));
  clear("edit_protected_routine", check([" S X=2"], { before: [L1, L2, " S X=1"].join("\n") }));
});

test("with before text, findings are marked new in this change or already in the file", () => {
  const before = [L1, L2, "EN ;", " R X", " S Y=1 ", " Q"].join("\n");
  const r = check(["EN ;", " R X", " S Y=1 ", " R Z", " K", " Q"], { before });
  const by = (rule: string) => r.findings.filter((f) => f.ruleId === rule).map((f) => `${f.line}:${f.origin}`);
  assert.deepEqual(by("read_no_timeout"), [`4:${ORIGIN_EXISTING}`, `6:${ORIGIN_NEW}`]);
  assert.deepEqual(by("trailing_blank"), [`5:${ORIGIN_EXISTING}`]);
  assert.deepEqual(by("kill_argumentless"), [`7:${ORIGIN_NEW}`]);
  assert.equal(r.counts.new, 2);
  assert.equal(r.counts.existing, 2);
});

test("a repeated line matches each before line once", () => {
  const before = [L1, L2, " R X"].join("\n");
  const r = check([" R X", " R X"], { before });
  assert.deepEqual(r.findings.map((f) => f.origin), [ORIGIN_EXISTING, ORIGIN_NEW]);
});

test("without before text, origin is null", () => {
  const r = check([" R X"]);
  assert.equal(r.findings[0].origin, null);
});

test("each finding carries its line, rule, description, section, reference and severity", () => {
  const f = check([" R X"]).findings[0];
  assert.deepEqual(f, {
    line: 3,
    ruleId: "read_no_timeout",
    description: "READ waits for input with no timeout.",
    section: "2.4",
    reference: 33,
    severity: "standard",
    origin: null,
  });
});

test("a clean routine reads as no problems found by these checks, never as compliant", () => {
  const r = check(["EN ;", " N X", " S X=1", " Q"]);
  assert.deepEqual(r.findings, []);
  assert.equal(r.summary, CLEAN_SUMMARY);
  assert.equal(r.summary, "No problems found by these text checks.");
  const bad = check([" R X", " K"]);
  assert.equal(bad.summary, "2 findings from these text checks: 2 standard.");
  for (const s of [r.summary, bad.summary, ...M_RULES.map((x) => x.description)]) assert.doesNotMatch(s, /complian/i);
});

test("the same input always gives the same output", () => {
  const body = ["EN ;", " R X", " s Y=1 ", " K", " L ^ZZ(1)", "EN ;", " Q"];
  const before = [L1, L2, "EN ;", " R X", " Q"].join("\n");
  const a = JSON.stringify(check(body, { before }));
  for (let i = 0; i < 5; i++) assert.equal(JSON.stringify(check(body, { before })), a);
});

test("findings are ordered by line, then by the rule list's order", () => {
  const r = check([" k ", " R X"]);
  const order = new Map(M_RULES.map((x, i) => [x.id, i]));
  for (let i = 1; i < r.findings.length; i++) {
    const a = r.findings[i - 1];
    const b = r.findings[i];
    assert.ok(a.line < b.line || (a.line === b.line && order.get(a.ruleId)! < order.get(b.ruleId)!));
  }
});

test("never throws on bad input", () => {
  const inputs: unknown[] = [
    undefined,
    null,
    {},
    { text: 42, fileName: null },
    { text: "", fileName: "" },
    { text: "\u0000\u0001\u0002", fileName: "X.m" },
    { text: "((((((\"", fileName: "X.m", beforeText: 7 },
    { text: "x".repeat(100_000), fileName: "X.m" },
  ];
  for (const input of inputs) {
    const r = checkRoutine(input as never);
    assert.ok(r.status === "checked" || r.status === "not_checked");
    assert.ok(Array.isArray(r.findings));
  }
});

test("the rule list and the detectors agree, ids are unique, and every severity is known", () => {
  const ruleIds = M_RULES.map((r) => r.id);
  assert.equal(new Set(ruleIds).size, ruleIds.length);
  assert.deepEqual([...ruleIds].sort(), Object.keys(DETECTORS).sort());
  for (const r of M_RULES) {
    assert.ok(["fatal", "standard", "warning", "refuse"].includes(r.severity), r.id);
    assert.ok(["line", "routine", "change"].includes(r.scope), r.id);
    assert.ok(r.description.length > 0 && r.description.length <= 160, r.id);
  }
});

test("every rule has a tripping sample in this file", () => {
  const covered = new Set([...CASES.map((c) => c[0]), "routine_size", "routine_code_size", "line2_build_changed", "edit_protected_routine", "global_direct_write"]);
  for (const r of M_RULES) assert.ok(covered.has(r.id), `no sample for ${r.id}`);
});

test("a rule can be added as data with a detector, and the engine reports it", () => {
  const extra = { id: "line_too_long", description: "Our own wording for a test.", section: null, reference: null, severity: "warning" as const, scope: "line" as const };
  const r = checkRoutine({ text: [L1, L2, " ;" + "x".repeat(300)].join("\n"), fileName: "ZZT.m" }, [extra]);
  assert.deepEqual(r.findings.map((f) => [f.line, f.description, f.severity]), [[3, "Our own wording for a test.", "warning"]]);
});

// M-4: the three checker choices, each with a near miss.
test("address_literal: never fires on a version number or on line 2, still fires on an address", () => {
  // Line 2's version piece written as four numbers.
  clear("address_literal", check([], { head: [L1, " ;;1.0.0.12;ZZ SAMPLE;**1**;Jan 02, 2026;Build 5"] }));
  // Version numbers in code, led by a version word or with a zero-led part.
  clear("address_literal", check([' S V="v1.2.3.4"', ' S X="VERSION 5.0.1.2"', ' W "ver: 1.0.0.12"', ' S V="2.0.1.05"']));
  // Near miss: the same shape on line 3 with no version word is an address.
  trips("address_literal", check([' S IP="192.168.10.4"']));
  trips("address_literal", check([' S SRV="10.0.0.1" ;the host']));
});

test("line1_form: the dash between author and description stays optional", () => {
  clear("line1_form", check([], { head: ["ZZT ;ACME/QA sample checks ;Jan 02, 2026", L2] }));
  clear("line1_form", check([], { head: [L1, L2] }));
  // Near miss: no date piece at all still trips.
  trips("line1_form", check([], { head: ["ZZT ;ACME/QA - sample checks", L2] }));
});

test("line2_patch_list: an empty patch list stays valid", () => {
  clear("line2_patch_list", check([], { head: [L1, " ;;1.0;ZZ SAMPLE;;Jan 02, 2026;Build 5"] }));
  // Near miss: a single asterisk pair missing still trips.
  trips("line2_patch_list", check([], { head: [L1, " ;;1.0;ZZ SAMPLE;*1*;Jan 02, 2026;Build 5"] }));
});

// M-3c: a new direct write to a global is an amber finding, never a refusal.
test("global_direct_write: a new SET or KILL of a global trips; job-keyed scratch storage, a read and an old line do not", () => {
  const before = [L1, L2, "EN ;", " S ^ZZOLD(1)=1", " Q"].join("\n");
  const body = (lines: string[]) => ["EN ;", " S ^ZZOLD(1)=1", ...lines, " Q"];
  for (const bad of [[" S ^ZZORD(\"STATUS\",5)=\"HELD\""], [" K ^ZZORD(5)"], [" S X=1,^ZZORD(1)=X"], [" M ^ZZORD(1)=Y"]]) {
    const r = check(body(bad), { before });
    trips("global_direct_write", r);
    const f = r.findings.find((x) => x.ruleId === "global_direct_write");
    assert.equal(f?.severity, "standard");
    assert.match(String(f?.origin), /^new/);
  }
  for (const good of [[" S ^TMP($J,1)=1"], [" K ^TMP($J)"], [" S ^TMP(\"ZZT\",$J,1)=1"], [" S ^UTILITY($J,1)=1"], [" S X=^ZZORD(1)"], [" S X=1"]]) {
    clear("global_direct_write", check(body(good), { before }));
  }
  // The line that was already there is not new.
  clear("global_direct_write", check(body([]), { before }));
  // A new routine: every write is new.
  trips("global_direct_write", check(["EN ;", " S ^ZZNEW(1)=1", " Q"], { before: "" }));
});
