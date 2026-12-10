import { test } from "node:test";
import assert from "node:assert/strict";

// modelUpdate imports @workspace/db, which throws at load without a
// DATABASE_URL. The store is injected below, so nothing connects.
process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/test";

const { runModelCheck, seedRows } = await import("./modelUpdate.js");
const { MODEL_DEFAULTS } = await import("./modelIds.js");
type Deps = Parameters<typeof runModelCheck>[0] & object;
type Row = Awaited<ReturnType<Deps["store"]["rows"]>>[number];

// Opaque ids where the family rule is not under test.
const NOW = new Date("2026-12-10T12:00:00Z");
const DAY_AGO = new Date("2026-12-09T11:00:00Z");
const HOUR_AGO = new Date("2026-12-10T11:00:00Z");

function harness(opts: {
  keys?: { anthropic?: string; openai?: string };
  rows?: Row[];
  listed?: string[];
  pass?: string[];
  claim?: boolean;
}) {
  const log = {
    seeded: 0,
    claims: 0,
    lists: 0,
    smokes: [] as string[],
    checked: [] as Array<[string, string]>,
    changes: [] as Array<{ purpose: string; from: string; to: string | null }>,
    emails: [] as Array<{ subject: string; text: string }>,
    invalidated: 0,
  };
  const rows = opts.rows ?? [];
  const deps: Deps = {
    platformKey: (p) => opts.keys?.[p],
    listModels: async () => {
      log.lists++;
      return opts.listed ?? [];
    },
    smoke: async (_purpose, id) => {
      log.smokes.push(id);
      return (opts.pass ?? []).includes(id);
    },
    store: {
      seed: async () => {
        log.seeded++;
      },
      claim: async () => {
        log.claims++;
        return opts.claim ?? true;
      },
      rows: async (provider) => rows.filter((r) => r.provider === provider),
      saveListed: async () => {},
      markChecked: async (purpose, status) => {
        log.checked.push([purpose, status]);
      },
      applyChange: async (_p, o) => {
        log.changes.push({ purpose: o.purpose, from: o.from, to: o.to });
        return true;
      },
    },
    sendAlert: async (subject, text) => {
      log.emails.push({ subject, text });
    },
    invalidate: () => {
      log.invalidated++;
    },
    now: () => NOW,
  };
  return { deps, log };
}

function row(over: Partial<Row>): Row {
  return {
    purpose: "ranking",
    provider: "anthropic",
    modelId: "m-current",
    fallbackIds: [],
    family: "sonnet",
    autoUpdate: false,
    status: "ok",
    lastCheckedAt: DAY_AGO,
    ...over,
  };
}

test("with no platform key the check changes nothing", async () => {
  const { deps, log } = harness({ keys: {}, rows: [row({})], listed: ["m-current"] });
  const out = await runModelCheck(deps);
  assert.deepEqual(out.skipped, ["anthropic", "openai"]);
  assert.equal(log.seeded + log.claims + log.lists + log.smokes.length + log.checked.length + log.changes.length, 0);
  assert.equal(log.emails.length, 0);
});

test("a provider whose claim is refused is not listed or checked", async () => {
  const { deps, log } = harness({ keys: { anthropic: "k" }, rows: [row({})], listed: ["m-current"], claim: false });
  await runModelCheck(deps);
  assert.equal(log.claims, 1);
  assert.equal(log.lists, 0);
  assert.equal(log.checked.length, 0);
});

test("a purpose checked within 24 hours is skipped; a flagged one is checked at once", async () => {
  const { deps, log } = harness({
    keys: { anthropic: "k" },
    rows: [
      row({ purpose: "ranking", lastCheckedAt: HOUR_AGO }),
      row({ purpose: "review", status: "failing", lastCheckedAt: null }),
    ],
    listed: ["m-current"],
    pass: ["m-current"],
  });
  await runModelCheck(deps);
  assert.deepEqual(log.checked, [["review", "ok"]]);
  assert.deepEqual(log.smokes, ["m-current"]);
});

