/**
 * The never-read fixture (M-0): one repository holding one file of each
 * never-read kind, each with a unique marker string, run through every reader
 * that can be driven without a database or a network. The marker must appear
 * in no prompt, no value that would be stored, no log line and no response.
 *
 * The provider is a fake behind the REAL filter: `GitService.forClient` wraps
 * it in NeverReadFilteredClient exactly as `forRepo` does. Readers that take a
 * list are also handed the RAW tree, so their own filter is tested too (the
 * planted regression "a never-read path is offered in a path list" fails here).
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import type { Repository } from "@workspace/db";
import type { GitProviderClient } from "./gitService.js";
type FileOp = Parameters<typeof import("./aiService.js").resolveFileOps>[0][number];
import type { GraphifyGraph } from "../../../../shared/types/graphifyGraph.js";

// gitService and planningService import @workspace/db, which throws at load
// without a DATABASE_URL. Nothing here queries (node-postgres connects
// lazily), so a dummy URL lets the modules import; no connection is opened.
process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/test";
const { logger } = await import("../lib/logger.js");
const { GitService, NeverReadError } = await import("./gitService.js");
const { resolveFileOps } = await import("./aiService.js");
const { buildRepoPathBlock, pathCandidates, selectRepoPaths } = await import("./repoPaths.js");
const { buildCandidatesFromGraph, rankCandidatePaths } = await import("./planningService.js");
const { discoverFiles } = await import("./baselineScanCore.js");
const { discover } = await import("./dependencies/discover.js");
const { detectStack } = await import("../stack/detector.js");
const { extractUiStyle } = await import("./uiStyle/extractor.js");
const { checkAddedLines } = await import("./secretsCheck.js");
const { parseDocument, DocumentParseError } = await import("./documentParser.js");
const { buildPrompt } = await import("../stack/prompts.js");
const { readableGraph } = await import("../../../../shared/types/neverReadLists.js");

const M = (k: string) => `NRMARK-${k}-91c2`;

/** One file of each never-read kind. Every one holds its own marker. */
const NEVER: Record<string, string> = {
  "Packages/Kernel/Globals/3.05+LOG.zwr": `OSEHRA ZGO Export: LOG\n09-NOV-2018 16:15:26 ZWR\n^%ZUA(3.05,1,0)="${M("zwr")}"\n`,
  "Packages/Kernel/Globals/notes.txt": `${M("globals-folder")}\n`,
  "exports/x.gsa": M("gsa"),
  "exports/x.gbl": M("gbl"),
  "exports/x.glo": M("glo"),
  "patches/XU_8.0_1.KID": M("kid"),
  "db/mumps.dat": M("dat"),
  "mgr/IRIS.DAT": M("iris"),
  "mgr/CACHE.DAT": M("cache"),
  "g/yottadb.gld": M("gld"),
  "j/yottadb.mjl": M("mjl"),
  "data/app.sqlite": M("sqlite"),
  "data/app.sqlite3": M("sqlite3"),
  "data/app.db": M("db"),
  "data/app.mdb": M("mdb"),
  "data/app.accdb": M("accdb"),
  "data/nightly.bak": M("bak"),
  "data/pg.dump": M("dump"),
  "inbound/adt.hl7": `MSH|^~\\&|A|B|C|D|202601011200||ADT^A01|1|P|2.5\nPID|1||${M("hl7")}\n`,
  ".env": `SECRET=${M("env")}\n`,
  "api/.env.production": `X=${M("envprod")}\n`,
  // Caught by content only:
  "src/patient/dpt.go": `Global output\n09-NOV-2018 16:15:26\n^DPT(1,0)\n${M("go-export")}\n`,
  "docs/sample-adt.txt": `MSH|^~\\&|A|B|C|D|1||ADT^A01|1|P|2.5\nPID|1||${M("hl7-in-txt")}\n`,
  "src/patient/globals.m": `^DPT(1,0)="${M("m-export")}"\n`,
};

