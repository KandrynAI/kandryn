/**
 * M-4: the standards checker on M runs. Pure: no model, no database. Every
 * sample routine below was written for this file.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CodeSuggestion, SuggestionFile } from "../../../../../shared/types/codeSuggestion.js";
import type { StackProfile } from "../../../../../shared/types/stack.js";
import {
  applyStandardsChecks,
  mStandardsRankLine,
  mStandardsRunbookLines,
  mStandardsTotals,
  mStandardsView,
  storedMStandards,
  STANDARDS_CLEAN,
  STANDARDS_NO_NEW,
} from "./standardsChecks.js";
import { mRunbookAppendix } from "../narratiaService.js";
import { buildScoreAnalysisPrompt, buildSynthesisPrompt, pickAutoCommit } from "../aiService.js";
import { makesMClaim } from "./claims.js";

const L1 = "ZZXDEMO ;SAMPLE/AB - COUNT LIST ENTRIES ;01/02/2026";
const L2 = " ;;1.0;SAMPLE PACKAGE;**4**;Jan 02, 2026;Build 3";
const BODY = ["COUNT(LIST) ;Count the entries", " N I,N", ' S N=0,I=""', ' F  S I=$O(LIST(I)) Q:I=""  S N=N+1', " Q N"];
const DEMO = [L1, L2, ...BODY, ""].join("\n");
const PATH = "Packages/Sample/Routines/ZZXDEMO.m";

// The three problems the prompt names, each on its own line, each carrying a
// marker so the test can prove no line text is stored, shown or logged.
const BAD = [" S QZMARKA=1 ", " s QZMARKB=2", ' W "QZMARKC'];
const withBad = [L1, L2, ...BODY.slice(0, -1), ...BAD, " Q N", ""].join("\n");

const M_STACK = { language: "m", backend: "vista" } as unknown as StackProfile;
const TS_STACK = { language: "typescript", backend: "express", frontend: "react", database: "postgresql" } as unknown as StackProfile;

function file(op: "create" | "edit" | "delete", path: string, content: string, detail: SuggestionFile["applyDetail"] = null): SuggestionFile {
  return {
    seq: 0, op, filePath: path, content, hunks: null, sourceBlobSha: null, diff: null, resolved: true,
    applyStatus: "applied", applyError: null, applyReason: null, applyDetail: detail, deviationReason: null, linesAdded: 1, linesRemoved: 0,
  } as unknown as SuggestionFile;
}
const reader = (files: Record<string, string>) => async (p: string) => (files[p] !== undefined ? { content: files[p], sha: "s" } : null);
function logSink() {
  const lines: string[] = [];
  return { lines, log: { warn: (o: Record<string, unknown>, m: string) => void lines.push(`${JSON.stringify(o)} ${m}`) } };
}
const OWNED = { packages: ["SAMPLE PACKAGE"], prefixes: [] };

test("a change adding a trailing blank, a lowercase command and an unbalanced quote shows three new findings", async () => {
  const { log } = logSink();
  const out = await applyStandardsChecks(M_STACK, [file("edit", PATH, withBad)], reader({ [PATH]: DEMO }), OWNED, log);
  const view = mStandardsView(out.files);
  assert.equal(view.state, "new");
  assert.deepEqual(view.newFindings.map((l) => l.ruleId).sort(), ["lowercase_command", "trailing_blank", "unbalanced_quotes"]);
  assert.equal(view.existingCount, 0);
  // Fatal first, then standard, then warning.
  assert.deepEqual(view.newFindings.map((l) => l.severity), ["fatal", "standard", "warning"]);
  assert.equal(view.newFindings[0].routine, "ZZXDEMO");
  assert.equal(view.newFindings[0].section, null);
  assert.equal(view.counts.newFatal, 1);
  assert.equal(view.counts.newStandard, 1);
  assert.equal(out.valid, true, "advice only: the candidate still applies");
});

test("the same problems already in the file show as already there", async () => {
  const { log } = logSink();
  const before = withBad;
  const after = withBad.replace(" Q N\n", " Q N ;done\n");
  const out = await applyStandardsChecks(M_STACK, [file("edit", PATH, after)], reader({ [PATH]: before }), OWNED, log);
  const view = mStandardsView(out.files);
  assert.equal(view.state, "existing_only");
  assert.equal(view.newFindings.length, 0);
  assert.equal(view.existingCount, 3);
  assert.equal(view.existingLine, "3 already in the file before this change");
  assert.equal(view.summary, STANDARDS_NO_NEW);
});

test("the line's text appears in no stored row, view, ranking line, runbook line or log", async () => {
  const { lines, log } = logSink();
  const out = await applyStandardsChecks(M_STACK, [file("edit", PATH, withBad)], reader({ [PATH]: DEMO }), OWNED, log);
  const stored = JSON.stringify(out.files[0].applyDetail);
  const shown = JSON.stringify([mStandardsView(out.files), mStandardsRankLine(out.files), mStandardsRunbookLines(out.files), mStandardsTotals([{ agent: "claude", files: out.files }])]);
  for (const text of [stored, shown, lines.join("\n")]) {
    assert.ok(!/QZMARK/.test(text), `line text leaked: ${text.slice(0, 200)}`);
  }
  // Only these keys on a stored finding.
  for (const f of out.files[0].applyDetail!.mCheck!.findings) assert.deepEqual(Object.keys(f).sort(), ["line", "origin", "ruleId", "severity"]);
});

test("a clean change shows the clean sentence", async () => {
  const { log } = logSink();
  const after = DEMO.replace(" N I,N", " N I,N,J");
  const out = await applyStandardsChecks(M_STACK, [file("edit", PATH, after)], reader({ [PATH]: DEMO }), OWNED, log);
  const view = mStandardsView(out.files);
  assert.equal(view.state, "clean");
  assert.equal(view.summary, STANDARDS_CLEAN);
  assert.equal(
    STANDARDS_CLEAN,
    "No problems found by Kandryn's text checks. The VA checker in your own account is the check that counts.",
  );
});

test("every state is handled: could not run (with a reference), not run, no routine", async () => {
  const { lines, log } = logSink();
  // The edit's before text cannot be read: the checks could not run.
  const out = await applyStandardsChecks(M_STACK, [file("edit", PATH, withBad)], reader({}), OWNED, log);
  const view = mStandardsView(out.files);
  assert.equal(view.state, "not_checked");
  assert.match(view.notChecked[0].reference, /^[0-9a-f]{12}$/);
  assert.ok(lines.some((l) => l.includes(view.notChecked[0].reference)), "the reference is on the log line");
  assert.equal(view.notCheckedCopy?.sentence, "Kandryn's text checks could not run on this routine.");
  // A stored candidate from before M-4.
  assert.equal(mStandardsView([file("edit", PATH, withBad)]).state, "not_run");
  // A candidate with no routine that applied: its own state, and the page hides the section (M-3e).
  const none = mStandardsView([{ ...file("edit", PATH, ""), applyStatus: "failed" } as SuggestionFile]);
  assert.equal(none.state, "no_routine");
  assert.equal(mStandardsView([]).state, "no_routine");
  assert.equal(none.summary, "No routine in this candidate was checked.");
  // A new routine: everything is new in this change.
  const created = await applyStandardsChecks(M_STACK, [file("create", "Packages/Sample/Routines/ZZXNEW.m", withBad.replace(/ZZXDEMO/g, "ZZXNEW"))], reader({}), OWNED, log);
  assert.equal(mStandardsView(created.files).newFindings.length, 3);
});

test("nothing in the section, ranking line or runbook says an M change is compliant, correct or safe", async () => {
  const { log } = logSink();
  const out = await applyStandardsChecks(M_STACK, [file("edit", PATH, withBad)], reader({ [PATH]: DEMO }), OWNED, log);
  const text = JSON.stringify(mStandardsView(out.files)) + mStandardsRankLine(out.files) + mRunbookAppendix({ manualSteps: [], personChecks: ["x"], beforeInstall: mStandardsRunbookLines(out.files) });
  assert.equal(makesMClaim(text), false);
});

test("the runbook lists new findings only, under Before you install", async () => {
  const { log } = logSink();
  const before = [L1, L2, ...BODY.slice(0, -1), " S QZMARKA=1 ", " Q N", ""].join("\n");
  const out = await applyStandardsChecks(M_STACK, [file("edit", PATH, withBad)], reader({ [PATH]: before }), OWNED, log);
  const lines = mStandardsRunbookLines(out.files);
  assert.equal(lines.length, 2, "the trailing blank was already there");
  const text = mRunbookAppendix({ manualSteps: [], personChecks: ["x"], beforeInstall: lines });
  assert.match(text, /^## Before you install\n/);
  assert.match(text, /- ZZXDEMO line \d+ \(fatal\): A string on this line is not closed\./);
  assert.ok(!/trailing|ends in a space/.test(text));
  const empty = mRunbookAppendix({ manualSteps: [], personChecks: ["x"], beforeInstall: [] });
  assert.match(empty, /## Before you install\nKandryn's text checks found nothing new in this change\./);
  // Unchanged when the caller gives no list (M-3a's shape).
  assert.ok(mRunbookAppendix({ manualSteps: [], personChecks: ["x"] }).startsWith("## Manual steps"));
});

test("planted regression 3 guard: the checker never runs for any other language", async () => {
  const { lines, log } = logSink();
  const files = [file("edit", "src/a.m", withBad), file("edit", "src/b.ts", "x ")];
  let reads = 0;
  const out = await applyStandardsChecks(TS_STACK, files, async () => (reads++, { content: DEMO, sha: "s" }), OWNED, log);
  assert.equal(out.files, files, "the very same array back");
  assert.equal(reads, 0);
  assert.equal(lines.length, 0);
  assert.ok(out.files.every((f) => f.applyDetail === null));
});

test("a refuse finding agrees with M-3a: the stricter one wins, logged by rule id only", async () => {
  const head = [L1, L2, " ;This routine is automatically generated from its template."];
  const before = [...head, ...BODY, ""].join("\n");
  const after = before.replace(" N I,N", " N I,N,J");
  // M-3a let it through (an index that did not flag it): the checker reads it as generated, so it is refused.
  const { lines, log } = logSink();
  const out = await applyStandardsChecks(M_STACK, [file("edit", PATH, after)], reader({ [PATH]: before }), OWNED, log);
  assert.equal(out.valid, false);
  assert.equal(out.files[0].applyStatus, "failed");
  assert.equal(out.files[0].applyDetail?.mRoutine, "m_routine_compiled");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /"ruleId":"edit_protected_routine"/);
  assert.ok(!/ZZXDEMO|Packages|QZMARK|Generated/.test(lines[0]), "rule id and decisions only");

  // Do not modify, inside the owned packages, already allowed by M-3a: agreement, no refusal and no duplicate finding.
  const dnmHead = [L1, L2, " ;This routine should not be modified."];
  const dnmBefore = [...dnmHead, ...BODY, ""].join("\n");
  const dnmAfter = dnmBefore.replace(" N I,N", " N I,N,J");
  const quiet = logSink();
  const ok = await applyStandardsChecks(
    M_STACK,
    [file("edit", PATH, dnmAfter, { mRoutine: "do_not_modify_owned", mPackage: "SAMPLE PACKAGE" })],
    reader({ [PATH]: dnmBefore }),
    OWNED,
    quiet.log,
  );
  assert.equal(ok.valid, true);
  assert.equal(quiet.lines.length, 0);
  assert.ok(!ok.files[0].applyDetail!.mCheck!.findings.some((f) => f.ruleId === "edit_protected_routine"));

  // Do not modify, outside the owned packages: refused.
  const strict = logSink();
  const no = await applyStandardsChecks(M_STACK, [file("edit", PATH, dnmAfter, { mPackage: "OTHER" })], reader({ [PATH]: dnmBefore }), OWNED, strict.log);
  assert.equal(no.files[0].applyDetail?.mRoutine, "m_routine_do_not_modify");
  assert.equal(strict.lines.length, 1);
});

// ------------------------------------------------------------ ranking

function sug(agent: CodeSuggestion["agent"], files: SuggestionFile[]): CodeSuggestion {
  return { agent, files, valid: true, stats: { filesChanged: 1, added: 1, removed: 0 }, explanation: "e", language: "mumps", model: null } as unknown as CodeSuggestion;
}

test("ranking input for M carries the counts", async () => {
  const { log } = logSink();
  const a = await applyStandardsChecks(M_STACK, [file("edit", PATH, withBad)], reader({ [PATH]: DEMO }), OWNED, log);
  const b = await applyStandardsChecks(M_STACK, [file("edit", PATH, DEMO.replace(" N I,N", " N I,N,J"))], reader({ [PATH]: DEMO }), OWNED, log);
  const pair = buildScoreAnalysisPrompt(sug("claude", a.files), sug("openai", b.files), M_STACK);
  assert.ok(pair.includes("Kandryn's text checks: 1 new fatal finding, 1 new standard finding."));
  assert.ok(pair.includes("Kandryn's text checks: 0 new fatal findings, 0 new standard findings."));
  const list = buildSynthesisPrompt([sug("claude", a.files)], M_STACK);
  assert.ok(list.includes("Kandryn's text checks: 1 new fatal finding, 1 new standard finding."));
});

test("ranking input for another language is unchanged byte for byte, findings or not", () => {
  const plain = [file("edit", "src/a.ts", "const a = 1;\n")];
  const stamped = [file("edit", "src/a.ts", "const a = 1;\n", {
    mCheck: { status: "checked", findings: [{ ruleId: "unbalanced_quotes", line: 1, severity: "fatal", origin: "new" }], counts: { newFatal: 1, newStandard: 0, newWarning: 0, newRefuse: 0, existing: 0 } },
  })];
  const p1 = buildScoreAnalysisPrompt(sug("claude", plain), sug("openai", plain), TS_STACK);
  const p2 = buildScoreAnalysisPrompt(sug("claude", stamped), sug("openai", stamped), TS_STACK);
  assert.equal(p1, p2);
  assert.ok(!p1.includes("Kandryn's text checks"));
  assert.equal(buildSynthesisPrompt([sug("claude", plain)], TS_STACK), buildSynthesisPrompt([sug("claude", stamped)], TS_STACK));
});

// ------------------------------------------------------- commit and gate

test("commit choice is identical with and without findings", async () => {
  const { log } = logSink();
  const checked = await applyStandardsChecks(M_STACK, [file("edit", PATH, withBad)], reader({ [PATH]: DEMO }), OWNED, log);
  const bare = [file("edit", PATH, withBad)];
  const ranked = (files: SuggestionFile[]) => [
    { ...sug("claude", files), score: 8, recommendation: "Recommended" },
    { ...sug("openai", [file("edit", PATH, DEMO)]), score: 6, recommendation: "Alternative" },
  ] as CodeSuggestion[];
  assert.equal(pickAutoCommit(ranked(checked.files))?.agent, pickAutoCommit(ranked(bare))?.agent);
  assert.equal(pickAutoCommit(ranked(checked.files))?.agent, "claude");
  assert.equal(checked.valid, true);
});

// ------------------------------------------------------- measurement

test("per run: new fatal and new standard findings, summed and per candidate, read back from the manifest", async () => {
  const { log } = logSink();
  const a = await applyStandardsChecks(M_STACK, [file("edit", PATH, withBad)], reader({ [PATH]: DEMO }), OWNED, log);
  const totals = mStandardsTotals([{ agent: "claude", files: a.files }, { agent: "openai", files: [file("edit", PATH, DEMO)] }]);
  assert.deepEqual(totals, {
    newFatal: 1,
    newStandard: 1,
    candidates: [
      { agent: "claude", checked: true, newFatal: 1, newStandard: 1 },
      { agent: "openai", checked: false, newFatal: 0, newStandard: 0 },
    ],
  });
  assert.deepEqual(storedMStandards({ version: 2, mStandards: JSON.parse(JSON.stringify(totals)) }), totals);
  assert.equal(storedMStandards(null), null);
  assert.equal(storedMStandards({ mStandards: { newFatal: "x" } }), null);
});
