import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { PER_FILE_PROMPT, baselineFilePrompt, carryForwardFindings, parseFileScan, type PreparedAegisFile } from "../aegisService.js";
import { prepareScanFile } from "../aegisRegions.js";
import { computeFileDiff } from "../diffService.js";
import { findingFingerprint } from "../baselineScanCore.js";
import {
  activeRuleSet,
  buildSecurityRulesBlock,
  loadRulePacks,
  owasp2025For,
  ruleIdsFor,
  scannerChecklist,
  securityRulesHeading,
  selectRules,
  type RuleSet,
} from "./rulePack.js";
import { PACKS_DIR, readPackFiles } from "./packSource.js";
import { buildPrompt, buildPlanPrompt } from "../../stack/prompts.js";
import type { StackProfile } from "../../stack/detector.js";
import type { AegisFinding, OwaspCategory } from "../../../../../shared/types/aegisResult.js";
import { buildPathRepairInstruction, buildRepairInstruction } from "../aiService.js";

/**
 * SEC-2 and SD-2: the generators and the scanner read one set of rules, now
 * from versioned pack files, and the text either side sees does not move
 * except for the rule ids the scanner is asked to cite.
 */

const here = fileURLToPath(new URL(".", import.meta.url));
const SRC = join(here, "..", "..");
const FIX = join(here, "..", "__fixtures__");
const fixture = (name: string) => readFileSync(join(FIX, name), "utf8");
const RULES = activeRuleSet();

// The exact input the scanner fixtures are rendered from.
const FILE = { filePath: "src/routes/payments.ts", code: "export const x = 1;\n", language: "typescript" };
const ITEM = { itemTitle: "Add refund endpoint", stackDesc: "TypeScript · Express", stackLanguage: "typescript" };
const BEFORE = "export const x = 0;\nexport const y = 2;\n";
const PREPARED: PreparedAegisFile = {
  ...FILE,
  op: "edit",
  prepared: prepareScanFile({
    filePath: FILE.filePath,
    op: "edit",
    content: "export const x = 1;\nexport const y = 2;\n",
    diff: computeFileDiff(BEFORE, "export const x = 1;\nexport const y = 2;\n").hunks,
  }),
};

const stripIds = (checklist: string) => checklist.replace(/^- \[[A-Z0-9-]+\] /gm, "- ");
const checklistOf = (p: string) => p.slice(p.indexOf("Check for:\n") + "Check for:\n".length, p.indexOf("\n\nBe specific"));

test("the scanner prompt is byte-for-byte the pinned SD-2 prompt", () => {
  assert.equal(PER_FILE_PROMPT(ITEM, PREPARED), fixture("aegisScannerPrompt.txt"));
});

test("the baseline scanner prompt is byte-for-byte the pinned SD-2 prompt", () => {
  assert.equal(baselineFilePrompt(FILE, ITEM.stackDesc, ITEM.stackLanguage), fixture("aegisBaselinePrompt.txt"));
});

test("the runtime scanner's checklist is the baseline's, character for character", () => {
  assert.equal(checklistOf(PER_FILE_PROMPT(ITEM, PREPARED)), checklistOf(fixture("aegisBaselinePrompt.txt")));
});

// Every stack language stack/detector.ts can report, each with a file of its own.
const SUPPORTED: Array<[string, string[]]> = [
  ["csharp", ["Services/Billing.cs", "Pages/Index.razor"]],
  ["java", ["src/main/java/App.java"]],
  ["python", ["app/views.py"]],
  ["go", ["cmd/main.go"]],
  ["typescript", ["src/routes/payments.ts", "src/App.tsx"]],
  ["javascript", ["src/index.js", "web/app.jsx"]],
];
const stack = (language: string) =>
  ({ language, frontend: "none", backend: "none", database: "none", testing: "none", packageManager: "pnpm" }) as unknown as StackProfile;