test("a missing model fails over, writes one change, and sends one email for the check", async () => {
  const { deps, log } = harness({
    keys: { anthropic: "k" },
    rows: [
      row({ purpose: "ranking", modelId: "m-gone", fallbackIds: ["m-fb"] }),
      row({ purpose: "review", modelId: "m-gone", fallbackIds: ["m-fb"] }),
    ],
    listed: ["m-fb"],
    pass: ["m-fb"],
  });
  const out = await runModelCheck(deps);
  assert.equal(out.changes, 2);
  assert.deepEqual(log.changes, [
    { purpose: "ranking", from: "m-gone", to: "m-fb" },
    { purpose: "review", from: "m-gone", to: "m-fb" },
  ]);
  assert.equal(log.emails.length, 1);
  assert.match(log.emails[0].text, /ranking: m-gone -> m-fb \(reason: failover; smoke test passed\)/);
  assert.match(log.emails[0].text, /review: m-gone -> m-fb/);
  assert.equal(log.invalidated, 1);
});

test("nothing passing changes nothing, reports failing, and alerts once", async () => {
  const { deps, log } = harness({
    keys: { anthropic: "k" },
    rows: [row({ modelId: "m-gone", fallbackIds: ["m-fb"] })],
    listed: ["m-fb"],
    pass: [],
  });
  await runModelCheck(deps);
  assert.equal(log.changes.length, 0);
  assert.deepEqual(log.checked, [["ranking", "failing"]]);
  assert.equal(log.emails.length, 1);
  assert.match(log.emails[0].subject, /need attention/);
});

test("a problem already reported at the last check does not email again", async () => {
  const { deps, log } = harness({
    keys: { anthropic: "k" },
    rows: [row({ modelId: "m-gone", status: "failing", lastCheckedAt: DAY_AGO })],
    listed: ["m-other"],
  });
  await runModelCheck(deps);
  assert.deepEqual(log.checked, [["ranking", "failing"]]);
  assert.equal(log.emails.length, 0);
});

test("an all-clear check sends no email", async () => {
  const { deps, log } = harness({ keys: { anthropic: "k" }, rows: [row({})], listed: ["m-current"] });
  await runModelCheck(deps);
  assert.deepEqual(log.checked, [["ranking", "ok"]]);
  assert.equal(log.emails.length, 0);
});

test("an empty or unreadable list is never read as every model gone", async () => {
  const empty = harness({ keys: { anthropic: "k" }, rows: [row({})], listed: [] });
  await runModelCheck(empty.deps);
  assert.equal(empty.log.checked.length + empty.log.changes.length + empty.log.emails.length, 0);

  const broken = harness({ keys: { anthropic: "k" }, rows: [row({})] });
  broken.deps.listModels = async () => {
    throw new Error("503");
  };
  await runModelCheck(broken.deps);
  assert.equal(broken.log.checked.length + broken.log.changes.length, 0);
});

test("the time budget carries the rest to the next tick, missing purposes first", async () => {
  const { deps, log } = harness({
    keys: { anthropic: "k" },
    rows: [row({ purpose: "ranking" }), row({ purpose: "review", modelId: "m-gone" })],
    listed: ["m-current"],
  });
  const out = await runModelCheck(deps, -1);
  assert.equal(out.carried, 2);
  assert.equal(log.checked.length, 0);

  const second = harness({
    keys: { anthropic: "k" },
    rows: [row({ purpose: "ranking" }), row({ purpose: "review", modelId: "m-gone" })],
    listed: ["m-current"],
  });
  await runModelCheck(second.deps);
  assert.equal(second.log.checked[0][0], "review");
});

test("seed rows come from the defaults, with update off for both security purposes", () => {
  const all = [...seedRows("anthropic"), ...seedRows("openai")];
  assert.equal(all.length, Object.keys(MODEL_DEFAULTS).length);
  for (const r of all) {
    assert.equal(r.modelId, MODEL_DEFAULTS[r.purpose].modelId);
    assert.equal(r.autoUpdate, r.purpose !== "aegis" && r.purpose !== "aegis_zdr", r.purpose);
    assert.ok(r.family.length > 0);
  }
});
