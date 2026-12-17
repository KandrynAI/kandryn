import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NAMED_READERS,
  isReaderGrant,
  readWithNamedReader,
  readerEnabledForProject,
  type NamedReader,
  type ReaderAuditEntry,
  type ReaderGrant,
} from "./neverReadReaders.js";

const MARKER = "NEVERREAD-MARKER-READER";

/** A reader that exists only in this test: keeps data dictionary lines of a .zwr. */
const testReader: NamedReader = {
  name: "test_dd_lines",
  mayOpen: (p) => p.toLowerCase().endsWith(".zwr"),
  keep: (line) => line.startsWith("^DD("),
};

const FILE = ["OSEHRA ZGO Export: X", "09-NOV-2018 16:15:26 ZWR", '^DD(2,0)="PATIENT^DPT"', `^DPT(1,0)="${MARKER}"`].join("\n");

function source(grants: ReaderGrant[]) {
  return {
    async openNeverReadFile(grant: ReaderGrant, _path: string) {
      grants.push(grant);
      return FILE;
    },
  };
}

test("the registry ships empty, and the production switch is off", async () => {
  assert.equal(NAMED_READERS.length, 0);
  assert.ok(Object.isFrozen(NAMED_READERS));
  assert.equal(await readerEnabledForProject(1, "anything"), false);
});

test("a registered, enabled reader returns only kept lines and writes one audit entry", async () => {
  const grants: ReaderGrant[] = [];
  const audits: ReaderAuditEntry[] = [];
  const r = await readWithNamedReader({
    readerName: "test_dd_lines",
    projectId: 7,
    paths: ["Packages/Registration/Globals/2+PATIENT.zwr"],
    source: source(grants),
    isEnabled: async () => true,
    audit: (e) => audits.push(e),
    registry: [testReader],
  });
  assert.ok(r.ok);
  assert.deepEqual(r.files, [{ path: "Packages/Registration/Globals/2+PATIENT.zwr", lines: ['^DD(2,0)="PATIENT^DPT"'] }]);
  assert.ok(!JSON.stringify(r).includes(MARKER));
  assert.deepEqual(audits, [{ action: "never_read.reader_used", projectId: 7, metadata: { reader: "test_dd_lines", fileCount: 1 } }]);
  assert.ok(!JSON.stringify(audits).includes(MARKER));
  assert.equal(grants.length, 1);
  assert.ok(isReaderGrant(grants[0]));
});

test("refusals read nothing and audit nothing", async () => {
  for (const [input, code] of [
    [{ readerName: "test_dd_lines", registry: [] as NamedReader[] }, "reader_unknown"],
    [{ readerName: "test_dd_lines", registry: [testReader], isEnabled: async () => false }, "reader_off"],
    [{ readerName: "test_dd_lines", registry: [testReader], paths: ["src/readable.ts"] }, "reader_path_refused"],
    [{ readerName: "test_dd_lines", registry: [testReader], paths: ["db/mumps.dat"] }, "reader_path_refused"],
  ] as const) {
    const grants: ReaderGrant[] = [];
    const audits: ReaderAuditEntry[] = [];
    const r = await readWithNamedReader({
      projectId: 1,
      paths: ["a/Globals/x.zwr", "x.zwr"],
      source: source(grants),
      isEnabled: async () => true,
      audit: (e) => audits.push(e),
      ...input,
    });
    assert.deepEqual(r, { ok: false, code });
    assert.equal(grants.length, 0);
    assert.equal(audits.length, 0);
  }
});

test("a forged grant is not a grant", () => {
  assert.equal(isReaderGrant({ reader: "x" }), false);
  assert.equal(isReaderGrant({ [Symbol("neverReadReaderGrant")]: true, reader: "x" }), false);
  assert.equal(isReaderGrant(null), false);
});
