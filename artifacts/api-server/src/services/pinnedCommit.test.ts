import { test } from "node:test";
import assert from "node:assert/strict";
import { commitAtHead, committedFileUpdate, type PinnedGit } from "./pinnedCommit.js";
import type { CommitParams } from "./gitService.js";

/**
 * A fake repository: commits by sha, each a map of path → content, and a
 * default branch head that a test can move between two reads.
 */
function fakeRepo(commits: Record<string, Record<string, string>>, heads: string[]) {
  const writes: string[] = [];
  const readsAt: string[] = [];
  let headReads = 0;
  const git: PinnedGit = {
    async defaultBranchHead() {
      const h = heads[Math.min(headReads, heads.length - 1)];
      headReads++;
      return h;
    },
    async fetchFileWithShaAt(path, sha) {
      readsAt.push(sha);
      const content = commits[sha]?.[path];
      return content == null ? null : { content, sha: `${sha}:${path}:${content.length}` };
    },
    async createBranch(taskId, fromSha) {
      writes.push(`branch task/${taskId} at ${fromSha}`);
    },
    async commitChanges(p: CommitParams) {
      writes.push(`commit on ${p.baseSha} ${p.files.map((f) => f.path).join(",")}`);
      return "new-commit";
    },
  };
  return { git, writes, readsAt };
}

const creds = { githubToken: "ghp_x", azureReposToken: undefined };
const params = { taskId: "7", message: "m", creds, provider: "github", actorIsAdmin: false };

test("a: a create onto a path that now exists is refused and nothing is written", async () => {
  const { git, writes } = fakeRepo({ h1: { "src/new.ts": "someone else's file" } }, ["h1"]);
  const r = await commitAtHead(git, [{ op: "create", filePath: "src/new.ts", content: "ours" }], params);
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.code, "commit_create_exists");
  assert.equal(r.ok === false && "path" in r && r.path, "src/new.ts");
  assert.deepEqual(writes, []);
});

test("a: a create onto a free path commits", async () => {
  const { git, writes } = fakeRepo({ h1: {} }, ["h1"]);
  const r = await commitAtHead(git, [{ op: "create", filePath: "src/new.ts", content: "ours" }], params);
  assert.equal(r.ok, true);
  assert.deepEqual(writes, ["branch task/7 at h1", "commit on h1 src/new.ts"]);
});

test("b: every file is read at the head read first, and the commit is built on that same commit", async () => {
  const { git, writes, readsAt } = fakeRepo(
    { h1: { "a.ts": "one\ntwo\n", "b.ts": "x\n" } },
    ["h1", "h1"],
  );
  const r = await commitAtHead(
    git,
    [
      { op: "edit", filePath: "a.ts", content: "one\nTWO\n", hunks: [{ search: "two", replace: "TWO" }], sourceBlobSha: "old" },
      { op: "create", filePath: "c.ts", content: "c" },
    ],
    params,
  );
  assert.equal(r.ok, true);
  assert.ok(readsAt.every((s) => s === "h1"), `every read pinned to h1, got ${readsAt.join(",")}`);
  assert.deepEqual(writes, ["branch task/7 at h1", "commit on h1 a.ts,c.ts"]);
});

test("b: a commit is refused when the head moves between the read and the write; nothing is written", async () => {
  const { git, writes } = fakeRepo(
    { h1: { "a.ts": "one\ntwo\n" }, h2: { "a.ts": "one\ntwo\nthree\n" } },
    ["h1", "h2"],
  );
  const r = await commitAtHead(
    git,
    [{ op: "edit", filePath: "a.ts", content: "one\nTWO\n", hunks: [{ search: "two", replace: "TWO" }], sourceBlobSha: "h1:a.ts:8" }],
    params,
  );
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.code, "commit_head_moved");
  assert.deepEqual(writes, []);
});