const READABLE: Record<string, string> = {
  "package.json": JSON.stringify({ name: "fixture", dependencies: { react: "18.2.0" } }),
  "src/patient/server.go": "// Package patient.\npackage patient\n\nfunc Serve() {}\n",
  "src/patient/patient.ts": "export const patient = 1;\n",
  "src/index.css": ":root { --c-blue: #1a56db; }\n",
  "Packages.csv": "name,code\nKernel,XU\n",
};

const FILES = { ...NEVER, ...READABLE };
/** Caught by content only: listed like any file, dropped when read. */
const CONTENT_ONLY = new Set(["src/patient/dpt.go", "docs/sample-adt.txt", "src/patient/globals.m"]);
const PATH_NEVER = Object.keys(NEVER).filter((p) => !CONTENT_ONLY.has(p));
const ALL_PATHS = Object.keys(FILES);
const MARKERS = Object.values(NEVER).map((t) => t.match(/NRMARK-[a-z0-9-]+-91c2/)![0]);

function assertClean(label: string, value: unknown) {
  const text = typeof value === "string" ? value : JSON.stringify(value, (_k, v) => (v instanceof Error ? { name: v.name, message: v.message } : v));
  for (const m of MARKERS) assert.ok(!text?.includes(m), `${label} contains ${m}`);
}

class FakeProvider implements GitProviderClient {
  readonly requested: string[] = [];
  async fetchFilePaths() {
    return [...ALL_PATHS];
  }
  async fetchFileTree() {
    return { paths: [...ALL_PATHS], truncated: false };
  }
  async fetchFileContent(p: string) {
    this.requested.push(p);
    return FILES[p] ?? "";
  }
  async readFile(p: string) {
    this.requested.push(p);
    return p in FILES ? { ok: true as const, content: FILES[p], bytes: FILES[p].length } : { ok: false as const, reason: "not_found" as const };
  }
  async fetchFileWithSha(p: string) {
    this.requested.push(p);
    return p in FILES ? { content: FILES[p], sha: `sha-${p}` } : null;
  }
  async fetchFileWithShaAt(p: string) {
    return this.fetchFileWithSha(p);
  }
  async createBranch() {}
  async getDefaultBranchSha() {
    return "head";
  }
  async getBranchSha() {
    return "head";
  }
  readonly committed: string[] = [];
  async commitChanges(params: { files: Array<{ path: string }> }) {
    this.committed.push(...params.files.map((f) => f.path));
    return "sha";
  }
  async createPullRequest() {
    return "https://example.invalid/pr/1";
  }
}

// Capture every log line the readers write.
const logged: string[] = [];
const levels = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
const saved = levels.map((l) => [l, (logger as unknown as Record<string, unknown>)[l]] as const);
for (const l of levels) {
  (logger as unknown as Record<string, unknown>)[l] = (...args: unknown[]) => {
    logged.push(JSON.stringify(args, (_k, v) => (v instanceof Error ? { name: v.name, message: v.message, stack: v.stack } : v)));
  };
}
after(() => {
  for (const [l, fn] of saved) (logger as unknown as Record<string, unknown>)[l] = fn;
});

const provider = new FakeProvider();
const repoRow = { id: 1, defaultBranch: "main", stackProfile: { language: "typescript" } } as unknown as Repository;
const git = GitService.forClient(repoRow, provider);

function graphOver(paths: string[]): GraphifyGraph {
  return {
    nodes: paths.map((p) => ({ id: `${p}::x`, label: "x", fileType: "code", sourceFile: p, sourceLocation: `${p}:1` })),
    edges: [],
    metadata: { files: paths.length, nodes: paths.length, edges: 0 },
  };
}

