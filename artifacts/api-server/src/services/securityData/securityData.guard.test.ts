/**
 * Guards for the security data job (SD-1a) that types cannot express.
 *
 * 1. Only fetcher.ts makes a request: every other file in the directory goes
 *    through fetchBytes, which holds the host list, the timeout and the cap.
 * 2. The bulk exports are read only by the seed script: nothing under src/
 *    builds a bulk URL or opens a zip, so npm's 224 MB is never downloaded in
 *    a function.
 * 3. Nothing in the directory reads a repository, a run or a work item, so
 *    there is no customer value a request could carry.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const DIR = new URL(".", import.meta.url).pathname;
const SRC = join(DIR, "..", "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return n.endsWith(".ts") && !n.endsWith(".test.ts") ? [p] : [];
  });
}

test("only the fetcher makes a request", () => {
  for (const f of sourceFiles(DIR)) {
    if (f.endsWith("fetcher.ts")) continue;
    const text = readFileSync(f, "utf8");
    assert.ok(!/\bfetch\s*\(/.test(text), `${relative(DIR, f)} calls fetch directly`);
    assert.ok(!/from\s+["'](node:)?(https?|net|tls|undici|axios)["']/.test(text), `${relative(DIR, f)} imports a network module`);
  }
});

test("no server code downloads a bulk export or opens a zip", () => {
  for (const f of sourceFiles(SRC)) {
    const rel = relative(SRC, f);
    if (rel.endsWith("securityData/sources.ts") || rel.endsWith("securityData/zip.ts")) continue;
    const text = readFileSync(f, "utf8");
    assert.ok(!/osvBulkUrl|all\.zip/.test(text), `${rel} reaches for a bulk export`);
    assert.ok(!/securityData\/zip/.test(text), `${rel} opens a zip`);
  }
});

test("the job reads no customer table", () => {
  const banned = /\b(repositoriesTable|runsTable|tasksTable|projectsTable|suggestionFilesTable|integrationConfigsTable)\b/;
  for (const f of sourceFiles(DIR)) assert.ok(!banned.test(readFileSync(f, "utf8")), `${relative(DIR, f)} touches a customer table`);
});
