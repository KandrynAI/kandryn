/**
 * The never-read filter (M-0): data-layer checks.
 *
 * The unit tests (src/services/neverRead*.test.ts) cover the rules, the
 * guards and every reader that runs without a database. This suite covers
 * what only Postgres and the real routes can say: a fixture repository with
 * one file of each never-read kind, each holding a unique marker, goes through
 * stack detection (GitService.connect, which writes the row), the dependency
 * read (dispatcher step 8b's reader), the indexing callback and an uploaded
 * graph; then EVERY row of EVERY table, every response and every log line is
 * searched for the markers. The repository page's counts are checked too:
 * the right numbers, and nothing at zero. An outsider gets 404.
 *
 * The provider is a fake behind the real filter (GitService.forClient), so
 * nothing leaves the machine. Needs DATABASE_URL; truncates repositories and
 * the dependency tables.
 */
import express from "express";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import type { Repository } from "@workspace/db";
import { logger } from "../../src/lib/logger.js";
import { GitService, type GitProviderClient } from "../../src/services/gitService.js";
import { claimRepository, readClaimedRepository } from "../../src/services/dependencyInventoryService.js";
import repositoriesRouter from "../../src/routes/repositories.js";
import internalRouter from "../../src/routes/internal.js";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const OWNER = "user_nr_owner";
const OUTSIDER = "user_nr_outsider";
const M = (k: string) => `NRDATA-${k}-5d1e`;

const NEVER: Record<string, string> = {
  "Packages/Registration/Globals/2+PATIENT.zwr": `OSEHRA ZGO Export: PATIENT\n09-NOV-2018 16:15:26 ZWR\n^DPT(1,0)="${M("zwr")}"\n`,
  "Packages/Registration/Globals/extra.json": `{"x":"${M("globals")}"}`,
  "exports/a.gsa": M("gsa"),
  "exports/a.gbl": M("gbl"),
  "exports/a.glo": M("glo"),
  "patches/DG_5.3_1.KID": M("kid"),
  "db/mumps.dat": M("dat"),
  "g/yottadb.gld": M("gld"),
  "j/a.mjl": M("mjl"),
  "data/a.sqlite": M("sqlite"),
  "data/a.db": M("db"),
  "data/a.bak": M("bak"),
  "data/a.dump": M("dump"),
  "data/a.mdb": M("mdb"),
  "data/a.accdb": M("accdb"),
  "data/a.sqlite3": M("sqlite3"),
  "in/adt.hl7": `MSH|^~\\&|A|B|C|D|1||ADT^A01|1|P|2.5\nPID|1||${M("hl7")}\n`,
  ".env": `K=${M("env")}\n`,
  "src/export.go": `Global output\n09-NOV-2018 16:15:26\n^DPT(1,0)\n${M("goexport")}\n`,
  "package.json.bak": M("pkgbak"),
};
const CONTENT_ONLY = ["src/export.go"];
const READABLE: Record<string, string> = {
  "package.json": JSON.stringify({ name: "f", dependencies: { express: "4.18.2" } }),
  "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: { express: "4.18.2" } }, "node_modules/express": { version: "4.18.2" } } }),
  "src/server.go": "package main\n\nfunc main() {}\n",
  "src/index.ts": "export const x = 1;\n",
};
const FILES = { ...NEVER, ...READABLE };
const MARKERS = Object.values(NEVER).map((t) => t.match(/NRDATA-[a-z0-9]+-5d1e/)![0]);
const PATH_NEVER_COUNT = Object.keys(NEVER).length - CONTENT_ONLY.length;

class FakeProvider implements GitProviderClient {
  requested: string[] = [];
  constructor(private readonly files: Record<string, string>) {}
  async fetchFilePaths() {
    return Object.keys(this.files);
  }
  async fetchFileTree() {
    return { paths: Object.keys(this.files), truncated: false };
  }
  async fetchFileContent(p: string) {
    this.requested.push(p);
    return this.files[p] ?? "";
  }
  async readFile(p: string) {
    this.requested.push(p);
    const c = this.files[p];
    return c == null ? { ok: false as const, reason: "not_found" as const } : { ok: true as const, content: c, bytes: c.length };
  }
  async fetchFileWithSha(p: string) {
    this.requested.push(p);
    return p in this.files ? { content: this.files[p], sha: "s" } : null;
  }
  async fetchFileWithShaAt(p: string) {
    return this.fetchFileWithSha(p);
  }
  async createBranch() {}
  async getDefaultBranchSha() {
    return "abc123";
  }
  async getBranchSha() {
    return "abc123";
  }
  async commitChanges() {
    return "sha";
  }
  async createPullRequest() {
    return "https://example.invalid/pr/1";
  }
}

