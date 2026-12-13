import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { discover, hintKind, isForbidden, isUnsupported, manifestKind } from "./discover.js";
import { buildInventory } from "./inventory.js";
import { LIMITS } from "./types.js";
import { classifyChange, excludedByPath } from "../preview/classify.js";
import type { FileRead } from "../fileRead.js";

const here = dirname(fileURLToPath(import.meta.url));
const fx = (name: string) => readFileSync(join(here, "__fixtures__", name), "utf8");
const ok = (content: string): FileRead => ({ ok: true, content, bytes: Buffer.byteLength(content) });

function run(files: Record<string, FileRead>) {
  const found = discover(Object.keys(files));
  return buildInventory(found, new Map(Object.entries(files)));
}

// ---------------------------------------------------------------- discovery

test("a .env file is never discovered, whatever its folder or suffix", () => {
  const tree = [".env", ".env.local", "config/.env.production", "app/.envrc", ".ENV", "package.json", ".nvmrc"];
  const found = discover(tree);
  const all = [...found.manifests.map((m) => m.path), ...found.hints.map((h) => h.path)];
  assert.deepEqual(all.sort(), [".nvmrc", "package.json"]);
  for (const p of [".env", "x/.env.test", ".envrc", ".ENV.local"]) {
    assert.equal(isForbidden(p), true, p);
    assert.equal(manifestKind(p), null);
    assert.equal(hintKind(p), null);
  }
});

test("only known names are manifests; excluded folders are skipped; shallowest first", () => {
  const found = discover([
    "services/b/package.json",
    "package.json",
    "node_modules/x/package.json",
    "vendor/github.com/y/go.mod",
    "dist/package-lock.json",
    "services/a/go.mod",
    "README.md",
    "src/index.ts",
    "requirements-dev.txt",
    "src/App/App.csproj",
    "yarn.lock",
  ]);
  assert.deepEqual(
    found.manifests.map((m) => `${m.path}:${m.kind}`),
    ["package.json:package.json", "requirements-dev.txt:requirements", "yarn.lock:yarn-lock", "services/a/go.mod:go.mod", "services/b/package.json:package.json", "src/App/App.csproj:project"],
  );
});

test("discovery caps manifests per repository and counts the rest", () => {
  const tree = Array.from({ length: LIMITS.manifestsPerRepository + 12 }, (_, i) => `svc${String(i).padStart(3, "0")}/go.mod`);
  const found = discover(tree);
  assert.equal(found.manifests.length, LIMITS.manifestsPerRepository);
  assert.equal(found.manifestsOverCap, 12);
  const inv = buildInventory(found, new Map(found.manifests.map((m) => [m.path, ok("module m\nrequire a.b/c v1.0.0\n")])));
  assert.equal(inv.status, "partial", "manifests over the cap make the snapshot partial");
  assert.equal(inv.manifestsOverCap, 12);
});

test("every supported manifest name is one the change preview also knows as a manifest or lockfile", () => {
  const supported = [
    "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "package.json", "Directory.Packages.props",
    "packages.lock.json", "go.mod", "pom.xml", "requirements.txt", "requirements-dev.txt", "App.csproj",
  ];
  for (const p of supported) {
    const kind = manifestKind(p);
    assert.ok(kind && !isUnsupported(kind), p);
    const asLockfile = excludedByPath(p) === "lockfile";
    const preview = classifyChange([{ filePath: p, op: "edit", content: "x" }], null);
    const asManifest = JSON.stringify(preview).includes("config.manifest");
    assert.ok(asLockfile || asManifest, `${p} is not a manifest or lockfile to classifyRules`);
  }
});

// ---------------------------------------------------------------- lockfile + manifest

test("lockfile and manifest together: versions from the lockfile, direct from the manifest (v1)", () => {
  const inv = run({
    "package.json": ok(JSON.stringify({ dependencies: { express: "^4.17.0" } })),
    "package-lock.json": ok(fx("package-lock-v1.json")),
  });
  assert.equal(inv.status, "ready");
  const express = inv.entries.find((e) => e.name === "express")!;
  assert.deepEqual([express.version, express.exact, express.direct, express.manifestPath], ["4.17.1", true, true, "package-lock.json"]);
  assert.equal(inv.entries.find((e) => e.name === "accepts")!.direct, false);
  assert.ok(!inv.entries.some((e) => e.manifestPath === "package.json"), "the manifest's ranges are not stored twice");
  const pj = inv.manifests.find((m) => m.path === "package.json")!;
  assert.deepEqual([pj.parsed, pj.entries, pj.coveredBy], ["read", 0, "package-lock.json"]);
});

