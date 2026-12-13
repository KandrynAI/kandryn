import { test } from "node:test";
import assert from "node:assert/strict";
import { checkUrl, fetchBytes, SecurityDataFetchError, type FetchImpl } from "./fetcher.js";
import { ALLOWED_HOSTS, EPSS_URL, KEV_URL, lifecycleUrl, osvBulkUrl, osvChangeListUrl, osvRecordUrl } from "./sources.js";
import { LIFECYCLE_PRODUCTS } from "./lifecycleProducts.js";

function spy(responder: (url: string) => Response): { impl: FetchImpl; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    impl: async (url) => {
      calls.push(url);
      return responder(url);
    },
  };
}

const opts = (impl: FetchImpl) => ({ maxBytes: 1000, timeoutMs: 1000, fetchImpl: impl });

async function failsWith(p: Promise<unknown>, kind: string): Promise<void> {
  await assert.rejects(p, (err: unknown) => err instanceof SecurityDataFetchError && err.kind === kind);
}

test("a host outside the list is refused before any request is made", async () => {
  const s = spy(() => new Response("x"));
  await failsWith(fetchBytes("https://evil.example.com/x", opts(s.impl)), "host_refused");
  await failsWith(fetchBytes("http://storage.googleapis.com/x", opts(s.impl)), "host_refused");
  await failsWith(fetchBytes("https://user:pw@storage.googleapis.com/x", opts(s.impl)), "host_refused");
  await failsWith(fetchBytes("https://storage.googleapis.com:8443/x", opts(s.impl)), "host_refused");
  await failsWith(fetchBytes("https://storage.googleapis.com.evil.example/x", opts(s.impl)), "host_refused");
  await failsWith(fetchBytes("not a url", opts(s.impl)), "host_refused");
  assert.deepEqual(s.calls, []);
});

test("a redirect is followed only to an allowed host", async () => {
  const ok = spy((u) =>
    u.endsWith("current.csv.gz") ? new Response(null, { status: 302, headers: { location: "epss_scores-2026-12-12.csv.gz" } }) : new Response("data"),
  );
  assert.equal((await fetchBytes(EPSS_URL, opts(ok.impl))).toString(), "data");
  assert.deepEqual(ok.calls, [EPSS_URL, "https://epss.empiricalsecurity.com/epss_scores-2026-12-12.csv.gz"]);

  const bad = spy(() => new Response(null, { status: 301, headers: { location: "https://evil.example.com/x" } }));
  await failsWith(fetchBytes(KEV_URL, opts(bad.impl)), "host_refused");
  assert.deepEqual(bad.calls, [KEV_URL]);

  const loop = spy(() => new Response(null, { status: 302, headers: { location: KEV_URL } }));
  await failsWith(fetchBytes(KEV_URL, opts(loop.impl)), "http_error");
});

test("the size cap holds whether or not the answer declares its length", async () => {
  const declared = spy(() => new Response("x".repeat(10), { headers: { "content-length": "5000" } }));
  await failsWith(fetchBytes(KEV_URL, opts(declared.impl)), "too_large");
  const streamed = spy(() => new Response("x".repeat(5000)));
  await failsWith(fetchBytes(KEV_URL, opts(streamed.impl)), "too_large");
  const fine = spy(() => new Response("x".repeat(1000)));
  assert.equal((await fetchBytes(KEV_URL, opts(fine.impl))).length, 1000);
});

test("not found, server errors, network errors and timeouts are told apart", async () => {
  await failsWith(fetchBytes(KEV_URL, opts(spy(() => new Response("", { status: 404 })).impl)), "not_found");
  await failsWith(fetchBytes(KEV_URL, opts(spy(() => new Response("", { status: 503 })).impl)), "http_error");
  await failsWith(
    fetchBytes(KEV_URL, opts(async () => {
      throw new TypeError("fetch failed");
    })),
    "network",
  );
  // AbortSignal.timeout does not hold the event loop open (a real socket does),
  // so the fake keeps its own timer alive until the abort arrives.
  const hang: FetchImpl = (_u, init) =>
    new Promise((_r, reject) => {
      const keepAlive = setTimeout(() => undefined, 5000);
      init.signal?.addEventListener("abort", () => {
        clearTimeout(keepAlive);
        reject(new Error("aborted"));
      });
    });
  await failsWith(fetchBytes(KEV_URL, { maxBytes: 10, timeoutMs: 20, fetchImpl: hang }), "timeout");
});

test("every URL the job can build is on an allowed host", () => {
  const urls = [
    KEV_URL,
    EPSS_URL,
    ...(["npm", "NuGet", "Maven", "PyPI", "Go"] as const).flatMap((e) => [osvChangeListUrl(e), osvRecordUrl(e, "GHSA-p6mc-m468-83gw"), osvBulkUrl(e)]),
    ...LIFECYCLE_PRODUCTS.map(lifecycleUrl),
  ];
  for (const u of urls) assert.ok(ALLOWED_HOSTS.has(checkUrl(u)), u);
  assert.deepEqual([...ALLOWED_HOSTS].sort(), ["endoflife.date", "epss.empiricalsecurity.com", "storage.googleapis.com", "www.cisa.gov"]);
});

test("an id or product that is not a plain identifier never becomes a path", () => {
  assert.throws(() => osvRecordUrl("npm", "../../x"));
  assert.throws(() => osvRecordUrl("npm", "a/b"));
  assert.throws(() => lifecycleUrl("../x"));
  assert.equal(osvRecordUrl("PyPI", "PYSEC-2021-1"), "https://storage.googleapis.com/osv-vulnerabilities/PyPI/PYSEC-2021-1.json");
});

test("the lifecycle mapping covers the Java distributions, since java has no entry", () => {
  for (const p of ["eclipse-temurin", "oracle-jdk", "microsoft-build-of-openjdk"]) assert.ok(LIFECYCLE_PRODUCTS.includes(p), p);
  assert.ok(!LIFECYCLE_PRODUCTS.includes("java"));
  assert.equal(new Set(LIFECYCLE_PRODUCTS).size, LIFECYCLE_PRODUCTS.length);
});
