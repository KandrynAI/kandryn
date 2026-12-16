/**
 * The secrets check (SD-2): data-layer checks.
 *
 * The pattern rules are unit tests beside the source (secretsCheck.test.ts).
 * These cover what only a real database and a real route can say: the route's
 * access rule (a member and an admin of the project's workspace read it, an
 * admin of another workspace gets 404), the states (not committed, checked,
 * could not run), that a .env file's content is never selected, and that a
 * planted fake key and its hashes appear nowhere: not in a response, not in a
 * log line, not in any table the check could write to.
 *
 * Nothing leaves the machine. Needs DATABASE_URL. Deletes its own rows.
 */
import express from "express";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  db,
  pool,
  projectsTable,
  repositoriesTable,
  runsTable,
  suggestionFilesTable,
  suggestionsTable,
  tasksTable,
  teamMembersTable,
  teamsTable,
} from "@workspace/db";
import runSecretsRouter from "../../src/routes/runSecrets.js";
import { computeFileDiff } from "../../src/services/diffService.js";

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

const P = "SECV ";
const U = { owner: "user_secv_owner", member: "user_secv_member", admin: "user_secv_admin", outsider: "user_secv_outsider" };
const mix = (n: number) => Array.from({ length: n }, (_, i) => "aB3dE7gH9kLmN2pQrS5tUvW8xYz4"[(i * 5 + 1) % 28]).join("");
// Assembled at run time, so no secret-shaped literal sits in the repository.
const VALUE = `${"gh" + "p_"}${mix(36)}`;
const ENV_VALUE = `${"sk" + "_live_"}${mix(30)}`;

function leakForms(value: string): string[] {
  const forms = [value];
  for (let i = 0; i + 6 <= value.length; i++) forms.push(value.slice(i, i + 6));
  for (const alg of ["sha256", "sha1", "md5", "sha512"]) {
    forms.push(createHash(alg).update(value).digest("hex"), createHash(alg).update(value).digest("base64"));
  }
  forms.push(Buffer.from(value).toString("base64"));
  return forms;
}
const leaks = (text: string) => [VALUE, ENV_VALUE].flatMap(leakForms).filter((f) => text.includes(f));

async function cleanup() {
  const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(sql`${projectsTable.name} LIKE ${P + "%"}`);
  for (const p of projects) {
    await db.execute(sql`DELETE FROM suggestion_files WHERE suggestion_id IN (SELECT s.id FROM suggestions s JOIN runs r ON r.id = s.run_id WHERE r.project_id = ${p.id})`);
    await db.execute(sql`DELETE FROM suggestions WHERE run_id IN (SELECT id FROM runs WHERE project_id = ${p.id})`);
    await db.execute(sql`DELETE FROM runs WHERE project_id = ${p.id}`);
    await db.execute(sql`DELETE FROM tasks WHERE project_id = ${p.id}`);
    await db.execute(sql`DELETE FROM repositories WHERE project_id = ${p.id}`);
    await db.execute(sql`DELETE FROM projects WHERE id = ${p.id}`);
  }
  await db.execute(sql`DELETE FROM audit_log WHERE user_id IN (${sql.join(Object.values(U).map((u) => sql`${u}`), sql`, `)})`);
  await db.execute(sql`DELETE FROM team_members WHERE team_id IN (SELECT id FROM teams WHERE name LIKE ${P + "%"})`);
  await db.execute(sql`DELETE FROM teams WHERE name LIKE ${P + "%"}`);
}

