/**
 * M-3a, the pure parts: line 2, new routines, protected routines, the context
 * for a change, the "needed, not made" list, the claim scrub, the person
 * checks, the release settings and who may run M generation. No model, no
 * database: the index lookups are injected.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SuggestionFile } from "../../../../../shared/types/codeSuggestion.js";
import { M_ACTIONS, mActionAllowed, mGenerationState } from "../../../../../shared/types/edition.js";
import { addPatch, buildPieceOf, enforceLine2 } from "./routineRules.js";
import { applyMRules, type MApplyContext, type MRoutineInfo } from "./postProcess.js";
import { assembleMPlanContext, cutMarker, CALLED_LINES } from "./context.js";
import { neededLine, parseNeeded } from "./needed.js";
import { CLAIM_REMOVED, makesMClaim, scrubMClaims, scrubMScoreBreakdown } from "./claims.js";
import { M_EARLY_ACCESS, mChangeView } from "./personChecks.js";
import { parseReleaseSettings } from "./releaseSettings.js";

const L1 = "ZZXDEMO ;SAMPLE/AB - COUNT LIST ENTRIES ;01/02/2026";
const L2 = " ;;1.0;SAMPLE PACKAGE;**4**;Jan 02, 2026;Build 3";
const BODY = ["COUNT(LIST) ;Count the entries", " N I,N", " S N=0,I=\"\"", " F  S I=$O(LIST(I)) Q:I=\"\"  S N=N+1", " Q N"];
const DEMO = [L1, L2, ...BODY, ""].join("\n");

function file(op: "create" | "edit" | "delete", path: string, content: string): SuggestionFile {
  return {
    seq: 0, op, filePath: path, content, hunks: null, sourceBlobSha: null, diff: null, resolved: true,
    applyStatus: "applied", applyError: null, applyReason: null, applyDetail: null, deviationReason: null, linesAdded: 1, linesRemoved: 0,
  } as unknown as SuggestionFile;
}

function ctx(over: Partial<MApplyContext> = {}, index: Record<string, Partial<MRoutineInfo>> = {}): MApplyContext {
  return {
    release: { packageVersion: "1.0", patchId: "ZZX*1.0*12", siteProgrammer: "SAMPLE/AB", testNaming: "namespaced" },
    owned: { packages: ["SAMPLE PACKAGE"], prefixes: [] },
    lookup: async (names) =>
      new Map(
        names
          .filter((n) => index[n])
          .map((n) => [n, { name: n, path: `Routines/${n}.m`, package: "SAMPLE PACKAGE", compiled: false, doNotModify: false, ...index[n] }]),
      ),
    packagePrefixes: async () => new Map([["SAMPLE PACKAGE", ["ZZX"]]]),
    routineOfPackage: async () => "Routines/ZZXDEMO.m",
    now: () => new Date(Date.UTC(2026, 11, 17)),
    ...over,
  };
}
const reader = (files: Record<string, string>) => async (p: string) => (files[p] !== undefined ? { content: files[p], sha: "s" } : null);
const changed = DEMO.replace(' S N=N+1', ' I $G(LIST(I))\'="" S N=N+1');

// ---------------------------------------------------------------- line 2

test("line 2: the patch number is added when a patch id is set", async () => {
  const out = await applyMRules([file("edit", "Routines/ZZXDEMO.m", changed)], reader({ "Routines/ZZXDEMO.m": DEMO }), ctx({}, { ZZXDEMO: {} }));
  assert.equal(out.valid, true);
  assert.equal(out.files[0].content.split("\n")[1], " ;;1.0;SAMPLE PACKAGE;**4,12**;Jan 02, 2026;Build 3");
  assert.equal(out.files[0].applyDetail?.mLine2, "patch_added");
  assert.ok(out.files[0].content.includes("I $G(LIST(I))"), "the change itself is kept");
});

test("line 2: left exactly as it was when no patch id is set, whatever the agent wrote there", async () => {
  const agentTouched = changed.replace("**4**", "**4,99**");
  const c = ctx({ release: { packageVersion: "1.0", patchId: null, siteProgrammer: null, testNaming: "namespaced" } }, { ZZXDEMO: {} });
  const out = await applyMRules([file("edit", "Routines/ZZXDEMO.m", agentTouched)], reader({ "Routines/ZZXDEMO.m": DEMO }), c);
  assert.equal(out.files[0].content.split("\n")[1], L2);
  assert.equal(out.files[0].applyDetail?.mLine2, "kept");
});

test("line 2: a change to the build piece is refused for that file", async () => {
  const out = await applyMRules(
    [file("edit", "Routines/ZZXDEMO.m", changed.replace("Build 3", "Build 4"))],
    reader({ "Routines/ZZXDEMO.m": DEMO }),
    ctx({}, { ZZXDEMO: {} }),
  );
  assert.equal(out.valid, false);
  assert.equal(out.files[0].applyStatus, "failed");
  assert.equal(out.files[0].applyDetail?.mRoutine, "m_build_piece_changed");
});

test("line 2 helpers: a listed patch is not added twice, a full list is reported, the build piece is read", () => {
  assert.equal(addPatch(L2, "4").added, false);
  assert.equal(addPatch(` ;;1.0;P;**${"9,".repeat(120)}9**;Jan 02, 2026`, "12").full, true);
  assert.equal(buildPieceOf(L2), "Build 3");
  assert.deepEqual(enforceLine2("A ;x\n Q\n", "A ;x\n Q 1\n", "12"), { ok: true, content: "A ;x\n Q 1\n", line2: "kept" });
});

// ---------------------------------------------------------------- protected routines

test("a compiled routine is refused for everyone, owned or not", async () => {
  for (const owned of [null, { packages: ["SAMPLE PACKAGE"], prefixes: ["ZZX"] }]) {
    const out = await applyMRules([file("edit", "Routines/ZZXDEMO.m", changed)], reader({ "Routines/ZZXDEMO.m": DEMO }), ctx({ owned }, { ZZXDEMO: { compiled: true } }));
    assert.equal(out.files[0].applyStatus, "failed");
    assert.equal(out.files[0].applyDetail?.mRoutine, "m_routine_compiled");
  }
});

test("do not modify: refused outside the owned packages, allowed inside with the note", async () => {
  const outside = await applyMRules(
    [file("edit", "Routines/ZZXDEMO.m", changed)],
    reader({ "Routines/ZZXDEMO.m": DEMO }),
    ctx({ owned: { packages: ["OTHER"], prefixes: [] } }, { ZZXDEMO: { doNotModify: true } }),
  );
  assert.equal(outside.files[0].applyDetail?.mRoutine, "m_routine_do_not_modify");
  const unset = await applyMRules([file("edit", "Routines/ZZXDEMO.m", changed)], reader({ "Routines/ZZXDEMO.m": DEMO }), ctx({ owned: null }, { ZZXDEMO: { doNotModify: true } }));
  assert.equal(unset.files[0].applyStatus, "failed", "no owned list: refused");
  const inside = await applyMRules([file("edit", "Routines/ZZXDEMO.m", changed)], reader({ "Routines/ZZXDEMO.m": DEMO }), ctx({}, { ZZXDEMO: { doNotModify: true } }));
  assert.equal(inside.files[0].applyStatus, "applied");
  assert.equal(inside.files[0].applyDetail?.mRoutine, "do_not_modify_owned");
  const view = mChangeView({ files: inside.files, needed: [], release: null });
  assert.match(view.notes[0], /ZZXDEMO says it should not be modified/);
});

test("a routine the index does not know is read for its flags, never waved through", async () => {
  const compiledText = DEMO.replace("COUNT(LIST) ;Count the entries", "COUNT(LIST) ;Compiled by the template compiler, edits will be lost");
  const out = await applyMRules(
    [file("edit", "Routines/ZZXDEMO.m", changed.replace("COUNT(LIST) ;Count the entries", "COUNT(LIST) ;Compiled by the template compiler, edits will be lost"))],
    reader({ "Routines/ZZXDEMO.m": compiledText }),
    ctx(),
  );
  assert.equal(out.files[0].applyDetail?.mRoutine, "m_routine_compiled");
});

// ---------------------------------------------------------------- new routines

const NEW = ["ZZXNEW ;AGENT/XX - SKIP EMPTY ENTRIES ;01/01/2020", " ;;9.9;WRONG;;Jan 01, 2020", "EN ;", " Q", ""].join("\n");

test("a new routine gets lines 1 and 2 from the settings", async () => {
  const out = await applyMRules([file("create", "Routines/ZZXNEW.m", NEW)], reader({ "Routines/ZZXDEMO.m": DEMO }), ctx());
  assert.equal(out.files[0].applyStatus, "applied");
  const [l1, l2, l3] = out.files[0].content.split("\n");
  assert.equal(l1, "ZZXNEW ;SAMPLE/AB - SKIP EMPTY ENTRIES ;12/17/2026");
  assert.equal(l2, " ;;1.0;SAMPLE PACKAGE;**12**;Jan 02, 2026");
  assert.equal(l3, "EN ;");
  assert.equal(out.files[0].applyDetail?.mLine2, "written");
});

test("a new routine is refused on a name clash, outside an owned prefix, or without the settings", async () => {
  const clash = await applyMRules([file("create", "Routines/ZZXNEW.m", NEW)], reader({ "Routines/ZZXDEMO.m": DEMO }), ctx({}, { ZZXNEW: {} }));
  assert.equal(clash.files[0].applyDetail?.mRoutine, "m_new_routine_exists");
  const outside = await applyMRules([file("create", "Routines/ABCNEW.m", NEW.replace("ZZXNEW", "ABCNEW"))], reader({ "Routines/ZZXDEMO.m": DEMO }), ctx());
  assert.equal(outside.files[0].applyDetail?.mRoutine, "m_new_routine_not_owned");
  const noSettings = await applyMRules([file("create", "Routines/ZZXNEW.m", NEW)], reader({ "Routines/ZZXDEMO.m": DEMO }), ctx({ release: null }));
  assert.equal(noSettings.files[0].applyDetail?.mRoutine, "m_new_routine_settings");
});

test("files that are not routines pass through untouched", async () => {
  const f = file("edit", "docs/readme.txt", "x");
  const out = await applyMRules([f], reader({}), ctx());
  assert.deepEqual(out.files[0], f);
});

// ---------------------------------------------------------------- context

test("context: the edited routine in full, the called label with the lines under it, the caller's line", async () => {
  const other = ["ZZXOTHER ;SAMPLE/AB - HELPERS ;01/02/2026", " ;;1.0;SAMPLE PACKAGE;;Jan 02, 2026", "EN(X) ;Entry", ...Array.from({ length: 15 }, (_, i) => ` S Y${i}=${i}`), " Q"].join("\n");
  const caller = ["ZZXCALL ;SAMPLE/AB - CALLER ;01/02/2026", " ;;1.0;SAMPLE PACKAGE;;Jan 02, 2026", "GO ;", " S C=$$COUNT^ZZXDEMO(.L)", " Q"].join("\n");
  const files = { "Routines/ZZXDEMO.m": DEMO, "Routines/ZZXOTHER.m": other, "Routines/ZZXCALL.m": caller };
  const plan = { files: [{ op: "edit" as const, path: "Routines/ZZXDEMO.m", rationale: "x" }] };
  const related = {
    callees: [{ label: "EN", routine: "ZZXOTHER", path: "Routines/ZZXOTHER.m" }],
    callers: [{ routine: "ZZXCALL", path: "Routines/ZZXCALL.m", line: 4, label: "GO", calls: "COUNT^ZZXDEMO" }],
  };
  const out = await assembleMPlanContext(plan, reader(files), Object.keys(files), related, () => null, 48_000);
  assert.ok(out.context.includes(DEMO.trimEnd()), "edited routine in full");
  assert.match(out.related!, /^<untrusted>/);
  assert.match(out.related!, /EN\(X\) ;Entry/);
  assert.ok(out.related!.includes(` S Y${CALLED_LINES - 1}=${CALLED_LINES - 1}`));
  assert.ok(!out.related!.includes(` S Y${CALLED_LINES}=`), "only the lines under the label");
  assert.match(out.related!, / S C=\$\$COUNT\^ZZXDEMO\(\.L\)/);
  assert.deepEqual(out.truncated, []);
});

test("context: inside the budget, a cut routine carries an M comment and is recorded", async () => {
  const big = [L1, L2, ...Array.from({ length: 400 }, (_, i) => `L${i} S X=${i} ; filler line to make this routine long enough`), ""].join("\n");
  const plan = { files: [{ op: "edit" as const, path: "Routines/ZZXDEMO.m", rationale: "x" }] };
  const out = await assembleMPlanContext(plan, reader({ "Routines/ZZXDEMO.m": big }), [], { callees: [], callers: [] }, () => null, 6_000);
  assert.ok(out.context.length <= 6_000, `context is ${out.context.length}`);
  assert.match(out.context, / ; \.\.\. \d+ characters cut here for the context budget \.\.\./);
  assert.ok(cutMarker(5).startsWith(" ;"), "the marker is an M comment");
  assert.deepEqual(out.truncated, ["Routines/ZZXDEMO.m"]);
});

// ---------------------------------------------------------------- needed, claims, checks

test("needed: known kinds only, one line each, deduplicated and capped", () => {
  const items = parseNeeded([
    { kind: "option", text: "A menu option for the new report" },
    { kind: "RPC", text: "A remote procedure for the count" },
    { kind: "option", text: "A menu option for the new report" },
    { kind: "global", text: "not a kind" },
    { kind: "dd", text: "line\nbreak" },
    "junk",
  ]);
  assert.deepEqual(items.map((i) => i.kind), ["option", "remote_procedure", "data_dictionary"]);
  assert.equal(items[2].text, "line break");
  assert.equal(parseNeeded(Array.from({ length: 30 }, (_, i) => ({ kind: "template", text: `t${i}` }))).length, 20);
  assert.match(neededLine(items[0]), /^Option: /);
});

test("claims: a sentence calling the change compliant, correct or safe is replaced", () => {
  const t = "This adds a check. The change is fully compliant with the standard. It is safe to deploy.";
  const out = scrubMClaims(t);
  assert.equal(makesMClaim(out.replace(CLAIM_REMOVED, "")), false);
  assert.ok(out.startsWith("This adds a check."));
  assert.equal(scrubMClaims("Counts only entries with a value."), "Counts only entries with a value.");
  const b = scrubMScoreBreakdown({ overallNarrative: "Correct and safe.", correctness: { score: 9, reason: "It is correct." } });
  assert.equal(makesMClaim(JSON.stringify(b).replace(/"correctness"/, "").split(CLAIM_REMOVED).join("")), false);
});

test("person checks: only what applies, from the change itself, and never a claim", () => {
  const f = { ...file("edit", "Routines/ORZDEMO.m", "x"), applyDetail: { mLine2: "patch_added" as const, mOtherPackageCalls: [{ call: "EN^DIC", package: "VA FILEMAN" }] } };
  const view = mChangeView({ files: [f], needed: [{ kind: "option", text: "A menu option" }], release: { packageVersion: "1.0", patchId: "OR*1.0*5", siteProgrammer: null, testNaming: "namespaced" } });
  const all = view.checks.join("\n");
  assert.match(all, /OR\*1\.0\*5/);
  // The needed item is in its own list, once, and not repeated in the checks (M-3e).
  assert.doesNotMatch(all, /Option: A menu option/);
  assert.deepEqual(view.needed, ["Option: A menu option"]);
  assert.match(all, /EN\^DIC in VA FILEMAN/);
  assert.match(all, /unit tests/);
  assert.match(all, /XINDEX/);
  assert.match(all, /clinical reviewer/);
  assert.equal(view.earlyAccess, M_EARLY_ACCESS);
  for (const s of [...view.checks, ...view.needed, view.earlyAccess]) assert.equal(makesMClaim(s), false, s);

  const plain = mChangeView({ files: [{ ...file("edit", "Routines/ZZXDEMO.m", "x"), applyDetail: { mLine2: "kept" as const } }], needed: [], release: null });
  assert.doesNotMatch(plain.checks.join("\n"), /clinical|another package|Make this by hand/);
  assert.match(plain.checks[0], /No patch id is set/);
});

// ---------------------------------------------------------------- settings and the switch

test("release settings: validated, upper-cased, empty reads as not set", () => {
  assert.deepEqual(parseReleaseSettings({ packageVersion: "1.0", patchId: "zzx*1.0*12", siteProgrammer: "SAMPLE/AB", testNaming: "zz" }), {
    ok: true,
    value: { packageVersion: "1.0", patchId: "ZZX*1.0*12", siteProgrammer: "SAMPLE/AB", testNaming: "zz" },
  });
  assert.deepEqual(parseReleaseSettings({ packageVersion: "", patchId: "", siteProgrammer: "" }), { ok: true, value: null });
  for (const bad of [{ packageVersion: "one" }, { patchId: "ZZX-12" }, { packageVersion: "2.0", patchId: "ZZX*1.0*12" }, { siteProgrammer: "a<b" }, { testNaming: "x" }, { other: 1 }, "x"]) {
    assert.deepEqual(parseReleaseSettings(bad), { ok: false }, JSON.stringify(bad));
  }
});

test("who may run M generation: the edition feature and the operator switch, both", () => {
  assert.equal(mGenerationState(false, true, false), "not_enabled", "switch on a Standard workspace: still refused");
  assert.equal(mGenerationState(true, false, false), "not_ready", "VistA, switch off: refused as in M-1");
  assert.equal(mGenerationState(true, true, false), "ready", "VistA, switch on");
  const allowed = M_ACTIONS.filter(mActionAllowed);
  assert.deepEqual(allowed, ["generation", "review", "security_scan", "runbook"]);
});

test("the runbook gets the needed list as manual steps and the person checks, written by the server", async () => {
  const { mRunbookAppendix } = await import("../narratiaService.js");
  const view = mChangeView({ files: [file("edit", "Routines/ZZXDEMO.m", "x")], needed: [{ kind: "protocol", text: "An event protocol for the count" }], release: null });
  const text = mRunbookAppendix({ manualSteps: view.needed, personChecks: view.checks });
  assert.match(text, /## Manual steps \(needed, not made by Kandryn\)\n1\. Protocol: An event protocol for the count/);
  assert.match(text, /## Checks only a person can do for this M change\n1\. /);
  assert.ok(text.endsWith(M_EARLY_ACCESS));
  assert.equal(makesMClaim(text), false);
});
