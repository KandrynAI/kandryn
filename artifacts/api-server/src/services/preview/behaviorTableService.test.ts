import { test } from "node:test";
import assert from "node:assert/strict";
import { describeFailure } from "../failureCopy.js";
import type { BehaviorTable, ChangePreview } from "../../../../../shared/types/changePreview.js";

// behaviorTableService imports @workspace/db, which throws at load without a
// DATABASE_URL. Every test injects its own store, so the pool never connects.
process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/test";

const { requestBehaviorTable, publicTable, publicBehaviorPreview } = await import("./behaviorTableService.js");
type Deps = import("./behaviorTableService.js").BehaviorDeps;
const { computeFileDiff } = await import("../diffService.js");
const { throwIfDeclined } = await import("../failureCopy.js");
const { PREPARING_STALE_MS, BEHAVIOR_CALL_BUDGET_MS } = await import("./behaviorTableCore.js");

/**
 * The behavior table route's behaviour, with the database and the model
 * injected out. The claim's SQL is exercised against a real Postgres in
 * scripts/preview-verify/behaviorClaim.ts; here the in-memory store applies
 * the same rule so the request logic around it can be pinned.
 */

const OWNER = "owner_1";
const T0 = new Date("2026-12-11T10:00:00.000Z");
const BEFORE_SRC = "export function days(a: number, b: number) { return b - a; }";
const AFTER_SRC = "export function days(a: number, b: number, paused = 0) { return b - a - paused; }";

function preview(table?: BehaviorTable, withBehavior = true): ChangePreview {
  return {
    version: 1,
    generatedAt: T0.toISOString(),
    kinds: [
      ...(withBehavior
        ? [{ kind: "behavior" as const, files: [{ path: "src/days.ts", op: "edit" as const, rule: "behavior.source" }], detail: table ? { table } : null }]
        : []),
      { kind: "ui", files: [{ path: "src/Card.tsx", op: "edit", rule: "ui.component_file" }], detail: null },
    ],
    ignored: [],
    unclassified: [],
  };
}

const GOOD_REPLY = JSON.stringify({
  rows: [
    {
      scenario: "Referred Mar 1, authorized Mar 6, first service Mar 10",
      before: { value: "9 days", basis: "expected" },
      after: { value: "4 days", basis: "expected" },
      criterion: 1,
      files: ["src/days.ts"],
    },
    {
      scenario: "Same case, client asked to delay 2 days",
      before: { value: null, basis: "unknown", note: "The earlier version did not record delays." },
      after: { value: "2 days", basis: "expected" },
      criterion: 2,
      files: ["src/days.ts"],
    },
  ],
  assumptions: ["Dates are calendar days."],
});

interface World {
  stored?: BehaviorTable;
  withBehavior?: boolean;
  replies?: Array<{ text: string; stopReason?: string | null }>;
  files?: Awaited<ReturnType<Deps["loadFiles"]>>;
  ac?: string | null;
  testCases?: unknown;
}

