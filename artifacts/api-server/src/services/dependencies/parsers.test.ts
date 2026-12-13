import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parsePackageJson, parsePackageLock, parsePnpmLock } from "./npm.js";
import { parseNugetLock, parsePackagesProps, parseProjectFile } from "./nuget.js";
import { parseGoMod } from "./go.js";
import { parsePipfileLock, parseRequirements, requiresPython } from "./python.js";
import { parsePom } from "./maven.js";
import { LIMITS, type DepEntry, type ParseResult } from "./types.js";

const here = dirname(fileURLToPath(import.meta.url));
const fx = (name: string) => readFileSync(join(here, "__fixtures__", name), "utf8");
const find = (r: ParseResult, name: string, version?: string) =>
  r.entries.find((e) => e.name === name && (version == null || e.version === version));
const pick = (e: DepEntry | undefined) => e && { version: e.version, exact: e.exact, direct: e.direct };

/** Every parser must survive garbage, empty input and an oversized entry list. */
const PARSERS: Array<[string, (t: string) => ParseResult]> = [
  ["package-lock", parsePackageLock],
  ["pnpm-lock", parsePnpmLock],
  ["package.json", (t) => parsePackageJson(t, "package.json")],
  ["csproj", (t) => parseProjectFile(t, "a.csproj")],
  ["props", parsePackagesProps],
  ["nuget-lock", parseNugetLock],
  ["go.mod", (t) => parseGoMod(t, "go.mod")],
  ["requirements", parseRequirements],
  ["Pipfile.lock", (t) => parsePipfileLock(t, "Pipfile.lock")],
  ["pom", (t) => parsePom(t, "pom.xml")],
];

const MALFORMED = ["", "\u0000\u0001", "{", "[1,2,3]", "<Project", "<<<>>>", "lockfileVersion: [", "null", '{"dependencies": 5}', "﻿".repeat(3)];

test("no parser throws on malformed input, and none returns entries from it", () => {
  for (const [name, parse] of PARSERS) {
    for (const input of MALFORMED) {
      let r: ParseResult;
      assert.doesNotThrow(() => (r = parse(input)), `${name} threw on ${JSON.stringify(input)}`);
      // requirements.txt has no structure to fail: "null" is a valid line naming a package.
      if (name === "requirements" && /^\w+$/.test(input)) continue;
      assert.equal(r!.entries.length, 0, `${name} read entries from ${JSON.stringify(input)}`);
    }
  }
});

test("malformed structured files are failed, never read-and-empty", () => {
  for (const [name, parse] of PARSERS) {
    if (name === "requirements") continue;
    assert.equal(parse("{ not valid").status, "failed", name);
  }
});

// ---------------------------------------------------------------- npm

test("package-lock v1: nested versions exact, aliases resolved, non-registry left out, direct unknown", () => {
  const r = parsePackageLock(fx("package-lock-v1.json"));
  assert.equal(r.status, "read");
  assert.deepEqual(pick(find(r, "express")), { version: "4.17.1", exact: true, direct: null });
  assert.ok(find(r, "debug", "2.6.9") && find(r, "debug", "4.3.4"), "both nested and hoisted copies");
  assert.ok(find(r, "lodash", "4.17.21"), "npm: alias read as the real package");
  assert.equal(find(r, "local-thing"), undefined);
  assert.equal(find(r, "from-git"), undefined);
  assert.deepEqual(r.importerDirs, ["."]);
});

test("package-lock v2: the packages map is read, the root marks direct", () => {
  const r = parsePackageLock(fx("package-lock-v2.json"));
  assert.deepEqual(pick(find(r, "lodash")), { version: "4.17.20", exact: true, direct: true });
  assert.deepEqual(pick(find(r, "minimist")), { version: "1.2.5", exact: true, direct: false });
  assert.equal(r.entries.length, 2);
});

