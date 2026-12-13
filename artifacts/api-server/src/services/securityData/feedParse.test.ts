import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { FeedFormatError, MIN_EPSS_ROWS, MIN_KEV_ENTRIES, parseEpss, parseKev, parseLifecycle } from "./feedParse.js";

// Shapes recorded from the live feeds on 2026-12-13, with synthetic rows to
// reach the minimum sizes a real file always has.
function kevFile(n: number, extra: unknown[] = []): Buffer {
  const vulns = Array.from({ length: n }, (_, i) => ({
    cveID: `CVE-2021-${String(10000 + i)}`,
    vendorProject: "Example",
    product: "Example",
    vulnerabilityName: "Example",
    dateAdded: "2021-11-03",
    shortDescription: "x",
    requiredAction: "x",
    dueDate: "2021-11-17",
    knownRansomwareCampaignUse: i === 0 ? "Known" : "Unknown",
    notes: "",
    cwes: i === 0 ? ["CWE-502", "bad"] : [],
  }));
  return Buffer.from(JSON.stringify({ title: "CISA KEV", catalogVersion: "2026.12.11", dateReleased: "2026-12-11T20:18:40Z", count: n, vulnerabilities: [...vulns, ...extra] }));
}

test("the exploited list parses, deduplicates and rejects bad rows", () => {
  const dup = { cveID: "CVE-2021-10000", dateAdded: "2022-01-01", cwes: [] };
  const { catalogVersion, rows, rejected } = parseKev(kevFile(MIN_KEV_ENTRIES, [{ cveID: "nope", dateAdded: "2021-01-01" }, dup]));
  assert.equal(catalogVersion, "2026.12.11");
  assert.equal(rows.length, MIN_KEV_ENTRIES);
  assert.equal(rejected, 1);
  const first = rows.find((r) => r.cveId === "CVE-2021-10000")!;
  assert.equal(first.dateAdded, "2022-01-01");
  const second = rows.find((r) => r.cveId === "CVE-2021-10001")!;
  assert.deepEqual(second, { cveId: "CVE-2021-10001", dateAdded: "2021-11-03", dueDate: "2021-11-17", ransomwareUse: "Unknown", cweIds: [] });
});

test("a short or broken exploited list is refused whole, so a replace can never empty the table", () => {
  assert.throws(() => parseKev(kevFile(10)), FeedFormatError);
  assert.throws(() => parseKev(Buffer.from("<html>")), FeedFormatError);
  assert.throws(() => parseKev(Buffer.from(JSON.stringify({ vulnerabilities: [] }))), FeedFormatError);
});

function epssFile(rows: string[], header = "cve,epss,percentile", meta = "#model_version:v2026.06.15,score_date:2026-12-12T12:00:23Z"): Buffer {
  return gzipSync(Buffer.from([meta, header, ...rows].join("\n") + "\n"));
}
const filler = Array.from({ length: MIN_EPSS_ROWS }, (_, i) => `CVE-2000-${String(10000 + i)},0.00100,0.10000`);

test("exploit scores are kept only for known CVE ids", () => {
  const known = new Set(["CVE-2021-44228", "CVE-2020-8203", "CVE-2099-0001"]);
  const gz = epssFile([...filler, "CVE-2021-44228,0.99999,1.00000", "CVE-2020-8203,0.04039,0.91134", "bad,row", "CVE-2019-0001,2,0.5"]);
  const r = parseEpss(gz, known);
  assert.equal(r.asOf, "2026-12-12");
  assert.equal(r.totalRows, MIN_EPSS_ROWS + 2);
  assert.equal(r.rejected, 2);
  assert.deepEqual(r.rows, [
    { cveId: "CVE-2021-44228", score: "0.99999", percentile: "1.00000" },
    { cveId: "CVE-2020-8203", score: "0.04039", percentile: "0.91134" },
  ]);
});

test("a broken scores file is refused whole", () => {
  assert.throws(() => parseEpss(Buffer.from("not gzip"), new Set()), FeedFormatError);
  assert.throws(() => parseEpss(epssFile(filler, "cve,score"), new Set()), FeedFormatError);
  assert.throws(() => parseEpss(epssFile(filler, undefined, "#no date"), new Set()), FeedFormatError);
  assert.throws(() => parseEpss(epssFile(filler.slice(0, 50)), new Set()), FeedFormatError);
});

const NODE = {
  schema_version: "1.2.1",
  result: {
    name: "nodejs",
    releases: [
      {
        name: "26",
        label: "26 (LTS)",
        releaseDate: "2026-05-05",
        isLts: true,
        ltsFrom: "2026-10-28",
        isEoas: false,
        eoasFrom: "2027-10-27",
        isEol: false,
        eolFrom: "2029-04-30",
        isMaintained: true,
        latest: { name: "26.15.0", date: "2026-12-09", link: "https://example.invalid" },
      },
      { name: "0.10", releaseDate: "2013-03-11", isLts: false, isEol: true, eolFrom: null, latest: { name: "0.10.48" } },
      { name: "<bad>", releaseDate: "2013-03-11" },
    ],
  },
};

test("a lifecycle product maps to one row per cycle", () => {
  const rows = parseLifecycle("nodejs", Buffer.from(JSON.stringify(NODE)));
  assert.deepEqual(rows, [
    { product: "nodejs", cycle: "26", releaseDate: "2026-05-05", supportUntil: "2027-10-27", eolDate: "2029-04-30", eolFlag: false, latest: "26.15.0", lts: true },
    { product: "nodejs", cycle: "0.10", releaseDate: "2013-03-11", supportUntil: null, eolDate: null, eolFlag: true, latest: "0.10.48", lts: false },
  ]);
});

test("a lifecycle answer for another product, or with no releases, is refused", () => {
  assert.throws(() => parseLifecycle("python", Buffer.from(JSON.stringify(NODE))), FeedFormatError);
  assert.throws(() => parseLifecycle("nodejs", Buffer.from(JSON.stringify({ result: { name: "nodejs", releases: [] } }))), FeedFormatError);
  assert.throws(() => parseLifecycle("nodejs", Buffer.from("[]")), FeedFormatError);
});