test("a workspace lockfile covers its members' package.json; an unrelated folder keeps its own", () => {
  const inv = run({
    "package.json": ok(JSON.stringify({ dependencies: { react: "^18.2.0" } })),
    "packages/a/package.json": ok(JSON.stringify({ dependencies: { express: "^4.18.0" } })),
    "tools/x/package.json": ok(JSON.stringify({ dependencies: { chalk: "^5.0.0" } })),
    "package-lock.json": ok(fx("package-lock-v3.json")),
  });
  assert.equal(inv.manifests.find((m) => m.path === "packages/a/package.json")!.coveredBy, "package-lock.json");
  const chalk = inv.entries.find((e) => e.name === "chalk")!;
  assert.deepEqual([chalk.version, chalk.exact, chalk.manifestPath], ["^5.0.0", false, "tools/x/package.json"]);
});

test("a manifest beside an unsupported lockfile keeps its ranges, and the snapshot is partial", () => {
  const inv = run({
    "package.json": ok(JSON.stringify({ dependencies: { lodash: "^4.17.0" } })),
    "yarn.lock": ok("lodash@^4.17.0:\n  version \"4.17.21\"\n"),
  });
  assert.equal(inv.status, "partial");
  assert.deepEqual(inv.manifests.find((m) => m.path === "yarn.lock"), {
    path: "yarn.lock", kind: "yarn-lock", ecosystem: "npm", parsed: "unsupported", entries: 0, reason: "manifest_unsupported",
  });
  assert.equal(inv.entries.find((e) => e.name === "lodash")!.exact, false);
});

test("NuGet: packages.lock.json covers its project; central props supply versionless references", () => {
  const withLock = run({ "src/App/App.csproj": ok(fx("App.csproj")), "src/App/packages.lock.json": ok(fx("packages.lock.json")) });
  assert.equal(withLock.manifests.find((m) => m.kind === "project")!.coveredBy, "src/App/packages.lock.json");
  assert.ok(withLock.entries.every((e) => e.exact && e.manifestPath === "src/App/packages.lock.json"));

  const withProps = run({ "src/App/App.csproj": ok(fx("App.csproj")), "Directory.Packages.props": ok(fx("Directory.Packages.props")) });
  const project = withProps.manifests.find((m) => m.kind === "project")!;
  assert.equal(project.unresolved, 1, "only $(NotDefinedHere); Dapper's version is in the props file");
  assert.ok(withProps.entries.find((e) => e.name === "Dapper" && e.version === "2.1.35"));

  const alone = run({ "src/App/App.csproj": ok(fx("App.csproj")) });
  assert.equal(alone.manifests[0].unresolved, 2, "with no props file, Dapper is unresolved too");
  assert.equal(alone.status, "partial");
});

test("a Pipfile is covered by its lock; alone it is unsupported", () => {
  const both = run({ Pipfile: ok("[packages]\nflask = '*'\n"), "Pipfile.lock": ok(fx("Pipfile.lock")) });
  assert.equal(both.status, "ready");
  assert.equal(both.manifests.find((m) => m.path === "Pipfile")!.coveredBy, "Pipfile.lock");
  assert.equal(run({ Pipfile: ok("[packages]\n") }).status, "partial");
});

test("pyproject.toml is a manifest only when it declares dependencies", () => {
  const toolsOnly = run({ "pyproject.toml": ok('[tool.ruff]\nline-length = 100\n[project]\nrequires-python = ">=3.11"\n') });
  assert.equal(toolsOnly.status, "ready");
  assert.equal(toolsOnly.manifests.length, 0);
  assert.deepEqual(toolsOnly.runtimes, [{ name: "python", version: ">=3.11", exact: false, source: "pyproject.toml" }]);
  const withDeps = run({ "pyproject.toml": ok('[project]\nname = "x"\ndependencies = ["flask>=3"]\n') });
  assert.equal(withDeps.status, "partial");
  assert.equal(withDeps.manifests[0].reason, "manifest_unsupported");
});

// ---------------------------------------------------------------- never "no dependencies"