test("package-lock v3: workspaces, nested copies, name overrides, links and git left out", () => {
  const r = parsePackageLock(fx("package-lock-v3.json"));
  assert.equal(r.status, "read");
  assert.deepEqual(pick(find(r, "react")), { version: "18.2.0", exact: true, direct: true });
  assert.equal(find(r, "loose-envify")?.direct, false);
  assert.equal(find(r, "express")?.direct, true, "declared by the workspace member packages/a");
  assert.equal(find(r, "debug")?.direct, false);
  assert.ok(find(r, "@babel/core", "7.24.0"), "scoped name from the path");
  assert.ok(find(r, "string-width", "4.2.3"), "the entry's own name wins over its folder");
  assert.equal(find(r, "@mono/a"), undefined, "a workspace link is not a registry package");
  assert.equal(find(r, "from-git"), undefined);
  assert.deepEqual(r.importerDirs?.sort(), [".", "packages/a"]);
});

test("pnpm-lock v6: keys with a leading slash and peer suffixes; top-level importer marks direct", () => {
  const r = parsePnpmLock(fx("pnpm-lock-v6.yaml"));
  assert.equal(r.status, "read");
  assert.equal(r.entries.length, 6);
  assert.deepEqual(pick(find(r, "react")), { version: "18.2.0", exact: true, direct: true });
  assert.deepEqual(pick(find(r, "react-dom")), { version: "18.2.0", exact: true, direct: true });
  assert.equal(find(r, "vitest")?.direct, true);
  assert.equal(find(r, "loose-envify")?.direct, false);
  assert.ok(find(r, "@babel/core", "7.24.0"));
  assert.deepEqual(r.importerDirs, ["."]);
});

test("pnpm-lock v9: importers, workspace links left out, scoped keys", () => {
  const r = parsePnpmLock(fx("pnpm-lock-v9.yaml"));
  assert.equal(r.status, "read");
  assert.equal(find(r, "express")?.direct, true);
  assert.equal(find(r, "typescript")?.direct, true);
  assert.equal(find(r, "debug")?.direct, false);
  assert.ok(find(r, "@types/node", "24.0.0"));
  assert.equal(find(r, "@workspace/db"), undefined);
  assert.deepEqual(r.importerDirs, [".", "artifacts/api-server"]);
});

test("pnpm-lock: pnpm 10+ two-document lock reads the project, not pnpm's own binaries", () => {
  const text = [
    "---",
    "lockfileVersion: '9.0'",
    "importers:",
    "  .:",
    "    configDependencies: {}",
    "    packageManagerDependencies:",
    "      pnpm:",
    "        specifier: 12.26.0",
    "        version: 12.26.0",
    "packages:",
    "  '@pnpm/exe@12.26.0':",
    "    resolution: {integrity: sha512-x}",
    "",
    "---",
    "lockfileVersion: '9.0'",
    "importers:",
    "  .:",
    "    dependencies:",
    "      express:",
    "        specifier: ^4.18.0",
    "        version: 4.18.2",
    "packages:",
    "  express@4.18.2:",
    "    resolution: {integrity: sha512-y}",
    "  debug@2.6.9:",
    "    resolution: {integrity: sha512-z}",
    "",
  ].join("\n");
  const r = parsePnpmLock(text);
  assert.equal(r.status, "read");
  assert.equal(find(r, "express")?.direct, true);
  assert.equal(find(r, "debug")?.direct, false);
  assert.equal(find(r, "@pnpm/exe"), undefined);
  assert.equal(r.entries.length, 2);
});

test("pnpm-lock: more documents than a lock file has is refused", () => {
  const r = parsePnpmLock(Array(6).fill("---\nlockfileVersion: '9.0'\n").join(""));
  assert.equal(r.status, "failed");
});

test("pnpm-lock: an older lockfile version is unsupported, not empty", () => {
  const r = parsePnpmLock("lockfileVersion: 5.4\npackages:\n  /a/1.0.0:\n    dev: false\n");
  assert.equal(r.status, "failed");
  assert.equal(r.reason, "manifest_unsupported");
});

test("pnpm-lock: an alias bomb is refused, not expanded", () => {
  const bomb = [
    "lockfileVersion: '9.0'",
    "a: &a [x,x,x,x,x,x,x,x,x,x]",
    ...Array.from({ length: 9 }, (_, i) => `${String.fromCharCode(98 + i)}: &${String.fromCharCode(98 + i)} [${Array(10).fill(`*${String.fromCharCode(97 + i)}`).join(",")}]`),
  ].join("\n");
  const started = Date.now();
  const r = parsePnpmLock(bomb);
  assert.equal(r.status, "failed");
  assert.ok(Date.now() - started < 2000);
});