test("GitService lists, reads and commits nothing never-read", async () => {
  const paths = await git.fetchFilePaths();
  const tree = await git.fetchFileTree();
  assert.deepEqual(paths.sort(), [...Object.keys(READABLE), "src/patient/dpt.go", "docs/sample-adt.txt", "src/patient/globals.m"].sort());
  assert.deepEqual(tree.paths.sort(), paths.sort());
  assert.deepEqual(git.neverReadSummary() && { total: git.neverReadSummary()!.total }, { total: 21 });

  provider.requested.length = 0;
  for (const p of Object.keys(NEVER)) {
    const r = await git.readFile(p);
    assert.equal(r.ok, false, p);
    assertClean(`readFile ${p}`, r);
    await assert.rejects(git.fetchFileWithSha(p), NeverReadError, p);
    await assert.rejects(git.fetchFileWithShaAt(p, "head"), NeverReadError, p);
  }
  // A path rule refuses BEFORE any request; only content-caught files were fetched.
  assert.deepEqual([...new Set(provider.requested)].sort(), ["docs/sample-adt.txt", "src/patient/dpt.go", "src/patient/globals.m"]);

  for (const p of Object.keys(READABLE)) assert.equal((await git.fetchFileWithSha(p))?.content, READABLE[p]);

  await assert.rejects(git.commitChanges({ branchName: "task/1", message: "m", files: [{ path: ".env", content: "x" }] }), NeverReadError);
  await assert.rejects(git.commitChanges({ branchName: "task/1", message: "m", files: [{ path: "a.zwr", delete: true }] }), NeverReadError);
  assert.deepEqual(provider.committed, []);
  await assert.rejects(git.openNeverReadFile({ reader: "forged" } as never, ".env"));
});

test("reading many files at a commit (M-2a) requests no never-read path and keeps no never-read content", async () => {
  provider.requested.length = 0;
  const tree = await git.fetchFileTreeAt("head");
  for (const p of PATH_NEVER) assert.ok(!tree.paths.includes(p), p);
  const out = await git.readManyAt(ALL_PATHS, "head");
  for (const p of Object.keys(NEVER)) assert.deepEqual(out.files.get(p), { ok: false, reason: "never_read" }, p);
  for (const p of Object.keys(READABLE)) assert.deepEqual(out.files.get(p), { ok: true, content: READABLE[p] }, p);
  for (const p of PATH_NEVER) assert.ok(!provider.requested.includes(p), `requested ${p}`);
  assertClean("readManyAt", [...out.files.values()]);
});

test("run context: keyword and graph context carry no never-read file", async () => {
  const keywords = ["patient", "dpt", "globals", "adt", "env", "kernel", "log"];
  const stack = { language: "go", frontend: "none", backend: "go" } as never;
  const kw = await git.fetchFileContextWithGraph("1", keywords, stack, null);
  assertClean("keyword context", kw);
  // A stored graph from before M-0, used raw (the decorator holds) and through readableGraph.
  const raw = graphOver(ALL_PATHS);
  const viaRaw = await git.fetchFileContextWithGraph("1", keywords, stack, raw);
  assertClean("graph context (raw graph)", viaRaw);
  const viaClean = await git.fetchFileContextWithGraph("1", keywords, stack, readableGraph(raw));
  assertClean("graph context", viaClean);
});

test("path lists offered to a model never name a never-read path, even from a raw tree", () => {
  const list = selectRepoPaths({ tree: ALL_PATHS, treeTruncated: false, plannedPaths: null, title: "patient globals env adt", keywords: ["patient", "globals"] });
  const block = buildRepoPathBlock(list, false) ?? "";
  const ranked = rankCandidatePaths(ALL_PATHS, ["patient", "globals", "env", "kernel", "data", "db"]);
  const fromGraph = buildCandidatesFromGraph(readableGraph(graphOver(ALL_PATHS)), ["patient", "globals", "kernel", "log", "data"]);
  const scan = discoverFiles(readableGraph(graphOver(ALL_PATHS)), []);
  const deps = discover(ALL_PATHS);
  const candidates = ["Packages/Kernel/Globals/3.05+LOG.txt", "env", "data/app.sqlite4", "inbound/adt.hl8"].flatMap((m) => pathCandidates(m, ALL_PATHS));
  const prompt = buildPrompt(
    { title: "Fix patient lookup", description: "", acceptanceCriteria: [], fileList: block } as never,
    "",
    { language: "go" } as never,
  );
  for (const p of PATH_NEVER) {
    assert.ok(!list.lines.includes(p), `path list offers ${p}`);
    assert.ok(!block.includes(p), `path block offers ${p}`);
    assert.ok(!prompt.includes(p), `generation prompt names ${p}`);
    assert.ok(!candidates.includes(p), `path repair offers ${p}`);
    assert.ok(!ranked.some((c) => c.path === p), `planner keyword candidates offer ${p}`);
    assert.ok(!fromGraph.some((c) => c.path === p), `planner graph candidates offer ${p}`);
    assert.ok(!scan.paths.includes(p), `scan selects ${p}`);
    assert.ok(![...deps.manifests, ...deps.hints].some((m) => m.path === p), `dependency read selects ${p}`);
  }
});