const logged: string[] = [];
for (const l of ["trace", "debug", "info", "warn", "error", "fatal"] as const) {
  const orig = (logger as unknown as Record<string, (...a: unknown[]) => void>)[l].bind(logger);
  (logger as unknown as Record<string, unknown>)[l] = (...args: unknown[]) => {
    logged.push(JSON.stringify(args, (_k, v) => (v instanceof Error ? { name: v.name, message: v.message, stack: v.stack } : v)));
    orig(...args);
  };
}

async function newRepo(userId: string): Promise<Repository> {
  const rows = await db.execute<{ id: number }>(sql`
    INSERT INTO repositories (user_id, name, provider, url, default_branch, stack_profile)
    VALUES (${userId}, 'r', 'github', 'https://github.com/o/r', 'main', '{}'::jsonb) RETURNING id`);
  const [row] = (await db.execute(sql`SELECT * FROM repositories WHERE id = ${rows.rows[0].id}`)).rows as Array<Record<string, unknown>>;
  return { id: row.id, defaultBranch: "main", stackProfile: {}, userId } as unknown as Repository;
}

/** Every row of every table in the public schema, as text. */
async function everyRow(): Promise<string> {
  const tables = (await db.execute<{ t: string }>(sql`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'`)).rows.map((r) => r.t);
  const out: string[] = [];
  for (const t of tables) {
    const rows = await db.execute(sql.raw(`SELECT row_to_json(x)::text AS j FROM "${t}" x`));
    for (const r of rows.rows as Array<{ j: string }>) out.push(r.j);
  }
  return out.join("\n");
}

const hasMarker = (text: string) => MARKERS.filter((m) => text.includes(m));