test("package.json alone: ranges not exact, pins exact, non-registry specs and peers left out", () => {
  const r = parsePackageJson(fx("package.json"), "package.json");
  assert.deepEqual(pick(find(r, "express")), { version: "^4.18.2", exact: false, direct: true });
  assert.deepEqual(pick(find(r, "lodash")), { version: "4.17.21", exact: true, direct: true });
  assert.deepEqual(pick(find(r, "left-pad")), { version: "1.3.0", exact: true, direct: true });
  assert.deepEqual(pick(find(r, "chalk")), { version: "^5.3.0", exact: false, direct: true });
  assert.deepEqual(pick(find(r, "anything")), { version: "*", exact: false, direct: true });
  for (const n of ["internal", "local", "gh", "react"]) assert.equal(find(r, n), undefined, n);
  // A tilde range is a range, not a home-directory path.
  assert.deepEqual(pick(find(r, "typescript")), { version: "~5.4.0", exact: false, direct: true });
  const paths = parsePackageJson(JSON.stringify({ dependencies: { a: "~/a", b: "./b", c: "../c", d: "/d" } }), "p");
  assert.equal(paths.entries.length, 0);
  assert.deepEqual(r.runtimes, [{ name: "node", version: ">=20.11", exact: false, source: "package.json" }]);
});

// ---------------------------------------------------------------- NuGet

test("csproj: minimums stay ranges, [x] is exact, same-file properties resolve, the rest is unresolved", () => {
  const r = parseProjectFile(fx("App.csproj"), "src/App/App.csproj");
  assert.equal(r.status, "partial");
  assert.equal(r.reason, "unresolved");
  assert.deepEqual(pick(find(r, "Microsoft.AspNetCore.Authentication.JwtBearer")), { version: "8.0.1", exact: false, direct: true });
  assert.deepEqual(pick(find(r, "Newtonsoft.Json")), { version: "13.0.3", exact: true, direct: true });
  assert.deepEqual(pick(find(r, "Serilog")), { version: "3.1.1", exact: false, direct: true });
  assert.deepEqual(pick(find(r, "Polly")), { version: "[7.0,8.0)", exact: false, direct: true });
  assert.equal(find(r, "Commented.Out"), undefined);
  assert.equal(find(r, "Ignored"), undefined);
  assert.equal(r.unresolved, 1, "$(NotDefinedHere)");
  assert.equal(r.versionless, 1, "Dapper, for Directory.Packages.props");
  assert.equal(find(r, "Newtonsoft.Json")?.line, 9);
  assert.deepEqual(r.runtimes, [{ name: "dotnet", version: "net8.0", exact: true, source: "src/App/App.csproj" }]);
});

test("Directory.Packages.props and packages.lock.json", () => {
  const props = parsePackagesProps(fx("Directory.Packages.props"));
  assert.deepEqual(pick(find(props, "Dapper")), { version: "2.1.35", exact: false, direct: true });
  const lock = parseNugetLock(fx("packages.lock.json"));
  assert.equal(lock.status, "read");
  assert.equal(lock.entries.length, 2, "deduplicated across target frameworks, projects left out");
  assert.deepEqual(pick(find(lock, "Newtonsoft.Json")), { version: "13.0.3", exact: true, direct: true });
  assert.deepEqual(pick(find(lock, "System.Text.Json")), { version: "8.0.0", exact: true, direct: false });
});

// ---------------------------------------------------------------- Go

test("go.mod: require blocks and lines, indirect, replace to a version and to a directory", () => {
  const r = parseGoMod(fx("go.mod"), "svc/go.mod");
  assert.equal(r.status, "read");
  assert.deepEqual(pick(find(r, "github.com/gin-gonic/gin")), { version: "v1.9.1", exact: true, direct: true });
  assert.equal(find(r, "golang.org/x/net")?.direct, false);
  assert.ok(find(r, "example.com/pseudo", "v0.0.0-20240101000000-abcdef123456"));
  assert.ok(find(r, "github.com/stretchr/testify", "v1.9.0"));
  assert.ok(find(r, "github.com/new/thing", "v1.2.0"), "replaced to another module");
  assert.equal(find(r, "github.com/old/thing"), undefined);
  assert.equal(find(r, "github.com/local/fork"), undefined, "replaced by a directory");
  assert.equal(find(r, "github.com/bad/one"), undefined, "exclude is not a requirement");
  assert.equal(find(r, "github.com/gin-gonic/gin")?.line, 8);
  assert.deepEqual(r.runtimes, [{ name: "go", version: "1.22", exact: false, source: "svc/go.mod" }]);
});

