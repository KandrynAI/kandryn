import { test } from "node:test";
import assert from "node:assert/strict";
import { headLines, isEnvTemplate, NEVER_READ_ENV_TEMPLATES, neverReadContent, neverReadPath } from "../../../../shared/types/neverRead.js";
import * as summaryModule from "../../../../shared/types/neverReadLists.js";
import { countNeverRead, neverRead, readableGraph, readablePaths } from "../../../../shared/types/neverReadLists.js";

test("path rules: every listed kind, case-insensitive", () => {
  const cases: Array<[string, string]> = [
    ["Packages/Kernel/Globals/3.05+FAILED ACCESS.zwr", "global_export"],
    ["exports/DPT.ZWR", "global_export"],
    ["data/x.gsa", "global_export"],
    ["data/x.GBL", "global_export"],
    ["data/x.glo", "global_export"],
    ["Packages/Registration/Globals/anything.txt", "global_export"],
    ["packages/foo/bar/globals/deep/file.json", "global_export"],
    ["patches/XU_8.0_123.KID", "transport"],
    ["db/mumps.dat", "database"],
    ["IRIS.DAT", "database"],
    ["mgr/CACHE.DAT", "database"],
    ["g/yottadb.gld", "database"],
    ["j/journal.mjl", "database"],
    ["app.sqlite", "database"],
    ["app.SQLITE3", "database"],
    ["local.db", "database"],
    ["legacy.mdb", "database"],
    ["legacy.accdb", "database"],
    ["nightly.bak", "database"],
    ["pg.dump", "database"],
    ["inbound/adt.hl7", "health_message"],
    [".env", "environment"],
    ["api/.env.production", "environment"],
    ["api/.ENV.local", "environment"],
    ["config\\.env", "environment"],
  ];
  for (const [p, kind] of cases) assert.equal(neverReadPath(p), kind, p);
});

test("path near misses are read", () => {
  for (const p of [
    "Packages.csv",
    "report.csv",
    "src/server.go",
    "Packages/Kernel/Routines/XUS.m",
    "Globals/readme.md", // a Globals folder NOT inside a Packages folder
    "globals.d.ts",
    "src/db/index.ts",
    "docs/database.md",
    "src/environment.ts",
    "data.json",
    "dump.ts",
    "backup/notes.md",
    "a.datx",
    "",
  ]) {
    assert.equal(neverReadPath(p), null, p);
  }
});

test("the env templates are read, by exact name in any folder; every other .env stays never read", () => {
  for (const p of [".env.example", ".env.sample", ".env.template", ".env.dist", ".env.defaults", "api/.env.example", "deploy/config/.ENV.Sample", "web\\.env.dist"]) {
    assert.equal(neverReadPath(p), null, p);
    assert.equal(isEnvTemplate(p), true, p);
  }
  for (const p of [".env", ".env.local", ".env.production", "api/.env.test", ".env.example.local", ".env.examples", ".env.sample2", ".env.dist.bak", ".env.template.old", ".env-example", ".envexample"]) {
    assert.notEqual(neverReadPath(p), null, p);
    assert.equal(isEnvTemplate(p), false, p);
  }
  assert.deepEqual([...NEVER_READ_ENV_TEMPLATES], [".env.example", ".env.sample", ".env.template", ".env.dist", ".env.defaults"]);
});

test("neverReadPath never throws on odd input", () => {
  for (const p of [undefined, null, 42, {}, "/", "//", "."] as unknown[]) {
    assert.doesNotThrow(() => neverReadPath(p as string));
  }
});

const ZWR = [
  "OSEHRA ZGO Export: PATIENT",
  "09-NOV-2018 16:15:26 ZWR",
  '^DPT(1,0)="MARKER^M^2450101"',
].join("\n");

const GO = ["Global output from %GO", "09-NOV-2018 16:15:26", "^DPT(1,0)", "MARKER^M^2450101"].join("\n");

const GO_SOURCE = [
  "// Copyright 2026 Example",
  "",
  "package main",
  "",
  'import "fmt"',
  "",
  "func main() { fmt.Println(1 ^ 2) }",
].join("\n");

test("content: a global export is caught whatever the extension", () => {
  assert.equal(neverReadContent(ZWR), "global_export");
  assert.equal(neverReadContent(GO), "global_export");
  assert.equal(neverRead("x/dpt.go", ZWR), "global_export");
  assert.equal(neverRead("x/dpt.go", GO), "global_export");
  assert.equal(neverRead("x/notes.txt", '^XTV(8989.3,1,0)="1"'), "global_export");
});

