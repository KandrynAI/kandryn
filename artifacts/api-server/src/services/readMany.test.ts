import { test } from "node:test";
import assert from "node:assert/strict";
import { GITHUB_BATCH, boundedReadMany, githubBatchQuery, githubReadMany } from "./readMany.js";

const files: Record<string, string> = Object.fromEntries(
  Array.from({ length: 120 }, (_, i) => [`r/F${i}.m`, `F${i} ;made up for this test\n Q`]),
);

test("GitHub: one query per 50 files, each file at the given commit", async () => {
  const seen: Array<Record<string, string>> = [];
  const graphql = async (query: string, vars: Record<string, string>) => {
    seen.push(vars);
    assert.match(query, /object\(expression: \$e0\)/);
    const repository: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(vars)) {
      if (!k.startsWith("e")) continue;
      const path = v.slice(v.indexOf(":") + 1);
      repository[`f${k.slice(1)}`] = path in files ? { text: files[path], isBinary: false, isTruncated: false, byteSize: 10 } : null;
    }
    return { repository };
  };
  const paths = [...Object.keys(files), "r/GONE.m"];
  const single = async () => {
    throw new Error("not used");
  };
  const out = await githubReadMany(graphql, "o", "n", "abc123", paths, single);
  assert.equal(out.requests, Math.ceil(paths.length / GITHUB_BATCH));
  assert.equal(seen.length, 3);
  assert.ok(seen.every((v) => v.owner === "o" && v.name === "n" && v.e0.startsWith("abc123:")));
  assert.deepEqual(out.files.get("r/F7.m"), { ok: true, content: files["r/F7.m"] });
  assert.deepEqual(out.files.get("r/GONE.m"), { ok: false, reason: "missing" });
});

test("GitHub: a cut-short or binary blob and a failed query are reported, never thrown", async () => {
  const graphql = async (_q: string, vars: Record<string, string>) => {
    if (vars.e0.endsWith("BAD.m")) throw new Error("boom");
    return {
      repository: {
        f0: { text: "partial", isBinary: false, isTruncated: true, byteSize: 5 },
        f1: { text: null, isBinary: true, isTruncated: false, byteSize: 5 },
      },
    };
  };
  const single = async (path: string) => ({ content: `whole ${path}` });
  const ok = await githubReadMany(graphql, "o", "n", "s", ["a/BIG.m", "a/BIN.m"], single);
  assert.deepEqual(ok.files.get("a/BIG.m"), { ok: true, content: "whole a/BIG.m" });
  assert.deepEqual(ok.files.get("a/BIN.m"), { ok: false, reason: "binary" });
  assert.equal(ok.requests, 2);
  const bad = await githubReadMany(graphql, "o", "n", "s", ["a/BAD.m"], single);
  assert.deepEqual(bad.files.get("a/BAD.m"), { ok: false, reason: "read_failed" });
});

test("other hosts: one request per file, never more than the bound at once", async () => {
  let inFlight = 0;
  let peak = 0;
  const single = async (path: string) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 2));
    inFlight--;
    if (path.endsWith("X.m")) throw new Error("refused");
    return path.endsWith("NONE.m") ? null : { content: "A ;x\n Q" };
  };
  const out = await boundedReadMany(["a.m", "b.m", "c.m", "d.m", "e.m", "f.m", "X.m", "NONE.m"], single, 3);
  assert.equal(out.requests, 8);
  assert.ok(peak <= 3);
  assert.deepEqual(out.files.get("X.m"), { ok: false, reason: "read_failed" });
  assert.deepEqual(out.files.get("NONE.m"), { ok: false, reason: "missing" });
});

test("the batch query declares one variable per file", () => {
  const q = githubBatchQuery(3);
  assert.match(q, /\$e0: String!, \$e1: String!, \$e2: String!/);
  assert.equal((q.match(/object\(expression/g) ?? []).length, 3);
});
