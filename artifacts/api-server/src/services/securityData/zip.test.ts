import { test } from "node:test";
import assert from "node:assert/strict";
import { crc32, deflateRawSync } from "node:zlib";
import { listZipEntries, readZipEntry, ZipFormatError } from "./zip.js";

/** A tiny zip writer for the tests: stored or deflated entries, optionally with Zip64 end records. */
function buildZip(files: Array<{ name: string; data: Buffer; deflate?: boolean }>, zip64 = false): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const body = f.deflate ? deflateRawSync(f.data) : f.data;
    const name = Buffer.from(f.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(f.deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc32(f.data), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(f.deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc32(f.data), 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(f.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const tail: Buffer[] = [];
  if (zip64) {
    const z = Buffer.alloc(56);
    z.writeUInt32LE(0x06064b50, 0);
    z.writeBigUInt64LE(44n, 4);
    z.writeBigUInt64LE(BigInt(files.length), 24);
    z.writeBigUInt64LE(BigInt(files.length), 32);
    z.writeBigUInt64LE(BigInt(cd.length), 40);
    z.writeBigUInt64LE(BigInt(offset), 48);
    const loc = Buffer.alloc(20);
    loc.writeUInt32LE(0x07064b50, 0);
    loc.writeBigUInt64LE(BigInt(offset + cd.length), 8);
    loc.writeUInt32LE(1, 16);
    tail.push(z, loc);
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(zip64 ? 0xffff : files.length, 8);
  eocd.writeUInt16LE(zip64 ? 0xffff : files.length, 10);
  eocd.writeUInt32LE(zip64 ? 0xffffffff : cd.length, 12);
  eocd.writeUInt32LE(zip64 ? 0xffffffff : offset, 16);
  return Buffer.concat([...locals, cd, ...tail, eocd]);
}

const A = Buffer.from(JSON.stringify({ id: "GHSA-a" }));
const B = Buffer.from("x".repeat(5000));

test("stored and deflated entries read back exactly", () => {
  const zip = buildZip([{ name: "GHSA-a.json", data: A }, { name: "big.json", data: B, deflate: true }]);
  const entries = listZipEntries(zip);
  assert.deepEqual(entries.map((e) => e.name), ["GHSA-a.json", "big.json"]);
  assert.deepEqual(readZipEntry(zip, entries[0], 100), A);
  assert.deepEqual(readZipEntry(zip, entries[1], 10_000), B);
});

test("the Zip64 end records npm's export needs are read", () => {
  const zip = buildZip([{ name: "a.json", data: A, deflate: true }, { name: "b.json", data: A }], true);
  assert.deepEqual(listZipEntries(zip).map((e) => e.name), ["a.json", "b.json"]);
});

test("an entry over the cap is refused, declared or not", () => {
  const zip = buildZip([{ name: "big.json", data: B, deflate: true }]);
  const [e] = listZipEntries(zip);
  assert.throws(() => readZipEntry(zip, e, 100), ZipFormatError);
  // A lying header: says small, inflates large.
  assert.throws(() => readZipEntry(zip, { ...e, uncompressedSize: 10 }, 100), ZipFormatError);
});

test("something that is not a zip is refused", () => {
  assert.throws(() => listZipEntries(Buffer.from("not a zip at all, just text that goes on for a while")), ZipFormatError);
  const zip = buildZip([{ name: "a.json", data: A }]);
  const [e] = listZipEntries(zip);
  assert.throws(() => readZipEntry(zip, { ...e, flags: 1 }, 100), ZipFormatError);
  assert.throws(() => readZipEntry(zip, { ...e, method: 12 }, 100), ZipFormatError);
});
