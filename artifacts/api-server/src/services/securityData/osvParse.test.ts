import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LIMITS,
  cleanText,
  compareEntries,
  decodeCursor,
  encodeCursor,
  entriesAfter,
  normTs,
  parseChangeList,
  parseOsvRecord,
  parseOsvRecordBytes,
} from "./osvParse.js";

// A recorded GitHub-reviewed npm advisory, trimmed to the fields Kandryn reads
// (GHSA-p6mc-m468-83gw, fetched 2026-12-13).
const LODASH = {
  id: "GHSA-p6mc-m468-83gw",
  modified: "2025-09-29T21:12:31.102523Z",
  published: "2020-07-15T19:15:48Z",
  aliases: ["CVE-2020-8203"],
  summary: "Prototype Pollution in lodash",
  details: "Versions of lodash prior to 4.17.19 are vulnerable to Prototype Pollution.",
  severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:N/I:H/A:H" }],
  affected: [
    {
      package: { name: "lodash", ecosystem: "npm", purl: "pkg:npm/lodash" },
      ranges: [{ type: "SEMVER", events: [{ introduced: "3.7.0" }, { fixed: "4.17.19" }] }],
      database_specific: { source: "https://example.invalid" },
    },
  ],
  database_specific: { cwe_ids: ["CWE-1321", "CWE-770"], severity: "HIGH", github_reviewed: true },
  references: [{ type: "WEB", url: "https://example.invalid" }],
  schema_version: "1.7.3",
};

test("timestamps normalise so the change list and the record agree", () => {
  assert.equal(normTs("2025-10-29T21:59:04.74705Z"), normTs("2025-10-29T21:59:04.747050Z"));
  assert.equal(normTs("2020-07-15T19:15:48Z"), "2020-07-15T19:15:48.000000000Z");
  assert.equal(normTs("2020-07-15 19:15:48"), null);
  assert.equal(normTs("2020-13-45T19:15:48Z"), null);
});

test("the change list keeps well-formed lines and counts the rest", () => {
  const text = [
    "2026-12-12T19:30:03.672527438Z,MAL-2026-21796",
    "2026-12-12T01:00:03.733287934Z,GHSA-qw8j-4xj7-6f28\r",
    "not a line",
    "2026-12-12T01:00:03Z,../../etc/passwd",
    "2026-12-12T01:00:03Z,GHSA x",
    "",
  ].join("\n");
  const { entries, rejected } = parseChangeList(text);
  assert.deepEqual(entries.map((e) => e.id), ["MAL-2026-21796", "GHSA-qw8j-4xj7-6f28"]);
  assert.equal(rejected, 3);
});

test("only entries after the cursor are taken, oldest first, ties broken by id", () => {
  const { entries } = parseChangeList(
    ["2026-12-12T10:00:00Z,B", "2026-12-11T10:00:00Z,OLD", "2026-12-12T10:00:00Z,A", "2026-12-13T10:00:00Z,NEW"].join("\n"),
  );
  const cursor = decodeCursor(encodeCursor({ ts: normTs("2026-12-12T10:00:00Z")!, id: "A" }));
  assert.deepEqual(entriesAfter(entries, cursor).map((e) => e.id), ["B", "NEW"]);
  assert.deepEqual(entriesAfter(entries, null).map((e) => e.id), ["OLD", "A", "B", "NEW"]);
  // A seeded cursor with no id sits before every record at its timestamp.
  const seeded = decodeCursor(`${normTs("2026-12-12T10:00:00Z")}|`);
  assert.deepEqual(entriesAfter(entries, seeded).map((e) => e.id), ["A", "B", "NEW"]);
  assert.equal(decodeCursor("garbage"), null);
  assert.ok(compareEntries({ ts: "a", id: "x" }, { ts: "b", id: "a" }) < 0);
});

test("a recorded advisory keeps exactly the slim fields", () => {
  const r = parseOsvRecord(LODASH);
  assert.ok(r.ok);
  if (!r.ok) return;
  const a = r.advisory;
  assert.equal(a.advisoryId, "GHSA-p6mc-m468-83gw");
  assert.equal(a.isMalicious, false);
  assert.deepEqual(a.aliases, ["CVE-2020-8203"]);
  assert.equal(a.summary, "Prototype Pollution in lodash");
  assert.equal(a.severity, "HIGH");
  assert.equal(a.cvssVector, "CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:N/I:H/A:H");
  assert.deepEqual(a.cweIds, ["CWE-1321", "CWE-770"]);
  assert.equal(a.modifiedAt.toISOString(), "2025-09-29T21:12:31.102Z");
  assert.equal(a.withdrawnAt, null);
  assert.deepEqual(a.packages, [
    { ecosystem: "npm", name: "lodash", ranges: [{ type: "SEMVER", events: [{ introduced: "3.7.0" }, { fixed: "4.17.19" }] }], versions: [], seq: 0 },
  ]);
});

test("a package from any other ecosystem is dropped, and a record with none in scope is not stored", () => {
  const mixed = parseOsvRecord({
    ...LODASH,
    affected: [
      { package: { name: "openssl", ecosystem: "Ubuntu:22.04" }, versions: ["1.0"] },
      { package: { name: "serde", ecosystem: "crates.io" }, versions: ["1.0.0"] },
      { package: { name: "Newtonsoft.Json", ecosystem: "NuGet" }, versions: ["12.0.1"] },
      { package: { name: "lodash", ecosystem: "NPM" }, versions: ["1"] },
    ],
  });
  assert.ok(mixed.ok);
  if (mixed.ok) assert.deepEqual(mixed.advisory.packages.map((p) => `${p.ecosystem}/${p.name}`), ["NuGet/Newtonsoft.Json"]);

  const other = parseOsvRecord({ ...LODASH, affected: [{ package: { name: "serde", ecosystem: "crates.io" } }] });
  assert.deepEqual(other, { ok: false, reason: "out_of_scope" });
});