test("for every supported stack, the generator block and the scanner checklist are the stored before text, apart from ids", () => {
  const beforeBlock = fixture("rulePack/before-generator-block.txt");
  const beforeChecklist = fixture("rulePack/before-scanner-checklist.txt");
  for (const [language, paths] of SUPPORTED) {
    assert.equal(buildSecurityRulesBlock(RULES, { stackLanguage: language, paths }), beforeBlock, language);
    for (const p of paths) {
      const list = scannerChecklist(RULES, { stackLanguage: language, paths: [p] });
      assert.equal(stripIds(list), beforeChecklist, `${language} ${p}`);
      // Each line carries one id, the rule's own, in order.
      assert.deepEqual(
        list.split("\n").map((l) => /^- \[([A-Z0-9-]+)\] /.exec(l)?.[1]),
        RULES.core.rules.map((r) => r.id),
      );
      const file = { filePath: p, code: "x\n" };
      const prepared: PreparedAegisFile = { ...file, prepared: prepareScanFile({ filePath: p, op: "create", content: "x\n", diff: null }) };
      for (const prompt of [PER_FILE_PROMPT({ itemTitle: "t", stackLanguage: language }, prepared), baselineFilePrompt(file, undefined, language)]) {
        assert.equal(stripIds(checklistOf(prompt)), beforeChecklist);
      }
    }
    const task = { title: "t" };
    const single = buildPrompt(task, "// code", stack(language));
    const planned = buildPlanPrompt(task, { files: paths.map((path) => ({ op: "edit" as const, path, rationale: "r" })) }, "--- ctx ---", stack(language));
    for (const p of [single, planned]) assert.equal(p.split(beforeBlock).length - 1, 1, language);
  }
});

test("the generator block stays the size it was: under about 220 tokens", () => {
  const block = buildSecurityRulesBlock();
  assert.equal(block.length, fixture("rulePack/before-generator-block.txt").length);
  // The same estimate the context pack uses: ceil(chars / 4).
  assert.ok(Math.ceil(block.length / 4) <= 220);
});

test("an unknown language gets the core pack, never an error", () => {
  const core = buildSecurityRulesBlock(RULES);
  for (const sel of [{ stackLanguage: "cobol" }, { stackLanguage: "" }, { stackLanguage: null }, { paths: ["a.xyz", "Makefile", ".env"] }, {}]) {
    assert.equal(buildSecurityRulesBlock(RULES, sel), core);
    assert.deepEqual([...ruleIdsFor(RULES, sel)], RULES.core.rules.map((r) => r.id));
  }
  assert.doesNotThrow(() => buildPrompt({ title: "t" }, "", stack("cobol")));
});

/** The shipped packs plus the test-only pack, in a folder of their own. */
function withTestPack(): { set: RuleSet; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "rulepacks-"));
  cpSync(PACKS_DIR, dir, { recursive: true });
  cpSync(join(FIX, "rulePack", "testlang.json"), join(dir, "languages", "testlang.json"));
  return { set: loadRulePacks(readPackFiles(dir)), dir };
}