async function main() {
  await db.execute(sql`TRUNCATE dependency_alerts, repository_dependencies, dependency_snapshots, repositories RESTART IDENTITY CASCADE`);
  const responses: string[] = [];

  console.log("Stack detection writes counts, never content");
  const repo = await newRepo(OWNER);
  const provider = new FakeProvider(FILES);
  const git = GitService.forClient(repo, provider);
  await git.connect();
  const [row] = (await db.execute<{ never_read_summary: { total: number; kinds: Array<{ kind: string; count: number }> } | null; stack_profile: unknown }>(
    sql`SELECT never_read_summary, stack_profile FROM repositories WHERE id = ${repo.id}`,
  )).rows;
  check("the summary counts every path-rule file", row.never_read_summary?.total === PATH_NEVER_COUNT, JSON.stringify(row.never_read_summary));
  check(
    "by kind, in display order",
    JSON.stringify(row.never_read_summary?.kinds.map((k) => k.kind)) === JSON.stringify(["global_export", "transport", "database", "health_message", "environment"]),
  );
  check("the summary holds no path", !JSON.stringify(row.never_read_summary).includes("/") && !JSON.stringify(row.never_read_summary).includes(".zwr"));
  check(
    "detection requested no never-read path (content-only files may be fetched, then dropped)",
    provider.requested.every((p) => !(p in NEVER) || CONTENT_ONLY.includes(p)),
    JSON.stringify(provider.requested),
  );

  console.log("The dependency read");
  await db.execute(sql`UPDATE repositories SET never_read_summary = NULL WHERE id = ${repo.id}`);
  const depProvider = new FakeProvider(FILES);
  const depGit = GitService.forClient(repo, depProvider);
  const claimed = await claimRepository(repo.id);
  const result = await readClaimedRepository(claimed!, async () => ({
    defaultBranchSha: () => depGit.defaultBranchSha(),
    tree: () => depGit.fetchFileTree(),
    readFile: (p) => depGit.readFile(p),
    neverReadSummary: () => depGit.neverReadSummary(),
  }));
  check("the read finished ready", result.status === "ready", result.status);
  check("it requested no never-read path", depProvider.requested.every((p) => !(p in NEVER)), JSON.stringify(depProvider.requested));
  const [afterDep] = (await db.execute<{ total: number }>(sql`SELECT (never_read_summary->>'total')::int AS total FROM repositories WHERE id = ${repo.id}`)).rows;
  check("it refreshed the summary", afterDep.total === PATH_NEVER_COUNT, String(afterDep.total));

  console.log("Graphs");
  process.env.GRAPHIFY_SERVICE_SECRET = "nr-secret";
  const app = express();
  app.use(express.json({ limit: "5mb" }));
  app.use((req, _res, next) => {
    (req as unknown as { userId: string }).userId = String(req.headers["x-user"] ?? "");
    next();
  });
  app.use("/api", internalRouter);
  app.use("/api", repositoriesRouter);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const call = async (method: string, path: string, user: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json", "x-user": user, ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    responses.push(text);
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: r.status, text, body: json };
  };
  try {
    // A content-only file never reaches a graph: the indexing service removes it
    // before extraction (graphify-service/tests/test_never_read.py). By path,
    // this server drops the rest even from a service without that step.
    const node = (p: string) => ({ id: `${p}::n`, label: p in NEVER && !CONTENT_ONLY.includes(p) ? M("label") : "n", fileType: "code", sourceFile: p, sourceLocation: `${p}:1` });
    MARKERS.push(M("label"));
    const graph = {
      nodes: Object.keys(FILES).map(node),
      edges: [{ source: "Packages/Registration/Globals/2+PATIENT.zwr::n", target: "src/index.ts::n", relation: "imports", confidence: "EXTRACTED" }],
      metadata: { files: 0, nodes: 0, edges: 0 },
    };
    const cb = await call("POST", "/internal/graphify-callback", "", { repo_id: repo.id, graph, error: null }, { "x-service-secret": "nr-secret" });
    const [g] = (await db.execute<{ graph_json: { nodes: Array<{ sourceFile: string }>; edges: unknown[] }; graph_node_count: number }>(
      sql`SELECT graph_json, graph_node_count FROM repositories WHERE id = ${repo.id}`,
    )).rows;
    const stored = g.graph_json.nodes.map((n) => n.sourceFile).sort();
    check("the indexing callback stores no never-read node", cb.status === 200 && stored.every((p) => !(p in NEVER) || CONTENT_ONLY.includes(p)), JSON.stringify(stored));
    check("...nor an edge touching one, and counts what it kept", g.graph_json.edges.length === 0 && g.graph_node_count === stored.length);

    // A failed index: only a code and a reference are kept, whatever text the
    // service sends (an older service sends `error` text that can quote a file).
    const failing = await newRepo(OWNER);
    MARKERS.push(M("error"));
    const oldStyle = await call("POST", "/internal/graphify-callback", "", { repo_id: failing.id, graph: null, error: `graphify produced no graph: ${M("error")}` }, { "x-service-secret": "nr-secret" });
    const [f1] = (await db.execute<{ graph_error: string | null }>(sql`SELECT graph_error FROM repositories WHERE id = ${failing.id}`)).rows;
    check("a failure callback with text stores a code, not the text", oldStyle.status === 200 && f1.graph_error === "graph_index_failed", f1.graph_error ?? "null");
    await call("POST", "/internal/graphify-callback", "", { repo_id: failing.id, graph: null, error_code: "graph_extract_failed", reference: "a1b2c3d4e5f6", error: M("error") }, { "x-service-secret": "nr-secret" });
    const gs = await call("GET", `/repositories/${failing.id}/graph`, OWNER);
    check(
      "...and the graph status reads the fixed wording with the service's reference",
      gs.status === 200 && (gs.body.failure as { code?: string } | null)?.code === "graph_extract_failed" && gs.body.reference === "a1b2c3d4e5f6" && gs.body.error === (gs.body.failure as { sentence?: string } | null)?.sentence,
      gs.text.slice(0, 300),
    );

    // GET /repositories/:id: the counts for the owner, nothing for an outsider.
    await db.execute(sql`UPDATE repositories SET project_id = NULL WHERE id = ${repo.id}`);
    const own = await call("GET", `/repositories/${repo.id}`, OWNER);
    const nr = own.body.neverRead as { total: number; kinds: Array<{ kind: string; count: number }> } | null;
    check(
      "the repository page gets the total and the kinds with counts",
      own.status === 200 && nr?.total === PATH_NEVER_COUNT && nr.kinds.reduce((n, k) => n + k.count, 0) === PATH_NEVER_COUNT,
      own.text.slice(0, 300),
    );
    check("...and no stored summary field, path or user id beyond the row's handle", !("neverReadSummary" in own.body) && !own.text.includes(".zwr"));
    const out = await call("GET", `/repositories/${repo.id}`, OUTSIDER);
    check("an outsider gets 404", out.status === 404);

    const clean = await newRepo(OWNER);
    const cleanGit = GitService.forClient(clean, new FakeProvider(READABLE));
    await cleanGit.connect();
    const zero = await call("GET", `/repositories/${clean.id}`, OWNER);
    check("a repository with none: neverRead is null, so the page shows nothing", zero.status === 200 && zero.body.neverRead === null, JSON.stringify(zero.body.neverRead));
    const [zrow] = (await db.execute<{ s: unknown }>(sql`SELECT never_read_summary AS s FROM repositories WHERE id = ${clean.id}`)).rows;
    check("...its stored summary says zero", JSON.stringify(zrow.s).includes('"total":0'));
  } finally {
    server.close();
  }

  console.log("Nowhere");
  const rows = await everyRow();
  check("no stored row in any table holds a marker", hasMarker(rows).length === 0, hasMarker(rows).join(","));
  check("no response holds a marker", hasMarker(responses.join("\n")).length === 0, hasMarker(responses.join("\n")).join(","));
  check("no log line holds a marker", hasMarker(logged.join("\n")).length === 0, hasMarker(logged.join("\n")).join(","));

  console.log(`\n${pass} passed, ${fail} failed`);
  await pool.end();
  process.exit(fail ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await pool.end().catch(() => {});
  process.exit(1);
});