test("b: strict matching is unchanged: an edit that no longer fits is refused with nothing written", async () => {
  const { git, writes } = fakeRepo({ h1: { "a.ts": "rewritten\n" } }, ["h1"]);
  const r = await commitAtHead(
    git,
    [{ op: "edit", filePath: "a.ts", content: "x", hunks: [{ search: "two", replace: "TWO" }], sourceBlobSha: "old" }],
    params,
  );
  assert.equal(r.ok === false && r.code, "commit_file_changed");
  assert.deepEqual(writes, []);
});

test("b: one file failing refuses the whole commit: no partial commit", async () => {
  const { git, writes } = fakeRepo({ h1: { "a.ts": "one\ntwo\n", "exists.ts": "x" } }, ["h1"]);
  const r = await commitAtHead(
    git,
    [
      { op: "edit", filePath: "a.ts", content: "one\nTWO\n", hunks: [{ search: "two", replace: "TWO" }], sourceBlobSha: "old" },
      { op: "create", filePath: "exists.ts", content: "ours" },
    ],
    params,
  );
  assert.equal(r.ok, false);
  assert.deepEqual(writes, []);
});

test("no credential is refused before any read", async () => {
  const { git, writes, readsAt } = fakeRepo({ h1: {} }, ["h1"]);
  const r = await commitAtHead(git, [{ op: "create", filePath: "n.ts", content: "c" }], {
    ...params,
    creds: { githubToken: undefined, azureReposToken: undefined },
  });
  assert.equal(r.ok === false && r.code, "git_refused");
  assert.deepEqual(readsAt, []);
  assert.deepEqual(writes, []);
});

test("c: a re-applied edit reports what was committed, and the row update carries it with a fresh diff", async () => {
  const { git } = fakeRepo({ h1: { "a.ts": "zero\none\ntwo\n" } }, ["h1"]);
  const stored = "one\nTWO\n"; // generated against the older file "one\ntwo\n"
  const r = await commitAtHead(
    git,
    [{ op: "edit", filePath: "a.ts", content: stored, hunks: [{ search: "two", replace: "TWO" }], sourceBlobSha: "old" }],
    params,
  );
  assert.ok(r.ok);
  assert.equal(r.reapplied.length, 1);
  const u = committedFileUpdate(r.reapplied[0]);
  assert.equal(u.content, "zero\none\nTWO\n");
  assert.notEqual(u.content, stored);
  assert.equal(u.linesAdded, 1);
  assert.equal(u.linesRemoved, 1);
  assert.equal(u.sourceBlobSha, r.reapplied[0].baseSha);
  // The diff carries the line that landed in between, so a scan places findings against it.
  const lines = u.diff.flatMap((h) => h.lines);
  assert.ok(lines.some((l) => l.type === "context" && l.content === "zero"));
  assert.ok(lines.some((l) => l.type === "add" && l.content === "TWO"));
});

test("c: an edit committed as stored is not reported as re-applied", async () => {
  const { git } = fakeRepo({ h1: { "a.ts": "one\ntwo\n" } }, ["h1"]);
  const r = await commitAtHead(
    git,
    [{ op: "edit", filePath: "a.ts", content: "one\nTWO\n", hunks: [{ search: "two", replace: "TWO" }], sourceBlobSha: "h1:a.ts:8" }],
    params,
  );
  assert.ok(r.ok);
  assert.deepEqual(r.reapplied, []);
});

test("M-0: a stored suggestion naming a never-read file is refused whole, before any read or write", async () => {
  const { git, writes, readsAt } = fakeRepo({ h1: { "a.ts": "one\n" } }, ["h1"]);
  const r = await commitAtHead(
    git,
    [
      { op: "create", filePath: "src/ok.ts", content: "ok" },
      { op: "edit", filePath: "config/.env.production", content: "X=1", hunks: [{ search: "X=0", replace: "X=1" }], sourceBlobSha: "old" },
    ],
    params,
  );
  assert.equal(r.ok === false && r.code, "commit_never_read");
  assert.equal(r.ok === false && "path" in r && r.path, "config/.env.production");
  assert.deepEqual(writes, []);
  assert.deepEqual(readsAt, []);
});
