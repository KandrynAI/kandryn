import { test } from "node:test";
import assert from "node:assert/strict";
import { callbackCode, cleanReference, graphErrorValue, publicGraphError } from "./graphError.js";
import { FAILURE_COPY } from "./failureCopy.js";

test("only a known callback code is kept; anything else is graph_index_failed", () => {
  assert.equal(callbackCode("graph_extract_failed"), "graph_extract_failed");
  for (const v of ["graph_no_url", "server_error", "SyntaxError at src/a.py: MARKER", "", null, 42, undefined]) {
    assert.equal(callbackCode(v), "graph_index_failed", String(v));
  }
});

test("a reference is hex of 8 to 16 characters, or nothing", () => {
  assert.equal(cleanReference("a1b2c3d4e5f6"), "a1b2c3d4e5f6");
  for (const v of ["short", "A1B2C3D4E5F6", "a1b2c3d4e5f6a1b2c", "a1b2 c3d4", "<b>x</b>", 12345678]) assert.equal(cleanReference(v), null, String(v));
});

test("the stored value is a code and an optional reference", () => {
  assert.equal(graphErrorValue("graph_extract_failed", "a1b2c3d4e5f6"), "graph_extract_failed#a1b2c3d4e5f6");
  assert.equal(graphErrorValue("graph_no_url"), "graph_no_url");
  assert.equal(graphErrorValue("graph_no_url", "not hex"), "graph_no_url");
});

test("a reader gets the fixed wording and a reference, never stored text", () => {
  assert.equal(publicGraphError(null, 3), null);
  assert.equal(publicGraphError("", 3), null);
  const coded = publicGraphError("graph_extract_failed#a1b2c3d4e5f6", 3)!;
  assert.equal(coded.error, FAILURE_COPY.graph_extract_failed.sentence);
  assert.equal(coded.failure.code, "graph_extract_failed");
  assert.equal(coded.reference, "a1b2c3d4e5f6");
  // A credential refusal stored as its code keeps its own wording.
  assert.equal(publicGraphError("workspace_repository_missing", 3)!.failure.code, "workspace_repository_missing");
  // A row written before M-0 holds raw text: it is never shown.
  for (const raw of ["graphify produced no graph: Traceback ... MARKER-123", "unknown", "graph_extract_failed: detail", "The indexing service answered 503."]) {
    const p = publicGraphError(raw, 9)!;
    assert.equal(p.failure.code, "graph_index_failed", raw);
    assert.equal(p.reference, "graph-9", raw);
    assert.ok(!JSON.stringify(p).includes("MARKER"), raw);
  }
});

// --- guard: graph_error holds codes only --------------------------------------
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = join(fileURLToPath(new URL(".", import.meta.url)), "..");
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

test("guard: every graph_error write is null or a graphErrorValue, and every read goes through publicGraphError", () => {
  const writes: string[] = [];
  const reads: string[] = [];
  for (const f of walk(SRC)) {
    const r = relative(SRC, f).split(sep).join("/");
    readFileSync(f, "utf8")
      .split("\n")
      .forEach((line, i) => {
        const w = /graphError\s*[:=]\s*([^,})\n;]+)/.exec(line);
        if (w) {
          const v = w[1].trim();
          // `note` is dispatchIndexRequest's result, itself a graphErrorValue.
          const ok = v === "null" || v.startsWith("graphErrorValue(") || (r === "services/graphifyService.ts" && v === "note");
          if (!ok) writes.push(`${r}:${i + 1} ${v}`);
        }
        if (/\.graphError\b/.test(line) && !/publicGraphError\(\s*\w+\.graphError/.test(line) && !/updates\.graphError\s*=\s*null/.test(line)) reads.push(`${r}:${i + 1}`);
      });
  }
  assert.deepEqual(writes, [], "Store graph_error through graphErrorValue (a code), never text.");
  assert.deepEqual(reads, [], "Read graph_error through publicGraphError, never as text.");
});