test("a language pack file, with no code change, reaches its own language's generator block and scanner prompt and no other", () => {
  const { set, dir } = withTestPack();
  try {
    const test01 = set.languages.find((p) => p.language === "testlang")!.rules[0];
    const gen = `- ${test01.generator}`;
    const scan = `- [${test01.id}] ${test01.scanner}`;
    // By stack language, and by a changed file's extension under another stack.
    for (const sel of [{ stackLanguage: "testlang" }, { stackLanguage: "typescript", paths: ["src/a.ts", "lib/b.tst"] }]) {
      assert.ok(buildSecurityRulesBlock(set, sel).includes(gen));
      assert.ok(ruleIdsFor(set, sel).has("TEST-01"));
    }
    const planned = buildPlanPrompt({ title: "t" }, { files: [{ op: "edit", path: "lib/b.tst", rationale: "r" }] }, "", stack("go"), set);
    assert.ok(planned.includes(gen));
    assert.ok(buildPrompt({ title: "t" }, "", stack("testlang"), set).includes(gen));
    const tst = { filePath: "lib/b.tst", code: "x\n" };
    const prep: PreparedAegisFile = { ...tst, prepared: prepareScanFile({ filePath: tst.filePath, op: "create", content: "x\n", diff: null }) };
    assert.ok(PER_FILE_PROMPT({ itemTitle: "t", stackLanguage: "go" }, prep, set).includes(scan));
    assert.ok(baselineFilePrompt(tst, undefined, "go", set).includes(scan));
    // The core rules come first, unchanged, and the language rule after them.
    const lines = scannerChecklist(set, { stackLanguage: "testlang" }).split("\n");
    assert.equal(lines.at(-1), scan);
    assert.equal(lines.slice(0, -1).join("\n"), scannerChecklist(set));
    // Every other language, by stack or by file, is untouched.
    for (const [language, paths] of SUPPORTED) {
      assert.equal(buildSecurityRulesBlock(set, { stackLanguage: language, paths }), buildSecurityRulesBlock(RULES));
      assert.ok(!buildPrompt({ title: "t" }, "", stack(language), set).includes(gen));
      for (const p of paths) {
        const f = { filePath: p, code: "x\n" };
        const pr: PreparedAegisFile = { ...f, prepared: prepareScanFile({ filePath: p, op: "create", content: "x\n", diff: null }) };
        assert.ok(!PER_FILE_PROMPT({ itemTitle: "t", stackLanguage: language }, pr, set).includes(test01.scanner));
        assert.ok(!ruleIdsFor(set, { stackLanguage: language, paths: [p] }).has("TEST-01"));
      }
    }
    // The shipped set never carries the test pack.
    assert.ok(!RULES.languages.some((p) => p.language === "testlang"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a malformed pack fails loudly instead of reaching a prompt", () => {
  const core = readFileSync(join(PACKS_DIR, "core.json"), "utf8");
  const test01 = fixture("rulePack/testlang.json");
  const bad = (files: Array<[string, string]>) => () => loadRulePacks(files.map(([name, text]) => ({ name, text })));
  assert.throws(bad([["core.json", core], ["a.json", test01], ["b.json", test01.replace('"pack": "testlang"', '"pack": "other"')]]));
  assert.throws(bad([["core.json", core], ["a.json", test01.replace('"TEST-01"', '"CORE-01"')]]), /appears twice/);
  assert.throws(bad([["core.json", core], ["a.json", test01.replace('"rules"', '"generatorBlock": {"heading":"x","intro":"y","closing":[]}, "rules"')]]));
  assert.throws(bad([["a.json", test01]]), /core pack/);
  assert.throws(bad([["core.json", core.replace('"A03:Injection"', '"A03:Injektion"')]]));
  assert.throws(bad([["core.json", core.replace('"languages": ["*"]', '"languages": ["python"]')]]));
});

// Exhaustive by type: adding or removing an OwaspCategory breaks the typecheck
// of this file until the list below, and the rules, are brought back in step.
const CATEGORIES: Record<Exclude<OwaspCategory, "Other">, true> = {
  "A01:Broken Access Control": true,
  "A02:Cryptographic Failures": true,
  "A03:Injection": true,
  "A04:Insecure Design": true,
  "A05:Security Misconfiguration": true,
  "A06:Vulnerable Components": true,
  "A07:Authentication Failures": true,
  "A08:Data Integrity Failures": true,
  "A09:Logging Failures": true,
  "A10:SSRF": true,
};

test("the core rules and the OWASP 2021 type agree, without leaning on the umbrella rule", () => {
  const all = Object.keys(CATEGORIES).sort();
  const rules = RULES.core.rules;
  const specific = [...new Set(rules.filter((r) => !r.umbrella).flatMap((r) => r.owasp2021))].sort();
  assert.deepEqual(specific, all, "a category is covered by no specific rule, or a rule names an unknown one");
  assert.equal(rules.filter((r) => r.umbrella).length, 1);
  assert.deepEqual([...rules.find((r) => r.umbrella)!.owasp2021].sort(), all);
  // Every 2021 category has a 2025 counterpart, and each rule's 2025 list is
  // exactly its 2021 list read through the table.
  assert.deepEqual(Object.keys(RULES.core.owasp2021To2025).sort(), all);
  for (const r of rules) {
    assert.deepEqual([...new Set(r.owasp2021.map((c) => RULES.core.owasp2021To2025[c]))].sort(), [...r.owasp2025].sort(), r.id);
  }
});

test("the core pack records where its 2025 names came from, and when", () => {
  const src = RULES.core.owasp2025Source!;
  assert.match(src.url, /^https:\/\/top10\.owasp\.org\/2025/);
  assert.match(src.fetchedOn, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(owasp2025For("A10:SSRF"), "A01:2025 - Broken Access Control");
  assert.equal(owasp2025For("Other"), undefined);
  assert.equal(owasp2025For("toString"), undefined);
});

test("the generator block's shape: heading, framing line, one line per rule in order, then the closing lines", () => {
  const block = buildSecurityRulesBlock();
  const lines = block.split("\n");
  const b = RULES.core.generatorBlock;
  assert.equal(lines[0], b.heading);
  assert.equal(lines[1], b.intro);
  assert.deepEqual(lines.slice(2, 2 + RULES.core.rules.length), RULES.core.rules.map((r) => `- ${r.generator}`));
  assert.deepEqual(lines.slice(2 + RULES.core.rules.length), b.closing.map((l) => `- ${l}`));
  assert.equal(new Set(RULES.core.rules.map((r) => r.generator)).size, RULES.core.rules.length);
  assert.equal(new Set(RULES.core.rules.map((r) => r.id)).size, RULES.core.rules.length);
});

test("the block names no model vendor", () => {
  assert.doesNotMatch(buildSecurityRulesBlock(), /anthropic|openai|claude|gpt|gemini|copilot/i);
});

const STACK = stack("typescript");

test("both generation prompts carry the identical block after the stack section and before the task", () => {
  const block = buildSecurityRulesBlock();
  const task = { title: "t", contextPack: "<context>parent</context>", styleGuide: "<ui_style_guide>x</ui_style_guide>" };
  const single = buildPrompt(task, "// code", STACK);
  const planned = buildPlanPrompt(task, { files: [{ op: "edit", path: "a.ts", rationale: "r" }] }, "--- edit a.ts ---", STACK);
  for (const p of [single, planned]) {
    assert.equal(p.split(securityRulesHeading()).length - 1, 1);
    const at = p.indexOf(block);
    assert.ok(at > 0, "block missing or altered");
    assert.ok(p.indexOf("Match existing naming conventions") < at);
    assert.ok(at < p.indexOf("<context>parent</context>"));
    assert.ok(at < p.indexOf("<ui_style_guide>"));
    assert.ok(at < p.indexOf("## Task"));
  }
});

test("the generation prompt is built once and sent to both agents", () => {
  const src = readFileSync(join(SRC, "services", "aiService.ts"), "utf8");
  assert.equal(src.split("buildPlanPrompt(taskFields").length - 1, 1);
  assert.equal(src.split("buildPrompt(taskFields").length - 1, 1);
});

/** Every non-test .ts file under src/. */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

test("only the two generation prompts carry the block: never planning, ranking, review or tests", () => {
  const files = sourceFiles(SRC);
  const rel = (p: string) => relative(SRC, p).split("\\").join("/");
  const callers = files.filter((f) => readFileSync(f, "utf8").includes("buildSecurityRulesBlock")).map(rel).sort();
  assert.deepEqual(callers, ["services/rulePacks/rulePack.ts", "stack/prompts.ts"]);
  const importers = files.filter((f) => /from "(\.\.\/)+stack\/prompts\.js"/.test(readFileSync(f, "utf8"))).map(rel);
  assert.deepEqual(importers, ["services/aiService.ts"]);
  const repair = buildRepairInstruction(
    { path: "a.ts", content: "x", search: "x", replace: "y", reason: "no_match", otherHunkCount: 0 },
    "t",
  );
  const pathRepair = buildPathRepairInstruction({ path: "a.ts", hunks: [], shown: [], skipped: [] }, "t");
  for (const p of [repair, pathRepair]) assert.ok(!p.includes(securityRulesHeading()));
});

// ---------------------------------------------------------------------------
// Rule ids on findings (SD-2 section 4)
// ---------------------------------------------------------------------------

const reply = (findings: unknown[]) => JSON.stringify({ summary: "s", findings });
const finding = (extra: Record<string, unknown>) => ({
  severity: "high",
  owasp: "A03:Injection",
  title: "SQL built from request body",
  detail: "d",
  lineRef: 3,
  remediation: "r",
  ...extra,
});

test("a finding with no rule id, an unknown one, or a malformed one is kept at its severity, with no id", () => {
  for (const extra of [{}, { ruleId: "CORE-99" }, { ruleId: "PY-01" }, { ruleId: 7 }, { ruleId: { id: "CORE-01" } }, { ruleId: null }, { ruleId: "" }]) {
    for (const severity of ["critical", "high", "medium", "low"]) {
      const p = parseFileScan(reply([finding({ ...extra, severity })]), "src/a.ts");
      assert.equal(p.findings.length, 1, JSON.stringify(extra));
      assert.equal(p.findings[0].severity, severity);
      assert.equal(p.findings[0].ruleId, undefined);
      assert.equal(p.findings[0].owasp2025, "A05:2025 - Injection");
    }
  }
});

test("a rule id the scanner was shown is kept; one it was not shown is dropped, never the finding", () => {
  const p = parseFileScan(reply([finding({ ruleId: "CORE-01" }), finding({ ruleId: "[core-08]", title: "x" })]), "src/a.ts");
  assert.deepEqual(p.findings.map((f) => f.ruleId), ["CORE-01", "CORE-08"]);
  const { set, dir } = withTestPack();
  try {
    const shown = ruleIdsFor(set, { stackLanguage: "typescript", paths: ["src/a.ts"] });
    const q = parseFileScan(reply([finding({ ruleId: "TEST-01" })]), "src/a.ts", shown);
    assert.equal(q.findings.length, 1);
    assert.equal(q.findings[0].ruleId, undefined);
    const r = parseFileScan(reply([finding({ ruleId: "TEST-01" })]), "lib/b.tst", ruleIdsFor(set, { paths: ["lib/b.tst"] }));
    assert.equal(r.findings[0].ruleId, "TEST-01");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // "Other" has no 2025 category, and an info note keeps the tags too.
  const o = parseFileScan(reply([finding({ owasp: "Other" }), finding({ severity: "info", ruleId: "CORE-04" })]), "a.ts");
  assert.equal(o.findings[0].owasp2025, undefined);
  assert.equal(o.infoNotes?.[0].ruleId, "CORE-04");
});

test("the fingerprint of every stored fixture finding is unchanged, and a cited id does not move it", () => {
  const stored = JSON.parse(fixture("rulePack/stored-findings.json")) as Array<{ filePath: string; title: string; owasp: string; severity: string; fingerprint: string }>;
  for (const s of stored) {
    assert.equal(findingFingerprint(s.filePath, s.title, s.owasp), s.fingerprint, s.title);
    for (const ruleId of [undefined, "CORE-01", "CORE-99"]) {
      const p = parseFileScan(reply([{ ...s, detail: "", remediation: "", ...(ruleId ? { ruleId } : {}) }]), s.filePath);
      const f = [...p.findings, ...(p.infoNotes ?? [])][0];
      assert.equal(findingFingerprint(s.filePath, f.title, f.owasp), s.fingerprint);
    }
  }
});

test("an old stored finding reads as it always did, and carry-forward ignores the new tags", () => {
  const old: AegisFinding = {
    id: "aegis-001", severity: "high", owasp: "A03:Injection", filePath: "a.ts", title: "SQL", detail: "d",
    lineRef: "L3", line: 3, origin: "introduced", remediation: "r", plmTicketKey: "PAY-1", plmTicketUrl: "u",
  };
  const fresh: AegisFinding = { ...old, plmTicketKey: undefined, plmTicketUrl: undefined, ruleId: "CORE-01", owasp2025: "A05:2025 - Injection" };
  const [carried] = carryForwardFindings([old], [fresh]);
  assert.equal(carried.plmTicketKey, "PAY-1");
  assert.equal(carried.ruleId, "CORE-01");
  assert.ok(!("ruleId" in old) && !("owasp2025" in old));
});

test("selection is core first, then each applying language pack, and ids are unique", () => {
  const ids = selectRules(RULES).map((r) => r.id);
  assert.deepEqual(ids, RULES.core.rules.map((r) => r.id));
  assert.ok(ids.every((id) => /^CORE-\d{2}$/.test(id)));
  // The bundle reads the same files the reader does (build.mjs embeds them).
  assert.deepEqual(readPackFiles().map((f) => f.name), ["core.json"]);
});
