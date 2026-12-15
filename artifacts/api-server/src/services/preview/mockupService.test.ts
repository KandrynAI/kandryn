import { test } from "node:test";
import assert from "node:assert/strict";
import { describeFailure } from "../failureCopy.js";
import type { ChangePreview, ScreenMockup } from "../../../../../shared/types/changePreview.js";

// mockupService imports @workspace/db, which throws at load without a
// DATABASE_URL. Every test injects its own store, so the pool never connects.
process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/test";

const { requestScreenMockup, publicMockup, publicPreviewDetail, usableProfile } = await import("./mockupService.js");
const { throwIfDeclined } = await import("../failureCopy.js");
type Deps = import("./mockupService.js").MockupDeps;
const { computeFileDiff } = await import("../diffService.js");

/**
 * The screen mockup route's behaviour, with the database, the repository and
 * the model injected out. The claim's SQL is exercised against a real
 * Postgres in scripts/preview-verify/mockupClaim.ts; here the in-memory store
 * applies the same rule so the request logic around it can be pinned.
 */

const OWNER = "owner_1";
const T0 = new Date("2026-12-10T10:00:00.000Z");

function preview(mockup?: ScreenMockup): ChangePreview {
  return {
    version: 1,
    generatedAt: T0.toISOString(),
    kinds: [
      { kind: "behavior", files: [{ path: "src/Card.tsx", op: "edit", rule: "behavior.code" }], detail: null },
      {
        kind: "ui",
        files: [{ path: "src/Card.tsx", op: "edit", rule: "ui.component_file" }],
        detail: mockup ? { mockup } : null,
      },
    ],
    ignored: [],
    unclassified: [],
  };
}

const GOOD_REPLY = JSON.stringify({
  screens: [
    {
      path: "src/Card.tsx",
      before: { bodyHtml: '<div style="background: var(--card)">Alex Sample</div>' },
      after: { bodyHtml: '<div style="background: var(--card)"><b>Alex Sample</b></div>' },
      assumptions: ["The card is shown with one order."],
      unreadable: [],
    },
  ],
});

