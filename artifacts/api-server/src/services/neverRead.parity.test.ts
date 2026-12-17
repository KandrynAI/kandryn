/**
 * The indexing service (graphify-service, Python) cannot import
 * shared/types/neverRead.ts, so it carries a mirror of the list. This test is
 * what makes the mirror safe: it fails when any extension, name, prefix, head
 * size or content pattern differs between the two. The client's upload message
 * is held to the server's wording here too.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NEVER_READ_ENV_TEMPLATES,
  NEVER_READ_EXTENSIONS,
  NEVER_READ_HEAD_LINES,
  NEVER_READ_NAME_PREFIX_ENV,
  NEVER_READ_NAMES,
  NEVER_READ_PATTERNS,
} from "../../../../shared/types/neverRead.js";
import { FAILURE_COPY } from "./failureCopy.js";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "../../../..");
const PY = readFileSync(join(ROOT, "graphify-service/never_read.py"), "utf8");

function pyDict(name: string): Record<string, string> {
  const m = PY.match(new RegExp(`^${name} = \\{([\\s\\S]*?)^\\}`, "m"));
  assert.ok(m, `${name} not found in never_read.py`);
  const out: Record<string, string> = {};
  for (const [, k, v] of m[1].matchAll(/"([^"]+)":\s*"([^"]+)"/g)) out[k] = v;
  return out;
}

function pyString(name: string): string {
  const m = PY.match(new RegExp(`^${name} = "([^"]*)"`, "m"));
  assert.ok(m, `${name} not found`);
  return m[1];
}

function pyRegex(name: string): string {
  const m = PY.match(new RegExp(`^${name} = re\\.compile\\(r"((?:[^"\\\\]|\\\\.)*)"`, "m"));
  assert.ok(m, `${name} not found`);
  return m[1];
}

/** JS and Python spell the same escapes with different case. */
const norm = (src: string) => src.replace(/\\u([0-9A-Fa-f]{4})/g, (_, h) => `\\u${h.toLowerCase()}`).replace(/\\x([0-9A-Fa-f]{2})/g, (_, h) => `\\x${h.toLowerCase()}`);

test("the Python mirror has the same extensions, names, prefix and head size", () => {
  assert.deepEqual(pyDict("NEVER_READ_EXTENSIONS"), { ...NEVER_READ_EXTENSIONS });
  assert.deepEqual(pyDict("NEVER_READ_NAMES"), { ...NEVER_READ_NAMES });
  assert.equal(pyString("NEVER_READ_NAME_PREFIX_ENV"), NEVER_READ_NAME_PREFIX_ENV);
  const tpl = PY.match(/^NEVER_READ_ENV_TEMPLATES = \[([\s\S]*?)^\]/m);
  assert.ok(tpl, "NEVER_READ_ENV_TEMPLATES not found in never_read.py");
  assert.deepEqual([...tpl[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]), [...NEVER_READ_ENV_TEMPLATES]);
  const head = PY.match(/^NEVER_READ_HEAD_LINES = (\d+)/m);
  assert.equal(Number(head?.[1]), NEVER_READ_HEAD_LINES);
});

test("the Python mirror has the same content patterns", () => {
  assert.equal(norm(pyRegex("_HL7_HEADER")), norm(NEVER_READ_PATTERNS.hl7Header.source));
  assert.equal(norm(pyRegex("_EXPORT_DATE_LINE")), norm(NEVER_READ_PATTERNS.exportDateLine.source));
  assert.equal(norm(pyRegex("_ZWR_STAMP")), norm(NEVER_READ_PATTERNS.zwrStamp.source));
  assert.equal(norm(pyRegex("_GLOBAL_REF_LINE")), norm(NEVER_READ_PATTERNS.globalRefLine.source));
  // The only flag the patterns use is case-insensitivity on the ZWR stamp.
  assert.equal(NEVER_READ_PATTERNS.zwrStamp.flags, "i");
  assert.match(PY, /_ZWR_STAMP = re\.compile\(r"[^\n]*", re\.IGNORECASE\)/);
  for (const k of ["hl7Header", "exportDateLine", "globalRefLine"] as const) assert.equal(NEVER_READ_PATTERNS[k].flags, "");
});

test("the app refuses an upload in the server's words", () => {
  const src = readFileSync(join(ROOT, "artifacts/dev-copilot/src/lib/knowledgeQueue.ts"), "utf8");
  const m = src.match(/NEVER_READ_UPLOAD_MESSAGE =\s*'([^']*)'/);
  assert.equal(m?.[1], FAILURE_COPY.knowledge_never_read.sentence);
});