test("a file that could not be read is recorded with its reason and makes the snapshot partial", () => {
  for (const reason of ["not_found", "too_large", "read_failed"] as const) {
    const inv = run({ "package-lock.json": { ok: false, reason }, "go.mod": ok("module m\nrequire a.b/c v1.0.0\n") });
    assert.equal(inv.status, "partial", reason);
    const m = inv.manifests.find((x) => x.path === "package-lock.json")!;
    assert.deepEqual([m.parsed, m.reason, m.entries], ["failed", reason, 0]);
  }
});

test("a file that could not be parsed is failed, never read-and-empty", () => {
  const inv = run({ "package-lock.json": ok("{ this is not json"), "pom.xml": ok("<nope/>") });
  assert.equal(inv.status, "partial");
  assert.deepEqual(inv.manifests.map((m) => [m.parsed, m.reason]), [["failed", "parse_failed"], ["failed", "parse_failed"]]);
  assert.equal(inv.entries.length, 0);
});

test("a repository with no dependency files at all is ready and empty, which is a true answer", () => {
  const inv = buildInventory(discover(["src/main.c", "README.md"]), new Map());
  assert.deepEqual([inv.status, inv.manifests.length, inv.entries.length], ["ready", 0, 0]);
});

test("a manifest the reader never answered for is failed, not skipped", () => {
  const found = discover(["go.mod"]);
  assert.equal(buildInventory(found, new Map()).manifests[0].parsed, "failed");
});

test("the per-snapshot entry cap marks the manifests it cut", () => {
  const big = (n: number, prefix: string) =>
    ok(`module m\nrequire (\n${Array.from({ length: n }, (_, i) => `\tex.com/${prefix}${i} v1.0.0`).join("\n")}\n)\n`);
  const files: Record<string, FileRead> = {};
  for (let i = 0; i < 6; i++) files[`s${i}/go.mod`] = big(LIMITS.entriesPerManifest, `p${i}-`);
  const inv = run(files);
  assert.equal(inv.entries.length, LIMITS.entriesPerSnapshot);
  assert.equal(inv.entriesOverCap, 6 * LIMITS.entriesPerManifest - LIMITS.entriesPerSnapshot);
  assert.equal(inv.status, "partial");
  assert.equal(inv.manifests.at(-1)!.reason, "over_cap");
});

// ---------------------------------------------------------------- runtimes and frameworks

test("runtimes from every source, frameworks from the inventory", () => {
  const inv = run({
    ".nvmrc": ok("v20.11.1\n"),
    "web/.node-version": ok("lts/iron\n"),
    ".python-version": ok("3.12\n"),
    "runtime.txt": ok("python-3.11.4\n"),
    "go.mod": ok("module m\ngo 1.22\n"),
    "src/App/App.csproj": ok(fx("App.csproj")),
    "pom.xml": ok(fx("pom.xml")),
    "package.json": ok(JSON.stringify({ engines: { node: ">=20" }, dependencies: { react: "18.2.0", next: "^14.1.0", express: "^4.18.2", "@angular/core": "~17.0.0", vue: "^3.4.0" } })),
    "requirements.txt": ok("Django==4.2.11\nflask>=2\n"),
  });
  const rt = inv.runtimes.map((r) => `${r.name} ${r.version} ${r.exact ? "exact" : "range"} ${r.source}`).sort();
  assert.deepEqual(rt, [
    "dotnet net8.0 exact src/App/App.csproj",
    "go 1.22 range go.mod",
    "java 17 exact pom.xml",
    "node 20.11.1 exact .nvmrc",
    "node >=20 range package.json",
    "python 3.11.4 exact runtime.txt",
    "python 3.12 range .python-version",
  ]);
  const fw = Object.fromEntries(inv.frameworks.map((f) => [f.name, `${f.version}${f.exact ? "" : " (range)"}`]));
  assert.deepEqual(fw, {
    react: "18.2.0",
    angular: "~17.0.0 (range)",
    vue: "^3.4.0 (range)",
    next: "^14.1.0 (range)",
    express: "^4.18.2 (range)",
    aspnetcore: "8.0.1 (range)",
    "spring-boot": "3.2.4",
    django: "4.2.11",
    flask: ">=2 (range)",
  });
});

test("no parser or inventory module makes a request, runs code or reads the environment", () => {
  for (const f of readdirSync(here).filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"))) {
    const src = readFileSync(join(here, f), "utf8");
    for (const banned of [/\bfetch\(/, /child_process/, /\beval\(/, /new Function\(/, /\brequire\(/, /process\.env/, /node:(http|https|net|fs)\b/, /\bimport\(/]) {
      assert.ok(!banned.test(src), `${f} matches ${banned}`);
    }
  }
});