test("malformed records are refused, not guessed at", () => {
  assert.deepEqual(parseOsvRecordBytes(Buffer.from("{not json")), { ok: false, reason: "malformed" });
  assert.deepEqual(parseOsvRecord({ ...LODASH, modified: undefined }), { ok: false, reason: "malformed" });
  assert.deepEqual(parseOsvRecord({ ...LODASH, modified: "yesterday" }), { ok: false, reason: "malformed" });
  assert.deepEqual(parseOsvRecord({ ...LODASH, id: "../x" }), { ok: false, reason: "malformed" });
  assert.deepEqual(parseOsvRecord({ ...LODASH, affected: "lodash" }), { ok: false, reason: "malformed" });
  assert.deepEqual(parseOsvRecord(null), { ok: false, reason: "malformed" });
});

test("an oversized record is refused whole, because a trimmed version list would read as not affected", () => {
  const versions = Array.from({ length: LIMITS.versionsPerPackage + 1 }, (_, i) => `1.0.${i}`);
  const r = parseOsvRecord({ ...LODASH, affected: [{ package: { name: "x", ecosystem: "PyPI" }, versions }] });
  assert.deepEqual(r, { ok: false, reason: "too_large" });
  const events = Array.from({ length: LIMITS.eventsPerRange + 1 }, () => ({ introduced: "0" }));
  const r2 = parseOsvRecord({ ...LODASH, affected: [{ package: { name: "x", ecosystem: "Go" }, ranges: [{ type: "SEMVER", events }] }] });
  assert.deepEqual(r2, { ok: false, reason: "too_large" });
});

test("withdrawn, malicious, and untrusted text are handled", () => {
  const w = parseOsvRecord({ ...LODASH, withdrawn: "2026-01-02T03:04:05Z" });
  assert.ok(w.ok && w.advisory.withdrawnAt?.toISOString() === "2026-01-02T03:04:05.000Z");

  const mal = parseOsvRecord({
    id: "MAL-2026-1",
    modified: "2026-12-12T00:00:00Z",
    summary: "Malicious code in evil-pkg (npm)",
    affected: [{ package: { name: "evil-pkg", ecosystem: "npm" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }] }] }],
  });
  assert.ok(mal.ok && mal.advisory.isMalicious);

  const long = "<script>alert(1)</script>\u0000\u001b[31m" + "x".repeat(400);
  const t = parseOsvRecord({ ...LODASH, summary: long, aliases: ["CVE-1", "bad alias", 7], database_specific: { severity: "<b>", cwe_ids: ["CWE-79", "79", "CWE-79"] } });
  assert.ok(t.ok);
  if (!t.ok) return;
  assert.equal(Array.from(t.advisory.summary!).length, LIMITS.summaryChars);
  assert.ok(!/[\u0000-\u001f]/.test(t.advisory.summary!));
  assert.deepEqual(t.advisory.aliases, ["CVE-1"]);
  assert.equal(t.advisory.severity, null);
  assert.deepEqual(t.advisory.cweIds, ["CWE-79"]);

  const noSummary = parseOsvRecord({ ...LODASH, summary: undefined, details: "\n\nFirst line.\nSecond line." });
  assert.ok(noSummary.ok && noSummary.advisory.summary === "First line.");
});

test("range events keep only the four OSV event kinds, as plain strings", () => {
  const r = parseOsvRecord({
    ...LODASH,
    affected: [
      {
        package: { name: "x", ecosystem: "Maven" },
        ranges: [
          { type: "ECOSYSTEM", events: [{ introduced: "0" }, { fixed: "2.0" }, { evil: "1" }, { introduced: "1", fixed: "2" }, { last_affected: 5 }] },
          { type: "git commit", events: [] },
        ],
        versions: ["1.0", 7, "a\nb"],
      },
    ],
  });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.advisory.packages[0].ranges, [{ type: "ECOSYSTEM", events: [{ introduced: "0" }, { fixed: "2.0" }] }]);
  assert.deepEqual(r.advisory.packages[0].versions, ["1.0"]);
});

test("cleanText flattens and bounds untrusted text", () => {
  assert.equal(cleanText("  a\n\tb  ", 10), "a b");
  assert.equal(cleanText("", 10), null);
  assert.equal(cleanText("😀😀😀", 2), "😀😀");
});

test("a real advisory naming 225 packages (the largest .NET runtime one seen) is kept whole", () => {
  const affected = Array.from({ length: 225 }, (_, i) => ({
    package: { name: `Microsoft.NETCore.App.Runtime.${i}`, ecosystem: "NuGet" },
    ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "8.0.0" }, { fixed: "8.0.11" }] }],
    versions: Array.from({ length: 32 }, (_, v) => `8.0.${v}`),
  }));
  const r = parseOsvRecord({ ...LODASH, id: "GHSA-p3jp-9v83-76w9", affected });
  assert.ok(r.ok && r.advisory.packages.length === 225);
  assert.ok(LIMITS.packages >= 4 * 225);
});
