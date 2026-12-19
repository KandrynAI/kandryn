import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Who reads and who writes teams.edition (ED-1) and teams.m_generation, the
 * operator switch "M generation" (M-3a). Source-level, like the other
 * guards: TypeScript cannot tell a route that changes the edition from one
 * that changes the retention days.
 *
 * Writes. No code under src/ (every route and everything a route can reach)
 * changes a workspace's edition or its M generation switch, which is never
 * written under src/ at all, not even at a workspace's birth (it defaults off). The one write allowed is at a workspace's
 * birth, and only as `edition: newWorkspaceEdition()`. The operator script
 * (scripts/set-edition) is the only thing that changes either afterwards.
 *
 * Reads. Only services/edition.ts reads the column. Elsewhere in src/ and
 * scripts/ the word `edition` may appear only on the lines listed in
 * ALLOWED_LINES, each with its reason; anything else (`team.edition`,
 * `teamsTable.edition`, a destructure, raw SQL) fails.
 */

const SRC = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const ROOT = join(SRC, "..");
const MODULE = "src/services/edition.ts";

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

const SERVER = files(SRC).map((p) => ({ path: relative(ROOT, p), text: readFileSync(p, "utf8") }));
/** Scripts other than the operator script, its own data checks, M-1's and M-2a's, which seed a VistA workspace. */
const SCRIPTS = files(join(ROOT, "scripts"))
  .map((p) => ({ path: relative(ROOT, p), text: readFileSync(p, "utf8") }))
  .filter((f) => !f.path.startsWith("scripts/set-edition/") && !f.path.startsWith("scripts/edition-verify/") && !f.path.startsWith("scripts/m1-verify/")
    // M-2a: the data suite and the measurement script set up VistA workspaces in a throwaway database, as m1-verify does.
    && !f.path.startsWith("scripts/codeindex-verify/") && !f.path.startsWith("scripts/code-index/")
    // M-3a: the data suite sets the M generation switch by hand to prove a bad row is still refused, and drives the script.
    && !f.path.startsWith("scripts/m3a-verify/")
    // M-4: the data suite seeds a VistA workspace with the switch on, in a throwaway database.
    && !f.path.startsWith("scripts/m4-verify/")
    // M-3c: the data suite seeds a VistA workspace with the switch on, in a throwaway database.
    && !f.path.startsWith("scripts/m3c-verify/")
    // M-3d: the data suite seeds VistA workspaces with the switch on and off, in a throwaway database.
    && !f.path.startsWith("scripts/m3d-verify/"));

/** The text from `start` to the bracket that closes the first `(` at or after it. */
function balanced(text: string, start: number): string {
  const open = text.indexOf("(", start);
  if (open < 0) return text.slice(start);
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
}

/** Each `.update(teamsTable)` with what follows it up to the end of its statement. */
function teamUpdates(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\.update\(\s*teamsTable\s*\)/g)) {
    const rest = text.slice(m.index);
    const end = rest.search(/;\s*$|;\n/m);
    out.push(end < 0 ? rest : rest.slice(0, end));
  }
  return out;
}

/** A `.set(` on teams with a variable rather than an object literal, allowed in these files only. */
const NON_LITERAL_SET: Record<string, string> = {
  "src/services/workspaceSettings.ts": "builds its object from agentKeySource and allowPersonalCredentials by name",
};

const WORD = /\bedition\b|\bm_generation\b|\bmGeneration\b/;