test("content: real Go source is read", () => {
  assert.equal(neverRead("cmd/main.go", GO_SOURCE), null);
  // A line starting with ^ AFTER the package clause is Go, not an export.
  assert.equal(neverReadContent("package x\n^mask(1)\n"), null);
  assert.equal(neverReadContent("package main\n"), null);
});

test("content: an HL7 header is caught, near misses are not", () => {
  assert.equal(neverReadContent("MSH|^~\\&|SENDER|FAC|RCV|FAC|202601011200||ADT^A01|1|P|2.5\rPID|1"), "health_message");
  assert.equal(neverReadContent("\x0BMSH|^~\\&|A"), "health_message");
  assert.equal(neverReadContent("\n\nFHS|^~\\&|A"), "health_message");
  assert.equal(neverReadContent("MSH#^~\\&#A"), "health_message");
  assert.equal(neverReadContent("MSH is the message header segment."), null);
  assert.equal(neverReadContent("MSHX|^~\\&|"), null);
  assert.equal(neverReadContent("const MSH = '|';"), null);
});

test("content: a csv, markdown and empty text are read", () => {
  assert.equal(neverReadContent("name,code\nKernel,XU\n"), null);
  assert.equal(neverReadContent("# Title\n\nSome ^caret text\n"), null);
  assert.equal(neverReadContent(""), null);
});

test("headLines stops early and strips CR", () => {
  assert.deepEqual(headLines("a\r\nb\r\nc", 2), ["a", "b"]);
  assert.deepEqual(headLines("", 3), []);
});

test("readablePaths and countNeverRead", () => {
  const paths = ["src/a.ts", ".env", "a.zwr", "b.zwr", "c.hl7", "d.kid", "Packages.csv"];
  assert.deepEqual(readablePaths(paths), ["src/a.ts", "Packages.csv"]);
  assert.deepEqual(countNeverRead(paths), {
    total: 5,
    kinds: [
      { kind: "global_export", count: 2 },
      { kind: "transport", count: 1 },
      { kind: "health_message", count: 1 },
      { kind: "environment", count: 1 },
    ],
  });
  assert.deepEqual(countNeverRead(["src/a.ts"]), { total: 0, kinds: [] });
});

test("readableGraph drops never-read nodes and their edges, and leaves a clean graph as is", () => {
  const node = (id: string, sourceFile: string) => ({ id, label: id, fileType: "code", sourceFile, sourceLocation: sourceFile });
  const g = {
    nodes: [node("a", "src/a.ts"), node("z", "Packages/K/Globals/x.zwr"), node("h", "in/m.hl7")],
    edges: [
      { source: "a", target: "z", relation: "imports", confidence: "EXTRACTED" },
      { source: "a", target: "a", relation: "calls", confidence: "EXTRACTED" },
      { source: "h", target: "a", relation: "calls", confidence: "EXTRACTED" },
    ],
    metadata: { files: 3, nodes: 3, edges: 3 },
  };
  const out = readableGraph(g);
  assert.deepEqual(out.nodes.map((n) => n.id), ["a"]);
  assert.deepEqual(out.edges.map((e) => `${e.source}>${e.target}`), ["a>a"]);
  const clean = { ...g, nodes: [g.nodes[0]], edges: [g.edges[1]] };
  assert.equal(readableGraph(clean), clean);
  assert.equal(readableGraph(null), null);
});

test("publicNeverReadSummary keeps known kinds and whole counts, null at zero", () => {
  const { publicNeverReadSummary } = summaryModule;
  assert.equal(publicNeverReadSummary(null), null);
  assert.equal(publicNeverReadSummary({ kinds: [] }), null);
  assert.equal(publicNeverReadSummary({ kinds: [{ kind: "database", count: 0 }] }), null);
  assert.deepEqual(
    publicNeverReadSummary({
      total: 999,
      kinds: [
        { kind: "environment", count: 1 },
        { kind: "global_export", count: 4 },
        { kind: "paths", count: 3 },
        { kind: "database", count: 1.5 },
        { kind: "transport", count: "2" },
      ],
      countedAt: "x",
      paths: ["a.zwr"],
    }),
    { total: 5, kinds: [{ kind: "global_export", count: 4 }, { kind: "environment", count: 1 }] },
  );
});
