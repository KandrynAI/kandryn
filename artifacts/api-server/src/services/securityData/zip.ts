/**
 * A minimal, read-only zip reader for the advisory bulk exports (SD-1a seed
 * script). Pure: works on a Buffer, uses only node:zlib.
 *
 * Supports what those exports use: stored and deflated entries, and Zip64,
 * which npm's export needs (234,351 entries is past the classic 65,535).
 * Encrypted entries and anything else are refused. Every entry is inflated
 * under a size cap, so one oversized record cannot exhaust memory.
 */
import { inflateRawSync } from "node:zlib";

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  flags: number;
}

export class ZipFormatError extends Error {
  constructor(why: string) {
    super(`zip refused: ${why}`);
    this.name = "ZipFormatError";
  }
}

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const U32 = 0xffffffff;
const U16 = 0xffff;

function u64(buf: Buffer, at: number): number {
  const v = buf.readBigUInt64LE(at);
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipFormatError("offset too large");
  return Number(v);
}

export function listZipEntries(buf: Buffer): ZipEntry[] {
  // The end record sits in the last 22 + 65,535 bytes (its comment is at most 65,535).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipFormatError("no end record");

  let count = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === U16 || cdOffset === U32) {
    const loc = eocd - 20;
    if (loc < 0 || buf.readUInt32LE(loc) !== ZIP64_LOCATOR) throw new ZipFormatError("no zip64 locator");
    const z64 = u64(buf, loc + 8);
    if (buf.readUInt32LE(z64) !== ZIP64_EOCD) throw new ZipFormatError("no zip64 end record");
    count = u64(buf, z64 + 32);
    cdOffset = u64(buf, z64 + 48);
  }

  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL) throw new ZipFormatError("bad central directory");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    let compressedSize = buf.readUInt32LE(p + 20);
    let uncompressedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    let localHeaderOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);

    if (uncompressedSize === U32 || compressedSize === U32 || localHeaderOffset === U32) {
      // Zip64 extended information: present fields only, in this order.
      let e = p + 46 + nameLen;
      const end = e + extraLen;
      while (e + 4 <= end) {
        const id = buf.readUInt16LE(e);
        const size = buf.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (uncompressedSize === U32) (uncompressedSize = u64(buf, q)), (q += 8);
          if (compressedSize === U32) (compressedSize = u64(buf, q)), (q += 8);
          if (localHeaderOffset === U32) localHeaderOffset = u64(buf, q);
          break;
        }
        e += 4 + size;
      }
    }
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset, flags });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** One entry's bytes. Refuses encrypted entries, unknown methods and anything over `maxBytes`. */
export function readZipEntry(buf: Buffer, entry: ZipEntry, maxBytes: number): Buffer {
  if (entry.flags & 0x1) throw new ZipFormatError("encrypted entry");
  if (entry.uncompressedSize > maxBytes) throw new ZipFormatError("entry over the size cap");
  const h = entry.localHeaderOffset;
  if (h + 30 > buf.length || buf.readUInt32LE(h) !== LOCAL) throw new ZipFormatError("bad local header");
  const start = h + 30 + buf.readUInt16LE(h + 26) + buf.readUInt16LE(h + 28);
  const data = buf.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(data);
  if (entry.method === 8) {
    try {
      return inflateRawSync(data, { maxOutputLength: maxBytes });
    } catch {
      throw new ZipFormatError("entry would not inflate within the size cap");
    }
  }
  throw new ZipFormatError("unsupported compression");
}
