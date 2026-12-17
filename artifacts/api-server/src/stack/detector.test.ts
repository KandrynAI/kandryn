import { test } from "node:test";
import assert from "node:assert/strict";
import { detectStack, type StackProfile } from "./detector.js";
import { buildStackAwarePrompt, describeStack } from "../services/stackPromptBuilder.js";
import { DetectRepositoryStackResponse, ListRepositoriesResponseItem } from "@workspace/api-zod";

test("Go is detected from go.mod, and only from a file named exactly that", async () => {
  const go = await detectStack(["go.mod", "cmd/main.go"]);
  assert.deepEqual([go.backend, go.language, go.packageManager], ["go", "go", "go"]);
  const nested = await detectStack(["services/api/go.mod"]);
  assert.equal(nested.backend, "go");
  const notGo = await detectStack(["algo.mod", "package.json"]);
  assert.deepEqual([notGo.backend, notGo.language], ["nodejs", "javascript"]);
});

test("the values detection emits pass the API's response schema", async () => {
  const go = await detectStack(["go.mod"]);
  assert.equal(go.database, "unknown");
  assert.doesNotThrow(() => DetectRepositoryStackResponse.parse(go));
});

const BASE: StackProfile = {
  frontend: "react",
  backend: "nodejs",
  database: "postgresql",
  language: "typescript",
  testFramework: "jest",
  packageManager: "npm",
};
const WITH_VERSIONS: StackProfile = {
  ...BASE,
  versions: {
    runtimes: [{ name: "node", version: "20.11.1", exact: true, source: ".nvmrc" }],
    frameworks: [{ name: "react", version: "18.2.0", exact: true, source: "package-lock.json" }],
    snapshotId: 7,
    readAt: "2026-12-13T00:00:00.000Z",
  },
};

test("a profile from before SD-1b (no versions) and one with versions read the same to every existing reader", () => {
  assert.equal(describeStack(WITH_VERSIONS), describeStack(BASE));
  assert.equal(buildStackAwarePrompt(WITH_VERSIONS), buildStackAwarePrompt(BASE));
  // The repository response schema keeps the six fields and drops the new one,
  // so the API's shape is unchanged until a reader asks for versions.
  const row = {
    id: 1, name: "r", provider: "github", url: "https://github.com/o/r", defaultBranch: "main",
    needsReconfiguration: false, needsVerification: false, createdAt: new Date().toISOString(),
  };
  const parsed = ListRepositoriesResponseItem.parse({ ...row, stackProfile: WITH_VERSIONS });
  assert.deepEqual(parsed.stackProfile, BASE);
  assert.deepEqual(ListRepositoriesResponseItem.parse({ ...row, stackProfile: BASE }).stackProfile, BASE);
});

// ---------------------------------------------------------------------------
// M-1: recognizing an M repository, and no change for any other stack.
// ---------------------------------------------------------------------------
import { readFileSync } from "node:fs";
import { SUPPORTED_FIXTURES, M_FIXTURES, type StackFixture } from "./stackFixtures.js";
import { detectM, looksLikeRoutine, routineNameForPath, sampleMFiles, MAX_SAMPLE } from "./mDetect.js";
import { normalizeStackProfile, STACK_FIELDS, STACK_VALUES } from "../../../../shared/types/stack.js";

function detectFixture(f: StackFixture, reads: string[] = []) {
  return detectStack(Object.keys(f.files), async (p) => {
    reads.push(p);
    return f.files[p] ?? null;
  });
}