// ---------------------------------------------------------------- PyPI

test("requirements.txt: == is exact, everything else a range, URLs and options left out", () => {
  const r = parseRequirements(fx("requirements.txt"));
  assert.deepEqual(pick(find(r, "django")), { version: "4.2.11", exact: true, direct: true });
  assert.deepEqual(pick(find(r, "flask")), { version: ">=2.0,<3", exact: false, direct: true });
  assert.deepEqual(pick(find(r, "requests")), { version: "~=2.31", exact: false, direct: true });
  assert.deepEqual(pick(find(r, "some-package-name")), { version: "1.0.0", exact: true, direct: true });
  assert.deepEqual(pick(find(r, "numpy")), { version: "*", exact: false, direct: true });
  assert.deepEqual(pick(find(r, "urllib3")), { version: "==2.*", exact: false, direct: true });
  assert.deepEqual(pick(find(r, "pkg")), { version: "3.4.5", exact: true, direct: true });
  assert.deepEqual(pick(find(r, "long-line")), { version: "1.0", exact: true, direct: true });
  for (const n of ["r", "mypkg", "base"]) assert.equal(find(r, n), undefined, n);
  assert.equal(r.entries.length, 8);
  assert.equal(r.unresolved, 1, "the line that is not a requirement");
  assert.equal(r.status, "partial");
  assert.equal(find(r, "django")?.line, 2);
});

test("Pipfile.lock: exact versions, editable entries left out, runtime from _meta", () => {
  const r = parsePipfileLock(fx("Pipfile.lock"), "Pipfile.lock");
  assert.equal(r.status, "read");
  assert.deepEqual(pick(find(r, "flask")), { version: "3.0.2", exact: true, direct: null });
  assert.ok(find(r, "werkzeug", "3.0.1"), "name normalised");
  assert.ok(find(r, "pytest", "8.0.0"));
  assert.equal(r.entries.length, 3);
  assert.deepEqual(r.runtimes, [{ name: "python", version: "3.11", exact: false, source: "Pipfile.lock" }]);
});

test("requires-python is read from the [project] table only", () => {
  const text = '[tool.black]\nrequires-python = "no"\n[project]\nname = "x"\nrequires-python = ">=3.10"\n';
  assert.deepEqual(requiresPython(text, "pyproject.toml"), { name: "python", version: ">=3.10", exact: false, source: "pyproject.toml" });
  assert.equal(requiresPython("[tool.x]\nrequires-python = '3'\n", "p"), null);
});

// ---------------------------------------------------------------- Maven

test("pom.xml: literal, same-file property, managed here, unresolved parent and BOM", () => {
  const r = parsePom(fx("pom.xml"), "pom.xml");
  assert.equal(r.status, "partial");
  assert.equal(r.reason, "unresolved");
  assert.deepEqual(pick(find(r, "com.fasterxml.jackson.core:jackson-databind")), { version: "2.17.0", exact: true, direct: true });
  assert.deepEqual(pick(find(r, "com.google.guava:guava")), { version: "33.1.0-jre", exact: true, direct: true });
  assert.deepEqual(pick(find(r, "org.apache.commons:commons-lang3")), { version: "3.14.0", exact: true, direct: true });
  assert.deepEqual(pick(find(r, "org.example:ranged")), { version: "[1.0,2.0)", exact: false, direct: true });
  assert.deepEqual(pick(find(r, "com.example:sibling")), { version: "0.0.1", exact: true, direct: true });
  // spring-boot-starter-web (version in the parent) and awssdk s3 (version in an imported BOM).
  assert.equal(r.unresolved, 2);
  assert.equal(find(r, "org.springframework.boot:spring-boot-starter-web"), undefined);
  assert.equal(find(r, "excluded.group:excluded"), undefined);
  assert.equal(find(r, "plugin.only:dep"), undefined, "build plugin dependencies are not the project's");
  assert.equal(find(r, "software.amazon.awssdk:bom"), undefined, "an import-scope BOM is not a dependency");
  assert.deepEqual(r.parent, { groupId: "org.springframework.boot", artifactId: "spring-boot-starter-parent", version: "3.2.4" });
  assert.deepEqual(r.runtimes, [{ name: "java", version: "17", exact: true, source: "pom.xml" }]);
});

