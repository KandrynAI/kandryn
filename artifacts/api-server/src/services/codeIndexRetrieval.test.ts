import { test } from "node:test";
import assert from "node:assert/strict";
import type { GraphifyGraph } from "../../../../shared/types/graphifyGraph.js";
import type { PlanCandidateFile } from "../../../../shared/types/changePlan.js";
import { STACK_VALUES } from "../../../../shared/types/stack.js";

// The modules import @workspace/db, which throws at load without a URL. No
// test here reaches the pool: a repository that is not M is answered before
// any query.
process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/test";
const { chooseCandidates, rankCandidatePaths, buildCandidatesFromGraph } = await import("./planningService.js");
const { candidatesFromFinder, findRoutinesForRun, finderQuery } = await import("./codeIndexRetrieval.js");

const TREE = ["src/orders/OrderService.ts", "src/orders/OrderDto.ts", "src/billing/Invoice.ts", "lib/ORDERS.m", "README.md"];
const KEYWORDS = ["order", "service"];
const GRAPH: GraphifyGraph = {
  nodes: [{ id: "a", label: "OrderService", fileType: "code", sourceFile: "src/orders/OrderService.ts", sourceLocation: "src/orders/OrderService.ts:3" }],
  edges: [],
  metadata: { files: 1, nodes: 1, edges: 0 },
};
const INDEXED: PlanCandidateFile[] = [{ path: "lib/ORDERS.m", symbols: [], source: "code_index", score: 99 }];
const fresh = new Date().toISOString();

const others = STACK_VALUES.language.filter((l) => l !== "m");

test("no change for every other stack: the index's candidates are ignored, keyword path", () => {
  assert.ok(others.length >= 6);
  for (const language of others) {
    const stack = { language } as never;
    const base = { stack, tree: TREE, keywords: KEYWORDS, graph: null, graphStatus: null, graphBuiltAt: null };
    const today = { candidates: rankCandidatePaths(TREE, KEYWORDS), retrievalMode: "keyword" };
    assert.deepEqual(chooseCandidates(base), today, language);
    assert.deepEqual(chooseCandidates({ ...base, codeIndexCandidates: INDEXED }), today, language);
  }
});

test("no change for every other stack: the graph path when the graph is servable", () => {
  for (const language of others) {
    const stack = { language } as never;
    const base = { stack, tree: TREE, keywords: KEYWORDS, graph: GRAPH, graphStatus: "succeeded", graphBuiltAt: fresh };
    const today = { candidates: buildCandidatesFromGraph(GRAPH, KEYWORDS), retrievalMode: "graph" };
    assert.deepEqual(chooseCandidates({ ...base, codeIndexCandidates: INDEXED }), today, language);
  }
  // A stack the code does not know, and no stack at all, take today's path too.
  for (const stack of [null, { language: "cobol" }, {}] as never[]) {
    assert.equal(chooseCandidates({ stack, tree: TREE, keywords: KEYWORDS, graph: null, graphStatus: null, graphBuiltAt: null, codeIndexCandidates: INDEXED }).retrievalMode, "keyword");
  }
});

test("no change for every other stack: a run never asks the routine index", async () => {
  for (const language of others) {
    assert.equal(await findRoutinesForRun({ id: 1, userId: "u", stackProfile: { language } }, { title: "Fix ORDERS" }), null, language);
  }
  assert.equal(await findRoutinesForRun({ id: 1, userId: "u", stackProfile: null }, { title: "x" }), null);
});

test("an M repository with an index takes the index's candidates; without one, today's path", () => {
  const stack = { language: "m" } as never;
  const base = { stack, tree: TREE, keywords: KEYWORDS, graph: null, graphStatus: null, graphBuiltAt: null };
  assert.deepEqual(chooseCandidates({ ...base, codeIndexCandidates: INDEXED }), { candidates: INDEXED, retrievalMode: "code_index" });
  assert.equal(chooseCandidates({ ...base, codeIndexCandidates: [] }).retrievalMode, "keyword");
  assert.equal(chooseCandidates(base).retrievalMode, "keyword");
});

test("found routines become candidates: path, finder score, source code_index", () => {
  const c = candidatesFromFinder([
    { name: "ORDERS", path: "lib/ORDERS.m", package: null, score: 12.5, reasons: [], doNotModify: false, compiled: false, testUnit: false },
  ]);
  assert.deepEqual(c, [{ path: "lib/ORDERS.m", symbols: [], source: "code_index", score: 12.5 }]);
  assert.equal(finderQuery({ title: "T", description: "D", acceptanceCriteria: ["A"] }), "T\nD\nA");
});