const BEFORE = JSON.parse(
  readFileSync(new URL("./__fixtures__/stackProfiles.before.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

test("every stack supported before M-1 gets exactly the profile it got before", async () => {
  assert.deepEqual(Object.keys(BEFORE).sort(), Object.keys(SUPPORTED_FIXTURES).sort());
  for (const [name, fixture] of Object.entries(SUPPORTED_FIXTURES)) {
    assert.deepEqual(await detectFixture(fixture), BEFORE[name], name);
  }
});

test("a VistA-shaped repository is M with the vista backend and M-Unit", async () => {
  const p = await detectFixture(M_FIXTURES.vista);
  assert.deepEqual(p, {
    frontend: "none",
    backend: "vista",
    database: "unknown",
    language: "m",
    testFramework: "m-unit",
    packageManager: "none",
  });
});

test("an M repository with no Packages folder is M with the plain m backend and no framework", async () => {
  const p = await detectFixture(M_FIXTURES["m-no-packages"]);
  assert.deepEqual([p.language, p.backend, p.testFramework, p.packageManager, p.frontend], ["m", "m", "none", "none", "none"]);
});

test("Objective-C and MATLAB repositories are not M", async () => {
  const objc = await detectFixture(SUPPORTED_FIXTURES["objective-c"]);
  assert.notEqual(objc.language, "m");
  const matlab = await detectFixture(SUPPORTED_FIXTURES.matlab);
  assert.notEqual(matlab.language, "m");
});

test("a mixed repository: M routines beside a JavaScript tool read as M; a mostly Objective-C one does not", async () => {
  assert.equal((await detectFixture(M_FIXTURES.mixed)).language, "m");
  assert.notEqual((await detectFixture(M_FIXTURES["mixed-objc-majority"])).language, "m");
});

test("an empty repository is not M", async () => {
  assert.notEqual((await detectFixture(SUPPORTED_FIXTURES.empty)).language, "m");
});

test("the .m extension alone never makes a repository M", async () => {
  const paths = ["a/ZZA.m", "a/ZZB.m", "a/ZZC.m"];
  // No reader: nothing but extensions, which never decide.
  assert.equal((await detectStack(paths)).language, "javascript");
  assert.equal((await detectM(paths)).isM, false);
  // A reader that returns text that is not a routine.
  const prose = await detectStack(paths, async () => "Just some notes.\nNothing here.\n");
  assert.notEqual(prose.language, "m");
  // The right shape, but the name on the first line is not the file's.
  assert.equal(looksLikeRoutine("a/ZZA.m", "ZZB ;x\n ;;1.0\n"), false);
});

test("routine form: name and comment, then a double-semicolon line; _NAME.m is a percent routine", () => {
  assert.equal(routineNameForPath("Packages/X/Routines/_ZZS.m"), "%ZZS");
  assert.equal(looksLikeRoutine("r/_ZZS.m", "%ZZS ;x\n ;;1.0\n"), true);
  assert.equal(looksLikeRoutine("r/ZZA.m", "ZZA ;x\n ;;1.0\n Q\n"), true);
  assert.equal(looksLikeRoutine("r/ZZA.m", "ZZA ;x\n ;1.0\n"), false, "single semicolon");
  assert.equal(looksLikeRoutine("r/ZZA.m", "ZZA ;x\n ;;1.0\n#import <x.h>\n"), false, "Objective-C marker");
  assert.equal(looksLikeRoutine("r/ZZA.m", "ZZA ;x\n ;;1.0\n% matlab comment\n"), false, "MATLAB comment");
  assert.equal(looksLikeRoutine("r/ZZA.m", "ZZA ;x\n ;;1.0\nfunction y = f(x)\n"), false, "MATLAB function");
});

test("at most 40 .m files are sampled, and only those are read", async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 200; i++) files[`src/ZZ${String(i).padStart(3, "0")}.m`] = `ZZ${String(i).padStart(3, "0")} ;x\n ;;1\n`;
  const reads: string[] = [];
  const p = await detectFixture({ files }, reads);
  assert.equal(p.language, "m");
  assert.equal(sampleMFiles(Object.keys(files)).length, MAX_SAMPLE);
  assert.ok(reads.length <= MAX_SAMPLE + 1, `read ${reads.length}`);
  assert.ok(reads.every((r) => r.endsWith(".m") || r === "Packages.csv"));
});

test("every value the detector can emit is in the shared list and passes the API's schema", async () => {
  const all = [
    ...Object.values(SUPPORTED_FIXTURES),
    ...Object.values(M_FIXTURES),
  ];
  for (const f of all) {
    const p = await detectFixture(f);
    for (const field of STACK_FIELDS) {
      assert.ok((STACK_VALUES[field] as readonly string[]).includes(p[field]), `${field}=${p[field]}`);
    }
    assert.doesNotThrow(() => DetectRepositoryStackResponse.parse(p));
  }
});

test("a stored profile with a value the code does not know reads as unknown and never fails the schema", () => {
  const stored = { frontend: "svelte", backend: "elixir", database: "cockroach", language: "cobol", testFramework: "rspec", packageManager: "cargo", versions: { x: 1 } };
  const n = normalizeStackProfile(stored)!;
  for (const field of STACK_FIELDS) assert.equal(n[field], "unknown", field);
  assert.doesNotThrow(() => DetectRepositoryStackResponse.parse(n));
  const row = {
    id: 1, name: "r", provider: "github", url: "https://github.com/o/r", defaultBranch: "main",
    needsReconfiguration: false, needsVerification: false, createdAt: new Date().toISOString(),
  };
  assert.doesNotThrow(() => ListRepositoriesResponseItem.parse({ ...row, stackProfile: n }));
  assert.equal(normalizeStackProfile(null), null);
  assert.equal(normalizeStackProfile("x"), null);
  // A known profile is kept as it is.
  assert.deepEqual(normalizeStackProfile(BASE), BASE);
});