export function writeViolations(sources: Array<{ path: string; text: string }>): string[] {
  const bad: string[] = [];
  for (const { path, text } of sources) {
    for (const seg of teamUpdates(text)) {
      if (WORD.test(seg)) bad.push(`${path}: an update of teams names the edition`);
      const set = seg.match(/\.set\(\s*([^\s])/);
      if (set && set[1] !== "{" && !NON_LITERAL_SET[path]) bad.push(`${path}: an update of teams sets a variable, which could carry the edition`);
      if (set && set[1] === "{" && /\.\.\./.test(balanced(seg, seg.indexOf(".set(")))) bad.push(`${path}: an update of teams spreads an object into set`);
    }
    for (const m of text.matchAll(/\.insert\(\s*teamsTable\s*\)/g)) {
      const values = balanced(text, text.indexOf(".values(", m.index));
      const named = values.replace(/edition:\s*newWorkspaceEdition\(\)/g, "");
      if (/\bm_generation\b|\bmGeneration\b/.test(values)) bad.push(`${path}: a new workspace's M generation switch must be left to its default`);
      if (/\bedition\b/.test(named)) bad.push(`${path}: a new workspace's edition must be newWorkspaceEdition()`);
      const tail = text.slice(m.index, text.indexOf(";", m.index));
      if (/onConflictDoUpdate/.test(tail) && WORD.test(tail.replace(/edition:\s*newWorkspaceEdition\(\)/g, ""))) {
        bad.push(`${path}: an upsert of teams names the edition`);
      }
    }
    if (/UPDATE\s+"?teams"?\s[^`;]*\bedition\b/is.test(text)) bad.push(`${path}: raw SQL updates the edition`);
    if (/UPDATE\s+"?teams"?\s[^`;]*\bm_generation\b/is.test(text)) bad.push(`${path}: raw SQL updates the M generation switch`);
  }
  return bad;
}

/**
 * Lines outside the module where the word may appear, by substring, each with
 * its reason. A line matching none of these fails.
 */
const ALLOWED_LINES: Array<{ file: string; contains: string; reason: string }> = [
  { file: "src/services/teamService.ts", contains: "edition: newWorkspaceEdition()", reason: "a workspace's birth, the one allowed write" },
  { file: "src/routes/teams.ts", contains: "on a page and is not sent. The edition (ED-1) is read through", reason: "comment" },
  { file: "src/routes/teams.ts", contains: "const { ownerUserId: _owner, edition: _edition, ...rest } = team;", reason: "drops the raw column so only the module's reading is sent" },
  { file: "src/routes/teams.ts", contains: "return { ...rest, edition: editionOfTeamRow(team) };", reason: "sends the module's reading" },
  { file: "src/routes/teams.ts", contains: "services/edition.ts, the one reader of the column.", reason: "comment" },
  { file: "src/routes/teams.ts", contains: "function publicTeam<T extends { ownerUserId: string; edition: unknown }>(", reason: "type of the row publicTeam strips" },
  { file: "src/routes/teams.ts", contains: '): Omit<T, "ownerUserId" | "edition"> & { edition: Edition } {', reason: "type of what publicTeam sends" },
  { file: "src/routes/teams.ts", contains: "/** Each workspace with its edition (ED-1)", reason: "comment" },
  { file: "src/routes/teams.ts", contains: "async function withEditions<W extends { id: number }>(workspaces: W[]): Promise<Array<W & { edition: Edition }>> {", reason: "type of what the switcher list sends" },
  { file: "src/routes/teams.ts", contains: "edition: editions.get(w.id) ?? DEFAULT_EDITION", reason: "sends the module's reading" },
  { file: "src/routes/teams.ts", contains: "// For the switcher: names, roles and editions", reason: "comment" },
];

export function readViolations(sources: Array<{ path: string; text: string }>): string[] {
  const bad: string[] = [];
  for (const { path, text } of sources) {
    if (path === MODULE) continue;
    text.split("\n").forEach((line, i) => {
      // An import of the module or the edition file is how code is meant to ask.
      const code = line.replace(/["'][^"']*\/edition(\.js)?["']/g, "");
      if (!WORD.test(code)) return;
      if (ALLOWED_LINES.some((a) => a.file === path && line.includes(a.contains))) return;
      bad.push(`${path}:${i + 1}: ${line.trim()}`);
    });
  }
  return bad;
}

test("nothing under src/ changes a workspace's edition or its M generation switch", () => {
  assert.deepEqual(writeViolations(SERVER), []);
});

test("the edition module itself writes nothing", () => {
  const mod = SERVER.find((f) => f.path === MODULE);
  assert.ok(mod, "services/edition.ts is missing");
  assert.doesNotMatch(mod.text, /\.update\(|\.insert\(|\.delete\(|\bUPDATE\b|\bINSERT\b/);
});

test("only services/edition.ts reads the edition and M generation columns", () => {
  assert.deepEqual(readViolations([...SERVER, ...SCRIPTS]), []);
});

test("every allowed line still exists, so the list cannot rot into a blank cheque", () => {
  for (const a of ALLOWED_LINES) {
    const f = SERVER.find((s) => s.path === a.file);
    assert.ok(f && f.text.includes(a.contains), `${a.file}: ${a.contains}`);
  }
});

test("the guard catches what it is for", () => {
  const route = `router.post("/teams/:teamId/edition", async (req, res) => {\n  await db.update(teamsTable).set({ edition: req.body.edition }).where(eq(teamsTable.id, 1));\n});`;
  assert.equal(writeViolations([{ path: "src/routes/x.ts", text: route }]).length, 1);
  const spread = `await db.update(teamsTable).set({ ...req.body }).where(eq(teamsTable.id, 1));`;
  assert.equal(writeViolations([{ path: "src/routes/x.ts", text: spread }]).length, 1);
  const variable = `await db.update(teamsTable).set(patch).where(eq(teamsTable.id, 1));`;
  assert.equal(writeViolations([{ path: "src/routes/x.ts", text: variable }]).length, 1);
  const insert = `await db.insert(teamsTable).values({ name, edition: "vista" }).returning();`;
  assert.equal(writeViolations([{ path: "src/routes/x.ts", text: insert }]).length, 1);
  const raw = "await db.execute(sql`UPDATE teams SET edition = 'vista' WHERE id = 1`);";
  assert.equal(writeViolations([{ path: "src/routes/x.ts", text: raw }]).length, 1);
  const birth = `await db.insert(teamsTable).values({ name, edition: newWorkspaceEdition() }).returning();`;
  assert.deepEqual(writeViolations([{ path: "src/services/x.ts", text: birth }]), []);
  assert.equal(readViolations([{ path: "src/routes/x.ts", text: "if (team.edition === 'vista') on();" }]).length, 1);
  assert.equal(readViolations([{ path: "src/routes/x.ts", text: "db.select({ e: teamsTable.edition })" }]).length, 1);
  // M-3a: the operator switch is held the same way.
  const mRoute = `router.put("/teams/:teamId/m", async (req, res) => {\n  await db.update(teamsTable).set({ mGeneration: true }).where(eq(teamsTable.id, 1));\n});`;
  assert.equal(writeViolations([{ path: "src/routes/x.ts", text: mRoute }]).length, 1);
  const mRaw = "await db.execute(sql`UPDATE teams SET m_generation = true WHERE id = 1`);";
  assert.equal(writeViolations([{ path: "src/routes/x.ts", text: mRaw }]).length, 1);
  const mBirth = `await db.insert(teamsTable).values({ name, edition: newWorkspaceEdition(), mGeneration: true }).returning();`;
  assert.equal(writeViolations([{ path: "src/services/x.ts", text: mBirth }]).length, 1);
  assert.equal(readViolations([{ path: "src/routes/x.ts", text: "if (team.mGeneration) on();" }]).length, 1);
  assert.equal(readViolations([{ path: "src/routes/x.ts", text: "db.select({ m: teamsTable.mGeneration })" }]).length, 1);
  // The gate's own names are not reads of the column.
  assert.deepEqual(readViolations([{ path: "src/routes/x.ts", text: "await mGenerationRefusal(p, s, \"review\");" }]), []);
});
