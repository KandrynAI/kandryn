import { test } from "node:test";
import assert from "node:assert/strict";
import {
  azureReadFile,
  FILE_READ_CAP_BYTES,
  githubFetchFileContent,
  githubReadFile,
  readBodyCapped,
  type GithubFileApi,
} from "./fileRead.js";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const MB = 1024 * 1024;

/** A fake GitHub API over one file of `size` bytes holding `text`. */
function githubFake(opts: {
  size: number;
  text: string;
  inline?: boolean;
  getContentError?: unknown;
}): GithubFileApi & { blobCalls: number } {
  const api = {
    blobCalls: 0,
    async getContent() {
      if (opts.getContentError) throw opts.getContentError;
      const inline = opts.inline ?? opts.size <= MB;
      return inline
        ? { type: "file", size: opts.size, sha: "abc", content: b64(opts.text), encoding: "base64" }
        : { type: "file", size: opts.size, sha: "abc", content: "", encoding: "none" };
    },
    async getBlob() {
      api.blobCalls++;
      return { content: b64(opts.text), encoding: "base64" };
    },
  };
  return api;
}

test("github readFile: a file under 1 MB is read inline, no blob call", async () => {
  const api = githubFake({ size: 20, text: '{"name":"x"}' });
  const r = await githubReadFile(api, "package.json");
  assert.deepEqual(r, { ok: true, content: '{"name":"x"}', bytes: 12 });
  assert.equal(api.blobCalls, 0);
});

test("github readFile: a file between 1 MB and the cap is read through the blob route", async () => {
  const text = "a".repeat(2 * MB);
  const api = githubFake({ size: text.length, text });
  const r = await githubReadFile(api, "package-lock.json");
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.content.length, 2 * MB);
  assert.equal(api.blobCalls, 1);
});

test("github readFile: a file over the cap is too_large and its blob is never fetched", async () => {
  const api = githubFake({ size: FILE_READ_CAP_BYTES + 1, text: "" });
  assert.deepEqual(await githubReadFile(api, "big.json"), { ok: false, reason: "too_large" });
  assert.equal(api.blobCalls, 0);
});

test("github readFile: GitHub's 403 too_large (over 100 MB) is too_large", async () => {
  const err = Object.assign(new Error("x"), { status: 403, response: { data: { errors: [{ code: "too_large" }] } } });
  const api = githubFake({ size: 0, text: "", getContentError: err });
  assert.deepEqual(await githubReadFile(api, "huge"), { ok: false, reason: "too_large" });
});

test("github readFile: 404 is not_found, a directory is not_found", async () => {
  const api = githubFake({ size: 0, text: "", getContentError: Object.assign(new Error("Not Found"), { status: 404 }) });
  assert.deepEqual(await githubReadFile(api, "nope"), { ok: false, reason: "not_found" });
  const dir: GithubFileApi = { getContent: async () => [], getBlob: async () => ({}) };
  assert.deepEqual(await githubReadFile(dir, "src"), { ok: false, reason: "not_found" });
});

test("github readFile: any other provider error is read_failed, and the text is not passed on", async () => {
  for (const status of [401, 403, 500, undefined]) {
    const api = githubFake({ size: 0, text: "", getContentError: Object.assign(new Error("Bad credentials secret"), { status }) });
    const r = await githubReadFile(api, "x");
    assert.deepEqual(r, { ok: false, reason: "read_failed" });
  }
  const blobFails: GithubFileApi = {
    getContent: async () => ({ type: "file", size: 2 * MB, sha: "s", content: "", encoding: "none" }),
    getBlob: async () => {
      throw new Error("boom");
    },
  };
  assert.deepEqual(await githubReadFile(blobFails, "x"), { ok: false, reason: "read_failed" });
});

test("github fetchFileContent keeps its old behaviour except for 1 MB to the cap", async () => {
  // Under 1 MB: unchanged.
  assert.equal(await githubFetchFileContent(githubFake({ size: 3, text: "abc" }), "a"), "abc");
  // 1 MB to the cap: real content now, "" before.
  const text = "b".repeat(MB + 10);
  assert.equal((await githubFetchFileContent(githubFake({ size: text.length, text }), "a")).length, MB + 10);
  // Over the cap: still "".
  assert.equal(await githubFetchFileContent(githubFake({ size: FILE_READ_CAP_BYTES + 1, text: "" }), "a"), "");
  // A directory: still "".
  assert.equal(await githubFetchFileContent({ getContent: async () => [], getBlob: async () => ({}) }, "a"), "");
  // An error: still thrown, as callers expect.
  await assert.rejects(
    githubFetchFileContent(githubFake({ size: 0, text: "", getContentError: Object.assign(new Error("x"), { status: 404 }) }), "a"),
  );
});

test("azure readFile: ok, 404, other errors and a thrown fetch", async () => {
  assert.deepEqual(await azureReadFile(async () => new Response("hello")), { ok: true, content: "hello", bytes: 5 });
  assert.deepEqual(await azureReadFile(async () => new Response("TF401174 secret detail", { status: 404 })), {
    ok: false,
    reason: "not_found",
  });
  assert.deepEqual(await azureReadFile(async () => new Response("denied", { status: 401 })), {
    ok: false,
    reason: "read_failed",
  });
  assert.deepEqual(
    await azureReadFile(async () => {
      throw new Error("network");
    }),
    { ok: false, reason: "read_failed" },
  );
});

test("azure readFile: a body over the cap is too_large, by header or by counting", async () => {
  assert.deepEqual(
    await azureReadFile(async () => new Response("x".repeat(100)), 50),
    { ok: false, reason: "too_large" },
  );
  const withHeader = new Response("x", { headers: { "content-length": String(FILE_READ_CAP_BYTES + 1) } });
  assert.deepEqual(await azureReadFile(async () => withHeader), { ok: false, reason: "too_large" });
});

test("readBodyCapped stops reading a streamed body past the cap", async () => {
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled++;
      if (pulled > 1000) controller.close();
      else controller.enqueue(new Uint8Array(1024));
    },
  });
  assert.equal(await readBodyCapped(new Response(stream), 4096), null);
  assert.ok(pulled < 20, `pulled ${pulled} chunks`);
});