test("stack detection and UI style extraction read no never-read file", async () => {
  const reader = async (p: string) => (await git.fetchFileWithSha(p))?.content ?? "";
  const profile = await detectStack(await git.fetchFilePaths(), reader);
  assertClean("stack profile", profile);
  const ui = await extractUiStyle({ tree: await git.fetchFilePaths(), read: (p) => git.fetchFileWithSha(p).catch(() => null) });
  assertClean("ui style profile", ui);
});

test("a generated change touching a never-read file is refused for that file only", async () => {
  const ops: FileOp[] = [
    { op: "create", path: ".env.local", content: `A=${M("env")}` },
    { op: "edit", path: "Packages/Kernel/Globals/3.05+LOG.zwr", hunks: [{ search: "x", replace: "y" }] },
    { op: "delete", path: "data/app.sqlite" },
    { op: "edit", path: "src/patient/dpt.go", hunks: [{ search: "^DPT(1,0)", replace: "^DPT(2,0)" }] },
    { op: "create", path: "fixtures/adt.txt", content: `MSH|^~\\&|A|B|C\nPID|1||${M("hl7")}` },
    { op: "edit", path: "src/patient/patient.ts", hunks: [{ search: "= 1;", replace: "= 2;" }] },
    { op: "create", path: "src/patient/new.ts", content: "export const n = 1;\n" },
  ] as FileOp[];
  const reader = (p: string) => git.fetchFileWithSha(p);
  const { files, valid } = await resolveFileOps(ops, reader, undefined, undefined, { exists: async (p) => p in FILES });
  assert.equal(valid, false);
  const byPath = Object.fromEntries(files.map((f) => [f.filePath, f]));
  for (const p of [".env.local", "Packages/Kernel/Globals/3.05+LOG.zwr", "data/app.sqlite", "src/patient/dpt.go", "fixtures/adt.txt"]) {
    assert.equal(byPath[p].applyStatus, "failed", p);
    assert.ok(byPath[p].applyDetail?.neverRead, p);
    assert.equal(byPath[p].content, "", p);
    assert.equal(byPath[p].hunks, null, p);
    assert.match(byPath[p].applyError ?? "", /never reads or changes/);
  }
  assert.equal(byPath["src/patient/patient.ts"].applyStatus, "applied");
  assert.equal(byPath["src/patient/patient.ts"].content, "export const patient = 2;\n");
  assert.equal(byPath["src/patient/new.ts"].applyStatus, "applied");
  assertClean("stored suggestion files", files);
});

test("the secrets check never reads a never-read file", () => {
  const r = checkAddedLines([
    { filePath: ".env", op: "create", content: `AWS=AKIA${M("env")}`, diff: null },
    { filePath: "data/app.db", op: "create", content: M("db"), diff: null },
  ] as never);
  assert.deepEqual(r.notChecked.map((n) => n.reason), ["env_file", "never_read"]);
  assertClean("secrets result", r);
});

test("an upload of never-read content is refused without echoing it", async () => {
  for (const name of ["inbound.txt", "notes.md", "export.csv"]) {
    const text = name === "export.csv" ? NEVER["Packages/Kernel/Globals/3.05+LOG.zwr"] : NEVER["inbound/adt.hl7"];
    await assert.rejects(parseDocument(Buffer.from(text), name), (err: unknown) => {
      assert.ok(err instanceof DocumentParseError);
      assertClean("upload error", (err as Error).message);
      return true;
    });
  }
});

test("no log line written by any reader above holds a marker", () => {
  assertClean("logs", logged.join("\n"));
});