test("pom.xml with every version literal is read, not partial", () => {
  const pom = `<project><dependencies><dependency><groupId>a</groupId><artifactId>b</artifactId><version>1.0</version></dependency></dependencies></project>`;
  const r = parsePom(pom, "pom.xml");
  assert.equal(r.status, "read");
  assert.deepEqual(r.entries.map((e) => e.name), ["a:b"]);
});

// ---------------------------------------------------------------- caps

test("every parser caps entries per manifest and records how many were over", () => {
  const n = LIMITS.entriesPerManifest + 25;
  const names = Array.from({ length: n }, (_, i) => `p${i}`);
  const cases: Array<[string, ParseResult]> = [
    ["package-lock", parsePackageLock(JSON.stringify({ lockfileVersion: 3, packages: Object.fromEntries([["", {}], ...names.map((p) => [`node_modules/${p}`, { version: "1.0.0" }])]) }))],
    ["pnpm-lock", parsePnpmLock(`lockfileVersion: '9.0'\npackages:\n${names.map((p) => `  ${p}@1.0.0: {}`).join("\n")}\n`)],
    ["package.json", parsePackageJson(JSON.stringify({ dependencies: Object.fromEntries(names.map((p) => [p, "1.0.0"])) }), "package.json")],
    ["csproj", parseProjectFile(`<Project>${names.map((p) => `<PackageReference Include="${p}" Version="1.0.0" />`).join("")}</Project>`, "a.csproj")],
    ["props", parsePackagesProps(`<Project>${names.map((p) => `<PackageVersion Include="${p}" Version="1.0.0" />`).join("")}</Project>`)],
    ["nuget-lock", parseNugetLock(JSON.stringify({ version: 1, dependencies: { net8: Object.fromEntries(names.map((p) => [p, { type: "Direct", resolved: "1.0.0" }])) } }))],
    ["go.mod", parseGoMod(`module m\nrequire (\n${names.map((p) => `\tex.com/${p} v1.0.0`).join("\n")}\n)\n`, "go.mod")],
    ["requirements", parseRequirements(names.map((p) => `${p}==1.0.0`).join("\n"))],
    ["Pipfile.lock", parsePipfileLock(JSON.stringify({ default: Object.fromEntries(names.map((p) => [p, { version: "==1.0.0" }])) }), "Pipfile.lock")],
    ["pom", parsePom(`<project><dependencies>${names.map((p) => `<dependency><groupId>g</groupId><artifactId>${p}</artifactId><version>1.0</version></dependency>`).join("")}</dependencies></project>`, "pom.xml")],
  ];
  for (const [name, r] of cases) {
    assert.equal(r.entries.length, LIMITS.entriesPerManifest, name);
    assert.equal(r.overCap, 25, name);
    assert.equal(r.status, "partial", name);
    assert.equal(r.reason, "over_cap", name);
  }
});

test("an oversized file is parsed within bounds and values are length-capped", () => {
  // 5 MB of one requirement line: refused as unresolved, not stored.
  const r = parseRequirements("a" + "b".repeat(5 * 1024 * 1024) + "==1.0");
  assert.equal(r.entries.length, 0);
  const long = parsePackageJson(JSON.stringify({ dependencies: { ok: "1.0.0", ["x".repeat(500)]: "1.0.0", bad: "1".repeat(500) } }), "p");
  assert.deepEqual(long.entries.map((e) => e.name), ["ok"]);
  assert.equal(long.status, "partial", "values that could not be stored are counted, not dropped silently");
  // A 9 MB lockfile parses in well under a second per MB.
  const big = JSON.stringify({ lockfileVersion: 3, packages: Object.fromEntries([["", {}], ...Array.from({ length: 19_000 }, (_, i) => [`node_modules/pkg-${i}`, { version: "1.0.0", resolved: "https://registry.npmjs.org/" + "x".repeat(400) }])]) });
  assert.ok(big.length > 8 * 1024 * 1024);
  const started = Date.now();
  assert.equal(parsePackageLock(big).entries.length, 19_000);
  assert.ok(Date.now() - started < 5000);
});