function world(over: Partial<Deps> & { stored?: ScreenMockup; replies?: Array<{ text: string; stopReason?: string | null }> } = {}) {
  let current = preview(over.stored);
  let now = T0;
  const calls: string[] = [];
  const claims: string[] = [];
  const replies = over.replies ?? [{ text: GOOD_REPLY }];
  const mockupOf = () => (current.kinds[1].detail?.mockup ?? null) as ScreenMockup | null;
  const setMockup = (m: ScreenMockup) => {
    current = { ...current, kinds: [current.kinds[0], { ...current.kinds[1], detail: { ...(current.kinds[1].detail ?? {}), mockup: m } }] };
  };
  const deps: Deps = {
    now: () => now,
    loadRun: async (id) => (id === 1 ? ({ id: 1, userId: OWNER, projectId: 9, repositoryId: 3 } as never) : null),
    loadSuggestion: async (runId, sid) => (runId === 1 && sid === 5 ? { id: 5, preview: current } : null),
    loadFiles: async () => [
      { path: "src/Card.tsx", op: "edit", content: "export function Card() { return <b>x</b>; }", diff: computeFileDiff("export function Card() { return <i>x</i>; }", "export function Card() { return <b>x</b>; }").hunks, applyStatus: "applied" },
    ],
    // The SQL's rule, in memory: no fresh drawing; without redraw, no ready one.
    claim: async (_id, requestedAt, redraw, staleBefore) => {
      const m = mockupOf();
      if (m?.status === "drawing" && (m.requestedAt ?? "") >= staleBefore) return false;
      if (!redraw && m?.status === "ready") return false;
      claims.push(requestedAt);
      setMockup({ status: "drawing", requestedAt, screens: [], notDrawn: [], contextFiles: [] });
      return true;
    },
    complete: async (_id, requestedAt, record) => {
      const m = mockupOf();
      if (m?.status !== "drawing" || m.requestedAt !== requestedAt) return false;
      setMockup(record);
      return true;
    },
    canDraw: async () => true,
    resolveKey: async () => ({ key: "sk-test", refusal: null }),
    loadProfile: async () =>
      ({
        status: "ready",
        enabled: true,
        tokens: { colors: [{ name: "--card", value: "#fff", scope: ":root", source: { file: "src/index.css", line: 1 } }], typography: [], radius: [], spacing: [], shadows: [], other: [] },
        components: [],
        conventions: null,
        exemplars: [],
        framework: null,
      }) as never,
    openRepo: async () => ({
      fetchFilePaths: async () => ["src/index.css"],
      fetchFileWithSha: async (p: string) => (p === "src/index.css" ? { content: ":root { --card: #fff; }", sha: "s" } : null),
    }),
    callModel: async (_key, prompt) => {
      calls.push(prompt);
      const r = replies[Math.min(calls.length - 1, replies.length - 1)];
      return { text: r.text, stopReason: r.stopReason ?? "end_turn" };
    },
    ...over,
  };
  return {
    deps,
    calls,
    claims,
    mockup: mockupOf,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

const req = (over: Partial<Parameters<typeof requestScreenMockup>[0]> = {}) => ({
  runId: 1,
  suggestionId: 5,
  userId: OWNER,
  mayAct: true,
  redraw: false,
  ...over,
});

test("the owner draws: 200 with a ready drawing, stored, context recorded by path", async () => {
  const w = world();
  const r = await requestScreenMockup(req(), w.deps);
  assert.equal(r.status, 200);
  assert.equal(w.calls.length, 1);
  const m = w.mockup();
  assert.equal(m?.status, "ready");
  assert.equal(m?.screens[0].componentName, "Card");
  assert.deepEqual(m?.contextFiles, ["src/index.css"]);
  assert.equal(m?.screens[0].before?.bodyHtml, '<div style="background: var(--card)">Alex Sample</div>');
});

test("a caller who does not work on the project gets 404 and nothing is claimed or called (TA-5)", async () => {
  const w = world();
  const r = await requestScreenMockup(req({ userId: "outsider", mayAct: false }), w.deps);
  assert.equal(r.status, 404);
  assert.equal(w.claims.length, 0);
  assert.equal(w.calls.length, 0);
});

test("a stored drawing is returned with 200 and no call; redraw replaces it", async () => {
  const stored: ScreenMockup = {
    status: "ready", requestedAt: "2026-12-09T00:00:00.000Z", completedAt: "2026-12-09T00:01:00.000Z",
    screens: [], notDrawn: [], contextFiles: [],
  };
  const w = world({ stored });
  const again = await requestScreenMockup(req(), w.deps);
  assert.equal(again.status, 200);
  assert.equal(w.calls.length, 0);

  const redraw = await requestScreenMockup(req({ redraw: true }), w.deps);
  assert.equal(redraw.status, 200);
  assert.equal(w.calls.length, 1);
  assert.equal(w.mockup()?.requestedAt, T0.toISOString());
});

test("a fresh drawing answers 202; one older than three minutes is reclaimed", async () => {
  const drawing: ScreenMockup = { status: "drawing", requestedAt: T0.toISOString(), screens: [], notDrawn: [], contextFiles: [] };
  const w = world({ stored: drawing });
  w.advance(60_000);
  const busy = await requestScreenMockup(req(), w.deps);
  assert.equal(busy.status, 202);
  assert.equal(w.calls.length, 0);

  w.advance(3 * 60_000);
  const reclaimed = await requestScreenMockup(req(), w.deps);
  assert.equal(reclaimed.status, 200);
  assert.equal(w.calls.length, 1);
  assert.equal(w.mockup()?.status, "ready");
});

test("no agent key: 424 with the project's refusal in words, and no claim and no call", async () => {
  const w = world({ resolveKey: async () => ({ key: undefined, refusal: describeFailure("workspace_model_missing") }) });
  const r = await requestScreenMockup(req(), w.deps);
  assert.equal(r.status, 424);
  assert.match((r.body as { error: string }).error, /no agent credentials/);
  assert.equal((r.body as { failure?: { code: string } }).failure?.code, "workspace_model_missing");
  assert.equal(w.claims.length, 0);
  assert.equal(w.calls.length, 0);
});

test("two requests at once draw once: the second sees the claim and answers 202", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const w = world();
  const call = w.deps.callModel;
  w.deps.callModel = async (k, p, t) => {
    await gate;
    return call(k, p, t);
  };
  const first = requestScreenMockup(req(), w.deps);
  await new Promise((r) => setImmediate(r));
  const second = await requestScreenMockup(req(), w.deps);
  assert.equal(second.status, 202);
  release();
  assert.equal((await first).status, 200);
  assert.equal(w.calls.length, 1);
  assert.equal(w.claims.length, 1);
});

test("a format failure retries once, then stores mockup_unreadable", async () => {
  const fixed = world({ replies: [{ text: "not json" }, { text: GOOD_REPLY }] });
  await requestScreenMockup(req(), fixed.deps);
  assert.equal(fixed.calls.length, 2);
  assert.match(fixed.calls[1], /previous reply was not valid JSON/);
  assert.equal(fixed.mockup()?.status, "ready");

  const broken = world({ replies: [{ text: "not json" }, { text: "still not" }] });
  const r = await requestScreenMockup(req(), broken.deps);
  assert.equal(broken.calls.length, 2);
  assert.deepEqual(broken.mockup()?.failure, { code: "mockup_unreadable" });
  const body = r.body as { mockup: { status: string; failure?: { sentence: string; action: string } } };
  assert.equal(body.mockup.status, "failed");
  assert.equal(body.mockup.failure?.action, "Draw again.");
});

test("a reply cut off at the token ceiling is too large, with no retry", async () => {
  const w = world({ replies: [{ text: '{"screens":[', stopReason: "max_tokens" }] });
  await requestScreenMockup(req(), w.deps);
  assert.equal(w.calls.length, 1);
  assert.equal(w.mockup()?.status, "too_large");
  assert.deepEqual(w.mockup()?.screens, []);
});

test("a drawing that fails a safety check is rejected whole", async () => {
  const bad = GOOD_REPLY.replace("<b>Alex Sample</b>", "<img src=x onerror=alert(1)>");
  const w = world({ replies: [{ text: bad }] });
  await requestScreenMockup(req(), w.deps);
  assert.equal(w.mockup()?.status, "failed");
  assert.deepEqual(w.mockup()?.failure, { code: "mockup_rejected" });
  assert.deepEqual(w.mockup()?.screens, [], "nothing from the rejected drawing is kept");
});

test("a provider error is stored as a failure code, never its text", async () => {
  const w = world({
    callModel: async () => {
      throw Object.assign(new Error("Failed query: select * from secrets where user_id = 'u_1'"), { status: 500 });
    },
  });
  const r = await requestScreenMockup(req(), w.deps);
  assert.equal(w.mockup()?.status, "failed");
  assert.deepEqual(w.mockup()?.failure, { code: "mockup_failed" });
  assert.ok(!JSON.stringify(r.body).includes("secrets"));
});

test("a suggestion with no screens, or only stylesheets, is refused before any claim", async () => {
  const w = world({
    loadFiles: async () => [{ path: "src/a.css", op: "edit", content: ".a{}", diff: null, applyStatus: "applied" }],
  });
  w.deps.loadSuggestion = async () => ({
    id: 5,
    preview: { ...preview(), kinds: [{ kind: "ui", files: [{ path: "src/a.css", op: "edit", rule: "ui.styles" }], detail: null }] },
  });
  const r = await requestScreenMockup(req(), w.deps);
  assert.equal(r.status, 409);
  assert.equal(w.claims.length, 0);
});

test("publicMockup: a stale drawing reads as timed out; a stored code becomes the fixed copy", () => {
  const stale: ScreenMockup = { status: "drawing", requestedAt: T0.toISOString(), screens: [], notDrawn: [], contextFiles: [] };
  const p = publicMockup(stale, new Date(T0.getTime() + 4 * 60_000));
  assert.equal(p.status, "failed");
  assert.equal(p.failure?.code, "mockup_timed_out");
  assert.equal(publicMockup(stale, new Date(T0.getTime() + 60_000)).status, "drawing");

  const rejected = publicMockup({ ...stale, status: "failed", failure: { code: "mockup_rejected" } });
  assert.deepEqual(rejected.failure, {
    code: "mockup_rejected",
    sentence: "The drawing did not pass Kandryn's safety checks.",
    action: "Draw again.",
  });
  const out = publicPreviewDetail(preview({ ...stale, status: "failed", failure: { code: "nonsense" } }));
  const ui = out?.kinds.find((k) => k.kind === "ui");
  assert.equal((ui?.detail as { mockup: { failure: { code: string } } }).mockup.failure.code, "unknown");
});

// --- Fixes from the first real drawing (run 50) ------------------------------

test("a suggestion that did not apply is refused with 409 and the fixed copy: no claim, no call", async () => {
  // What resolveFileOps stores for an edit that did not apply: empty content, no diff.
  const unapplied = async () => [
    { path: "src/Card.tsx", op: "edit", content: "", diff: null, applyStatus: "failed" },
  ];
  const w = world({ loadFiles: unapplied });
  const r = await requestScreenMockup(req(), w.deps);
  assert.equal(r.status, 409);
  const body = r.body as { error: string; failure?: { code: string; sentence: string; action: string } };
  assert.equal(body.error, "This suggestion did not apply, so there is no screen to draw.");
  assert.equal(body.failure?.code, "mockup_not_applicable");
  assert.equal(body.failure?.action, "Select a suggestion that applied, or re-run this item.");
  assert.equal(w.claims.length, 0);
  assert.equal(w.calls.length, 0);

  // Refused even when a drawing was stored for it before this check existed.
  const stored: ScreenMockup = { status: "ready", requestedAt: T0.toISOString(), screens: [], notDrawn: [], contextFiles: [] };
  const again = world({ loadFiles: unapplied, stored });
  assert.equal((await requestScreenMockup(req(), again.deps)).status, 409);
  assert.equal(again.calls.length, 0);
});

test("a screen with empty after-content is listed, never sent: no call, failed with the fixed reason", async () => {
  const w = world({
    loadFiles: async () => [{ path: "src/Card.tsx", op: "edit", content: "  \n", diff: null, applyStatus: "applied" }],
  });
  const r = await requestScreenMockup(req(), w.deps);
  assert.equal(r.status, 200);
  assert.equal(w.calls.length, 0, "no agent call is spent on an empty file");
  assert.equal(w.mockup()?.status, "failed");
  assert.deepEqual(w.mockup()?.failure, { code: "mockup_no_source" });
  assert.deepEqual(w.mockup()?.notDrawn, [{ path: "src/Card.tsx", reason: "no_source" }]);
});

test("an edit whose earlier version cannot be rebuilt is not drawn as new", async () => {
  const twoScreens = (current: ChangePreview): ChangePreview => ({
    ...current,
    kinds: [
      current.kinds[0],
      {
        ...current.kinds[1],
        files: [
          { path: "src/Card.tsx", op: "edit", rule: "ui.component_file" },
          { path: "src/New.tsx", op: "create", rule: "ui.component_file" },
        ],
      },
    ],
  });
  const reply = JSON.stringify({
    screens: [{ path: "src/New.tsx", before: null, after: { bodyHtml: "<div>Alex Sample</div>" }, assumptions: [], unreadable: [] }],
  });
  const w = world({
    replies: [{ text: reply }],
    loadFiles: async () => [
      // An edit stored with no diff (before 0024): its before cannot be rebuilt.
      { path: "src/Card.tsx", op: "edit", content: "export function Card() { return <b>x</b>; }", diff: null, applyStatus: "applied" },
      { path: "src/New.tsx", op: "create", content: "export function New() { return <i>n</i>; }", diff: null, applyStatus: "applied" },
    ],
  });
  const load = w.deps.loadSuggestion;
  w.deps.loadSuggestion = async (runId, sid) => {
    const s = await load(runId, sid);
    return s ? { ...s, preview: twoScreens(s.preview as ChangePreview) } : null;
  };
  await requestScreenMockup(req(), w.deps);
  assert.equal(w.calls.length, 1);
  assert.doesNotMatch(w.calls[0], /## Screen src\/Card\.tsx/, "the edit is not sent at all");
  assert.match(w.calls[0], /## Screen src\/New\.tsx \(new in this change: before is null\)/);
  const m = w.mockup();
  assert.equal(m?.status, "ready");
  assert.deepEqual(m?.notDrawn, [{ path: "src/Card.tsx", reason: "no_before" }]);
  assert.equal(m?.screens.length, 1);
  assert.equal(m?.screens[0].path, "src/New.tsx");
  assert.equal(m?.screens[0].before, null);
  assert.equal(m?.screens[0].isNew, true);
});

test("an edit with a rebuildable before is stored as not new", async () => {
  const w = world();
  await requestScreenMockup(req(), w.deps);
  assert.equal(w.mockup()?.screens[0].isNew, false);
  assert.notEqual(w.mockup()?.screens[0].before, null);
});

// ---------------------------------------------------------------------------
// NEXT 3
// ---------------------------------------------------------------------------

/** A declined reply exactly as the Anthropic SDK returns it: HTTP 200, a normal message, stop_reason "refusal". */
const DECLINED_MESSAGE = {
  id: "msg_01",
  type: "message",
  role: "assistant",
  model: "a-model",
  content: [],
  stop_reason: "refusal",
  stop_sequence: null,
  stop_details: { type: "refusal", category: "cyber", explanation: null },
  usage: { input_tokens: 1200, output_tokens: 0 },
};

test("B5: a declined reply is stored as mockup_declined, with no retry and no reply text", async () => {
  let calls = 0;
  const w = world({
    callModel: async () => {
      calls += 1;
      // What callModelDefault does with the SDK's reply.
      throwIfDeclined(DECLINED_MESSAGE);
      return { text: "", stopReason: "refusal" };
    },
  });
  const r = await requestScreenMockup(req(), w.deps);
  assert.equal(calls, 1);
  assert.deepEqual(w.mockup()?.failure, { code: "mockup_declined" });
  const body = r.body as { mockup: { failure?: { sentence: string; action: string } } };
  assert.equal(body.mockup.failure?.sentence, "The agent declined this request.");
  assert.equal(body.mockup.failure?.action, "Review these screens in the code changes instead.");
});

test("B6: a disabled or unfinished profile is no profile: no tokens are offered and none survive", async () => {
  for (const profile of [
    { status: "ready", enabled: false },
    { status: "extracting", enabled: true },
    { status: "failed", enabled: true },
  ]) {
    const w = world({
      loadProfile: async () =>
        ({
          ...profile,
          tokens: { colors: [{ name: "--card", value: "#fff", scope: ":root", source: { file: "src/index.css", line: 1 } }], typography: [], radius: [], spacing: [], shadows: [], other: [] },
          components: [],
          conventions: null,
          exemplars: [],
          framework: null,
        }) as never,
    });
    await requestScreenMockup(req(), w.deps);
    assert.match(w.calls[0], /No design tokens are available\. Use plain neutral values\./, JSON.stringify(profile));
    // The reply's var(--card) is unknown without a profile, so it is dropped.
    assert.ok(!w.mockup()?.screens[0].after.bodyHtml.includes("var(--card)"), JSON.stringify(profile));
  }
  assert.equal(usableProfile({ status: "ready", enabled: true })?.status, "ready");
  assert.equal(usableProfile({ status: "ready", enabled: false }), null);
  assert.equal(usableProfile({ status: "pending", enabled: true }), null);
  assert.equal(usableProfile(null), null);
});

test("B8: the call and its retry share one 170-second budget", async () => {
  const timeouts: number[] = [];
  const w = world();
  w.deps.callModel = async (_k, _p, timeoutMs) => {
    timeouts.push(timeoutMs);
    w.advance(100_000); // the first reply is slow and unreadable
    return { text: "not json", stopReason: "end_turn" };
  };
  await requestScreenMockup(req(), w.deps);
  assert.equal(timeouts[0], 170_000);
  assert.equal(timeouts[1], 70_000, "the retry gets what is left, not a fresh 170 s");
  assert.deepEqual(w.mockup()?.failure, { code: "mockup_unreadable" });

  // With less than 20 s left, no retry is started.
  const slow = world();
  let n = 0;
  slow.deps.callModel = async () => {
    n += 1;
    slow.advance(160_000);
    return { text: "not json", stopReason: "end_turn" };
  };
  await requestScreenMockup(req(), slow.deps);
  assert.equal(n, 1);
  assert.deepEqual(slow.mockup()?.failure, { code: "mockup_unreadable" });
});

test("A7: AFTER keeps its change marks, BEFORE never carries one", async () => {
  const reply = JSON.stringify({
    screens: [
      {
        path: "src/Card.tsx",
        before: { bodyHtml: '<div style="background: var(--card)"><span data-changed="">Alex Sample</span></div>' },
        after: { bodyHtml: '<div style="background: var(--card)"><b data-changed>Alex Sample</b></div>' },
        assumptions: [],
        unreadable: [],
      },
    ],
  });
  const w = world({ replies: [{ text: reply }] });
  await requestScreenMockup(req(), w.deps);
  const m = w.mockup();
  assert.equal(m?.status, "ready");
  assert.equal(m?.screens[0].after.bodyHtml, '<div style="background: var(--card)"><b data-changed>Alex Sample</b></div>');
  assert.equal(m?.screens[0].before?.bodyHtml, '<div style="background: var(--card)"><span>Alex Sample</span></div>');
  assert.match(w.calls[0], /add the attribute data-changed to each element that differs from BEFORE/);
});

function replyWith(before: string, after: string): string {
  return JSON.stringify({
    screens: [{ path: "src/Card.tsx", before: { bodyHtml: before }, after: { bodyHtml: after }, assumptions: [], unreadable: [] }],
  });
}

test("an empty AFTER fails the drawing as mockup_empty, with Draw again", async () => {
  const w = world({ replies: [{ text: replyWith("<div>Alex Sample</div>", '<div style="padding: 12px">  <span></span>\n</div>') }] });
  const r = await requestScreenMockup(req(), w.deps);
  assert.equal(w.mockup()?.status, "failed");
  assert.deepEqual(w.mockup()?.failure, { code: "mockup_empty" });
  assert.deepEqual(w.mockup()?.screens, []);
  const body = r.body as { mockup: { failure?: { sentence: string; action: string } } };
  assert.equal(body.mockup.failure?.action, "Draw again.");
});

test("an empty BEFORE on an edit is dropped: AFTER is kept and the screen reads as no earlier version", async () => {
  const w = world({ replies: [{ text: replyWith("<div> </div>", "<div><b>Alex Sample</b></div>") }] });
  await requestScreenMockup(req(), w.deps);
  const m = w.mockup();
  assert.equal(m?.status, "ready");
  assert.equal(m?.screens[0].before, null);
  assert.equal(m?.screens[0].after.bodyHtml, "<div><b>Alex Sample</b></div>");
});