function world(over: Partial<Deps> & World = {}) {
  let current = preview(over.stored, over.withBehavior ?? true);
  let now = T0;
  const calls: string[] = [];
  const timeouts: number[] = [];
  const claims: string[] = [];
  const replies = over.replies ?? [{ text: GOOD_REPLY }];
  const kindIndex = () => current.kinds.findIndex((k) => k.kind === "behavior");
  const tableOf = () => (kindIndex() >= 0 ? ((current.kinds[kindIndex()].detail?.table ?? null) as BehaviorTable | null) : null);
  const setTable = (t: BehaviorTable) => {
    const i = kindIndex();
    const kinds = [...current.kinds];
    kinds[i] = { ...kinds[i], detail: { ...(kinds[i].detail ?? {}), table: t } };
    current = { ...current, kinds };
  };
  const deps: Deps = {
    now: () => now,
    loadRun: async (id) => (id === 1 ? ({ id: 1, userId: OWNER, projectId: 9, workItemId: 4, agentKeySource: "workspace" } as never) : null),
    loadSuggestion: async (runId, sid) => (runId === 1 && sid === 5 ? { id: 5, preview: current, testCases: over.testCases ?? [] } : null),
    loadFiles: async () =>
      over.files ?? [{ path: "src/days.ts", op: "edit", content: AFTER_SRC, diff: computeFileDiff(BEFORE_SRC, AFTER_SRC).hunks, applyStatus: "applied" }],
    loadWorkItem: async () => ({
      title: "Days to first service",
      acceptanceCriteria: over.ac === undefined ? "1. Count from authorization\n2. Delays are not counted\n3. No date, no value" : over.ac,
    }),
    // The SQL's rule, in memory: no fresh claim; without redo, no ready table.
    claim: async (_id, requestedAt, redo, staleBefore) => {
      if (kindIndex() < 0) return false;
      const t = tableOf();
      if (t?.status === "preparing" && (t.requestedAt ?? "") >= staleBefore) return false;
      if (!redo && t?.status === "ready") return false;
      claims.push(requestedAt);
      setTable({ status: "preparing", requestedAt, criteria: [], rows: [], uncovered: [], assumptions: [], filesRead: [], notRead: [] });
      return true;
    },
    complete: async (_id, requestedAt, record) => {
      const t = tableOf();
      if (t?.status !== "preparing" || t.requestedAt !== requestedAt) return false;
      setTable(record);
      return true;
    },
    canPrepare: async () => true,
    resolveKey: async () => ({ key: "sk-test", refusal: null }),
    callModel: async (_key, prompt, timeoutMs) => {
      calls.push(prompt);
      timeouts.push(timeoutMs);
      const r = replies[Math.min(calls.length - 1, replies.length - 1)];
      return { text: r.text, stopReason: r.stopReason ?? "end_turn" };
    },
    ...over,
  };
  return {
    deps,
    calls,
    timeouts,
    claims,
    table: tableOf,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

const req = (over: Partial<Parameters<typeof requestBehaviorTable>[0]> = {}) => ({
  runId: 1,
  suggestionId: 5,
  userId: OWNER,
  mayAct: true,
  redo: false,
  ...over,
});

const tableBody = (body: unknown) => (body as { table: ReturnType<typeof publicTable> }).table;

test("route: the owner gets 200 with the table, stored with its criteria, rows and uncovered list", async () => {
  const w = world();
  const res = await requestBehaviorTable(req(), w.deps);
  assert.equal(res.status, 200);
  assert.equal(w.calls.length, 1);
  const t = tableBody(res.body);
  assert.equal(t.status, "ready");
  assert.deepEqual(t.criteria.map((c) => c.n), [1, 2, 3]);
  assert.equal(t.rows.length, 2);
  assert.deepEqual(t.rows[1].before, { value: null, basis: "unknown", note: "The earlier version did not record delays." });
  assert.deepEqual(t.uncovered, [3]);
  assert.deepEqual(t.filesRead, ["src/days.ts"]);
  assert.deepEqual(t.assumptions, ["Dates are calendar days."]);
  assert.equal(w.table()?.status, "ready");
});

test("route: a caller who does not work on the project gets 404; nothing is claimed or called (TA-5)", async () => {
  const w = world();
  const res = await requestBehaviorTable(req({ userId: "outsider", mayAct: false }), w.deps);
  assert.equal(res.status, 404);
  assert.equal(w.claims.length, 0);
  assert.equal(w.calls.length, 0);
});

test("route: a suggestion that did not apply is refused with the fixed sentence, before any stored table, with no claim and no call", async () => {
  const ready: BehaviorTable = { status: "ready", requestedAt: T0.toISOString(), criteria: [], rows: [], uncovered: [], assumptions: [], filesRead: [], notRead: [] };
  const w = world({
    stored: ready,
    files: [{ path: "src/days.ts", op: "edit", content: "", diff: null, applyStatus: "failed" }],
  });
  const res = await requestBehaviorTable(req(), w.deps);
  assert.equal(res.status, 409);
  assert.equal((res.body as { error: string }).error, "This suggestion did not apply, so there is no behavior to describe.");
  assert.equal(w.claims.length, 0);
  assert.equal(w.calls.length, 0);
});

test("route: a suggestion with no behavior kind is refused, with no claim and no call", async () => {
  const w = world({ withBehavior: false });
  const res = await requestBehaviorTable(req(), w.deps);
  assert.equal(res.status, 409);
  assert.equal((res.body as { failure: { code: string } }).failure.code, "behavior_no_kind");
  assert.equal(w.claims.length, 0);
  assert.equal(w.calls.length, 0);
});

test("route: no file with after content stores a failed table and calls nothing", async () => {
  const w = world({
    files: [{ path: "src/days.ts", op: "edit", content: "   ", diff: null, applyStatus: "applied" }],
  });
  const res = await requestBehaviorTable(req(), w.deps);
  assert.equal(res.status, 200);
  assert.equal(w.calls.length, 0);
  const t = tableBody(res.body);
  assert.equal(t.status, "failed");
  assert.equal(t.failure?.code, "behavior_no_source");
  assert.deepEqual(t.notRead, [{ path: "src/days.ts", reason: "unreadable" }]);
});

test("route: a stored table is served without a call; redo replaces it", async () => {
  const w = world();
  await requestBehaviorTable(req(), w.deps);
  const again = await requestBehaviorTable(req(), w.deps);
  assert.equal(again.status, 200);
  assert.equal(w.calls.length, 1);
  w.advance(1000);
  const redo = await requestBehaviorTable(req({ redo: true }), w.deps);
  assert.equal(redo.status, 200);
  assert.equal(w.calls.length, 2);
  assert.equal(w.claims.length, 2);
});

test("route: 202 while another request is preparing; a stale claim is reclaimed", async () => {
  const preparing: BehaviorTable = { status: "preparing", requestedAt: T0.toISOString(), criteria: [], rows: [], uncovered: [], assumptions: [], filesRead: [], notRead: [] };
  const w = world({ stored: preparing });
  const busy = await requestBehaviorTable(req(), w.deps);
  assert.equal(busy.status, 202);
  assert.equal(w.calls.length, 0);
  w.advance(PREPARING_STALE_MS + 1);
  const taken = await requestBehaviorTable(req(), w.deps);
  assert.equal(taken.status, 200);
  assert.equal(w.calls.length, 1);
  assert.equal(tableBody(taken.body).status, "ready");
});

test("route: two simultaneous requests make one call", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const w = world();
  const original = w.deps.callModel;
  w.deps.callModel = async (k, p, t) => {
    await gate;
    return original(k, p, t);
  };
  const first = requestBehaviorTable(req(), w.deps);
  // Let the first request reach its call.
  await new Promise((r) => setImmediate(r));
  const second = await requestBehaviorTable(req(), w.deps);
  release();
  const done = await first;
  assert.equal(second.status, 202);
  assert.equal(done.status, 200);
  assert.equal(w.calls.length, 1);
  assert.equal(w.claims.length, 1);
});

test("route: no agent key is 424 with no claim and no call", async () => {
  const w = world({ resolveKey: async () => ({ key: undefined, refusal: describeFailure("workspace_model_missing") }) });
  const res = await requestBehaviorTable(req(), w.deps);
  assert.equal(res.status, 424);
  assert.equal(w.claims.length, 0);
  assert.equal(w.calls.length, 0);
});

test("route: a reply cut off at the ceiling is stored as too large, never in part, and not retried", async () => {
  const w = world({ replies: [{ text: GOOD_REPLY.slice(0, 200), stopReason: "max_tokens" }] });
  const res = await requestBehaviorTable(req(), w.deps);
  const t = tableBody(res.body);
  assert.equal(t.status, "too_large");
  assert.equal(t.failure?.code, "behavior_too_large");
  assert.deepEqual(t.rows, []);
  assert.equal(w.calls.length, 1);
});

test("route: a format failure is retried once with the reminder; two failures store unreadable", async () => {
  const w = world({ replies: [{ text: "Sure! Here it is." }, { text: "still not json" }] });
  const res = await requestBehaviorTable(req(), w.deps);
  assert.equal(w.calls.length, 2);
  assert.match(w.calls[1], /Reply with the JSON object only\.$/);
  assert.equal(tableBody(res.body).failure?.code, "behavior_unreadable");

  const ok = world({ replies: [{ text: "nope" }, { text: GOOD_REPLY }] });
  const res2 = await requestBehaviorTable(req(), ok.deps);
  assert.equal(tableBody(res2.body).status, "ready");
});

test("route: the call and its retry share one budget, and no retry starts with too little left", async () => {
  const w = world({ replies: [{ text: "nope" }, { text: GOOD_REPLY }] });
  const original = w.deps.callModel;
  w.deps.callModel = async (k, p, t) => {
    const r = await original(k, p, t);
    w.advance(BEHAVIOR_CALL_BUDGET_MS - 10_000);
    return r;
  };
  const res = await requestBehaviorTable(req(), w.deps);
  assert.equal(w.calls.length, 1);
  assert.equal(w.timeouts[0], BEHAVIOR_CALL_BUDGET_MS);
  assert.equal(tableBody(res.body).failure?.code, "behavior_unreadable");
});

test("route: every row failing the checks stores failed with the fixed code", async () => {
  const reply = JSON.stringify({ rows: [{ scenario: "x", before: { value: "1", basis: "expected" }, after: { value: "2", basis: "expected" }, criterion: 1, files: ["src/elsewhere.ts"] }] });
  const w = world({ replies: [{ text: reply }] });
  const t = tableBody((await requestBehaviorTable(req(), w.deps)).body);
  assert.equal(t.status, "failed");
  assert.equal(t.failure?.code, "behavior_no_rows");
  assert.deepEqual(t.failure && { sentence: t.failure.sentence }, {
    sentence: "No scenario could be stated from this change and its acceptance criteria.",
  });
});

test("route: a work item with no acceptance criteria still gets a table, with no criteria and nothing uncovered", async () => {
  const reply = JSON.stringify({
    rows: [{ scenario: "Authorized Mar 6, served Mar 10", before: { value: "9 days", basis: "expected" }, after: { value: "4 days", basis: "expected" }, criterion: null, files: ["src/days.ts"] }],
  });
  const w = world({ ac: null, replies: [{ text: reply }] });
  const t = tableBody((await requestBehaviorTable(req(), w.deps)).body);
  assert.equal(t.status, "ready");
  assert.deepEqual(t.criteria, []);
  assert.deepEqual(t.uncovered, []);
  assert.match(w.calls[0], /This work item has no acceptance criteria\./);
});

test("route: existing test cases go in as extra input", async () => {
  const w = world({ testCases: [{ id: "t1", title: "Delay excluded", given: "a delay", when: "it runs", then: "2 days excluded" }] });
  await requestBehaviorTable(req(), w.deps);
  assert.match(w.calls[0], /Test cases written earlier for this change/);
  assert.match(w.calls[0], /Delay excluded\. Given a delay/);
});

test("route: a model the workspace key cannot use is reported for a workspace admin", async () => {
  const w = world({
    callModel: async () => {
      throw Object.assign(new Error("model: not_found_error"), { status: 404 });
    },
  });
  const t = tableBody((await requestBehaviorTable(req(), w.deps)).body);
  assert.equal(t.failure?.code, "model_no_access");
});

test("public: a stale preparing claim reads as timed out; a failure code becomes its sentence", () => {
  const stale: BehaviorTable = { status: "preparing", requestedAt: T0.toISOString(), criteria: [], rows: [], uncovered: [], assumptions: [], filesRead: [], notRead: [] };
  const later = new Date(T0.getTime() + PREPARING_STALE_MS + 1);
  const p = publicTable(stale, later);
  assert.equal(p.status, "failed");
  assert.equal(p.failure?.code, "behavior_timed_out");
  assert.equal(publicTable(stale, T0).status, "preparing");
  const failed = publicTable({ ...stale, status: "failed", failure: { code: "behavior_failed" } }, T0);
  assert.deepEqual(failed.failure, { code: "behavior_failed", sentence: "The behavior table could not be prepared.", action: "Try again." });
});

test("public: only the behavior kind's table is touched", () => {
  const failed: BehaviorTable = { status: "failed", requestedAt: T0.toISOString(), criteria: [], rows: [], uncovered: [], assumptions: [], filesRead: [], notRead: [], failure: { code: "behavior_failed" } };
  const p = preview(failed);
  const out = publicBehaviorPreview(p, T0)!;
  assert.equal(((out.kinds[0].detail as unknown as { table: { failure: { sentence: string } } }).table.failure.sentence), "The behavior table could not be prepared.");
  assert.equal(out.kinds[1], p.kinds[1]);
  assert.equal(publicBehaviorPreview(null), null);
});

test("route: concerns reach the stored table, likely first, apart from the rows", async () => {
  const reply = JSON.stringify({
    ...JSON.parse(GOOD_REPLY),
    concerns: [
      { text: "The link points to a page that is not in this change.", files: ["src/days.ts"], severity: "check" },
      { text: "The change may not build.", files: ["src/days.ts"], severity: "likely" },
      { text: "Cites nothing we sent.", files: ["src/elsewhere.ts"], severity: "likely" },
    ],
  });
  const w = world({ replies: [{ text: reply }] });
  const t = tableBody((await requestBehaviorTable(req(), w.deps)).body);
  assert.equal(t.status, "ready");
  assert.equal(t.rows.length, 2);
  assert.deepEqual(t.concerns?.map((c) => [c.severity, c.text]), [
    ["likely", "The change may not build."],
    ["check", "The link points to a page that is not in this change."],
  ]);
  assert.match(w.calls[0], /Developer observations a reviewer should check before committing go in "concerns"/);
});

test("B5: a declined reply is behavior_declined, with an action that fits a table, and no retry", async () => {
  let calls = 0;
  const w = world({
    callModel: async () => {
      calls += 1;
      throwIfDeclined({ type: "message", role: "assistant", content: [], stop_reason: "refusal", stop_sequence: null });
      return { text: "", stopReason: "refusal" };
    },
  });
  const t = tableBody((await requestBehaviorTable(req(), w.deps)).body);
  assert.equal(calls, 1);
  assert.equal(t.failure?.code, "behavior_declined");
  assert.equal(t.failure?.sentence, "The agent declined this request.");
  assert.equal(t.failure?.action, "Review the change in the code instead.");
});