async function main() {
  await cleanup();
  const [teamA] = await db.insert(teamsTable).values({ name: `${P}A`, ownerUserId: U.owner }).returning();
  const [teamB] = await db.insert(teamsTable).values({ name: `${P}B`, ownerUserId: U.outsider }).returning();
  await db.insert(teamMembersTable).values([
    { teamId: teamA.id, userId: U.owner, role: "admin" },
    { teamId: teamA.id, userId: U.admin, role: "admin" },
    { teamId: teamA.id, userId: U.member, role: "member" },
    { teamId: teamB.id, userId: U.outsider, role: "admin" },
  ]);
  const [project] = await db
    .insert(projectsTable)
    .values({ userId: U.owner, name: `${P}shared`, plmProvider: "jira", plmProjectKey: "SECV", teamId: teamA.id, visibility: "team" })
    .returning();
  const [repo] = await db
    .insert(repositoriesTable)
    .values({ userId: U.owner, name: `${P}repo`, provider: "github", url: "https://github.com/example/secv", defaultBranch: "main", projectId: project.id, stackProfile: { frontend: "none", backend: "nodejs", database: "unknown", language: "typescript", testFramework: "jest", packageManager: "npm" } })
    .returning();
  const [item] = await db
    .insert(tasksTable)
    .values({ userId: U.owner, projectId: project.id, repositoryId: repo.id, externalId: "SECV-1", source: "manual", type: "task", itemType: "task", title: "Add deploy hook", status: "open", priority: "medium" })
    .returning();

  const newRun = async () => {
    const [run] = await db
      .insert(runsTable)
      .values({ userId: U.member, runByUserId: U.member, projectId: project.id, workItemId: item.id, repositoryId: repo.id, status: "succeeded", trigger: "manual" })
      .returning();
    const [sug] = await db.insert(suggestionsTable).values({ runId: run.id, agent: "claude", explanation: "x", language: "typescript", score: 8 }).returning();
    return { run, sug };
  };

  // A committed run: a created file with the key on line 3, an edit that adds
  // the key on line 2 and keeps an unchanged line carrying it, a .env file
  // carrying another key, and a delete.
  const { run, sug } = await newRun();
  const before = `const legacy = "${VALUE}";\nexport const a = 1;\n`;
  const after = `const legacy = "${VALUE}";\nconst added = "${VALUE}";\nexport const a = 1;\n`;
  await db.insert(suggestionFilesTable).values([
    { suggestionId: sug.id, seq: 0, op: "create", filePath: "src/deploy.ts", content: `// deploy\n\nexport const token = "${VALUE}";\n`, resolved: true, applyStatus: "applied" },
    { suggestionId: sug.id, seq: 1, op: "edit", filePath: "src/legacy.ts", content: after, diff: computeFileDiff(before, after).hunks, resolved: true, applyStatus: "applied" },
    { suggestionId: sug.id, seq: 2, op: "create", filePath: ".env.production", content: `STRIPE_KEY=${ENV_VALUE}\n`, resolved: true, applyStatus: "applied" },
    { suggestionId: sug.id, seq: 3, op: "delete", filePath: "src/old.ts", content: "", resolved: true, applyStatus: "applied" },
  ]);
  await db.update(runsTable).set({ committedSuggestionId: sug.id }).where(sql`${runsTable.id} = ${run.id}`);
  const { run: uncommitted } = await newRun();

  // Every log line: the request logger, and anything written to stdout or stderr.
  const logLines: string[] = [];
  const record = (level: string) => (...args: unknown[]) => {
    logLines.push(`${level} ${JSON.stringify(args, (_k, v) => (v instanceof Error ? { message: v.message, stack: v.stack } : v))}`);
  };
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { userId: string }).userId = String(req.headers["x-user"]);
    (req as unknown as { log: Record<string, unknown> }).log = { info: record("info"), warn: record("warn"), error: record("error"), debug: record("debug") };
    next();
  });
  app.use("/api", runSecretsRouter);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const bodies: string[] = [];
  const stdoutWrite = process.stdout.write.bind(process.stdout);
  const stderrWrite = process.stderr.write.bind(process.stderr);
  const call = async (runId: number, user: string) => {
    const captured: string[] = [];
    process.stdout.write = ((c: string | Uint8Array, ...r: unknown[]) => (captured.push(String(c)), (stdoutWrite as (...a: unknown[]) => boolean)(c, ...r))) as typeof process.stdout.write;
    process.stderr.write = ((c: string | Uint8Array, ...r: unknown[]) => (captured.push(String(c)), (stderrWrite as (...a: unknown[]) => boolean)(c, ...r))) as typeof process.stderr.write;
    try {
      const res = await fetch(`${base}/runs/${runId}/secrets`, { headers: { "x-user": user } });
      const text = await res.text();
      bodies.push(text);
      return { status: res.status, body: text ? JSON.parse(text) : null, text };
    } finally {
      process.stdout.write = stdoutWrite;
      process.stderr.write = stderrWrite;
      logLines.push(...captured);
    }
  };

  // Track which suggestion_files columns are selected for which rows.
  const queries: string[] = [];
  const origQuery = pool.query.bind(pool) as (...a: unknown[]) => unknown;
  (pool as unknown as { query: (...a: unknown[]) => unknown }).query = (...a: unknown[]) => {
    const q = a[0] as string | { text?: string; values?: unknown[] };
    queries.push(typeof q === "string" ? q : `${q.text} ${JSON.stringify(q.values ?? a[1] ?? [])}`);
    return origQuery(...a);
  };

  try {
    // ---- states and content --------------------------------------------------------------------
    const member = await call(run.id, U.member);
    check("a member of the project's workspace reads the check", member.status === 200 && member.body.status === "checked", member.text.slice(0, 200));
    const got = (member.body.results ?? []).map((r: { filePath: string; line: number; secretKind: string; kind: string }) => `${r.kind}:${r.secretKind}:${r.filePath}:${r.line}`);
    check(
      "the added lines are reported with file, line and kind; the unchanged line is not",
      JSON.stringify(got) === JSON.stringify(["secret:source_host_token:src/deploy.ts:3", "secret:source_host_token:src/legacy.ts:2"]),
      JSON.stringify(got),
    );
    check("the .env file is listed as not checked", JSON.stringify(member.body.notChecked) === JSON.stringify([{ filePath: ".env.production", reason: "env_file" }]));
    check("two files were checked (the delete adds nothing)", member.body.filesChecked === 2);
    const envFile = await db.execute<{ id: number }>(sql`SELECT id FROM suggestion_files WHERE suggestion_id = ${sug.id} AND file_path = '.env.production'`);
    const envId = envFile.rows[0].id;
    const contentReads = queries.filter((q) => /"content"/.test(q) && /suggestion_files/.test(q));
    check("content was selected once, for the readable files only", contentReads.length === 1 && !new RegExp(`[\\[,]${envId}[\\],]`).test(contentReads[0].split(" ").slice(-1)[0]), contentReads.join(" | ").slice(0, 300));

    const admin = await call(run.id, U.admin);
    check("an admin of the project's workspace reads the same answer", admin.status === 200 && admin.text === member.text);
    const outsider = await call(run.id, U.outsider);
    check("an admin of another workspace gets 404", outsider.status === 404 && outsider.body.error === "Run not found");
    const missing = await call(999999, U.member);
    check("a run that does not exist is the same 404", missing.status === 404 && missing.text === outsider.text);
    const bad = await call(-1 as number, U.member);
    check("a malformed id is the same 404", bad.status === 404 && bad.text === outsider.text);
    const notCommitted = await call(uncommitted.id, U.member);
    check("a run with nothing committed says so", notCommitted.status === 200 && notCommitted.body.status === "not_committed");

    // ---- could not run -------------------------------------------------------------------------
    await db.execute(sql`ALTER TABLE suggestion_files RENAME TO suggestion_files_secv`);
    let failed;
    try {
      failed = await call(run.id, U.member);
    } finally {
      await db.execute(sql`ALTER TABLE suggestion_files_secv RENAME TO suggestion_files`);
    }
    check(
      "a check that cannot run answers with failureCopy wording and a reference, never the error",
      failed.status === 200 && failed.body.status === "failed" && failed.body.failure?.code === "secret_check_failed" && /^[0-9a-f]{12}$/.test(failed.body.reference) && !/suggestion_files|relation|select/i.test(failed.text),
      failed.text.slice(0, 200),
    );
    check("...and the log line carries the same reference", logLines.some((l) => l.startsWith("error") && l.includes(failed.body.reference)));

    // ---- never stored, never returned, never logged ------------------------------------------------
    check("no response carries the value, any part of it or a hash of it", leaks(bodies.join("\n")).length === 0, leaks(bodies.join("\n")).slice(0, 3).map((x) => x.slice(0, 3)).join(","));
    check("no log line carries them", leaks(logLines.join("\n")).length === 0);
    const tables = await db.execute<{ t: string }>(sql`
      SELECT concat_ws(' ', (SELECT string_agg(r::text, ' ') FROM runs r WHERE project_id = ${project.id}),
                            (SELECT string_agg(e::text, ' ') FROM run_events e WHERE project_id = ${project.id}),
                            (SELECT string_agg(a::text, ' ') FROM audit_log a),
                            (SELECT string_agg(b::text, ' ') FROM baseline_findings b),
                            (SELECT string_agg(s::text, ' ') FROM suggestions s WHERE run_id = ${run.id})) AS t`);
    check("nothing the check could write to holds them (only the change's own file does)", leaks(tables.rows[0].t ?? "").length === 0);
    check("no response carries a user id", !Object.values(U).some((u) => bodies.join("\n").includes(u)));
  } finally {
    (pool as unknown as { query: unknown }).query = origQuery;
    server.close();
    await cleanup();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  await pool.end();
  process.exit(fail ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await pool.end().catch(() => undefined);
  process.exit(1);
});
