import { applyHunks } from "./patchService.js";
import type { CommitFile } from "./gitService.js";

export type FileReader = (path: string) => Promise<{ content: string; sha: string } | null>;

/** A suggestion file (in-memory or DB row) resolvable into a commit change. */
export interface ResolvableFile {
  op: "create" | "edit" | "delete";
  filePath: string;
  content: string;
  hunks?: Array<{ search: string; replace: string }> | null;
  sourceBlobSha?: string | null;
}

/**
 * An edit whose stored content was NOT what got committed: the file moved, and
 * the stored hunks were re-applied strictly to the newer text. What a
 * post-commit reader (review, security scan, runbook) must read is
 * `content`, with `baseContent` as the text it was applied to.
 */
export interface ReappliedEdit {
  path: string;
  baseSha: string;
  baseContent: string;
  content: string;
}

export type CommitResolution =
  | { ok: true; files: CommitFile[]; reapplied: ReappliedEdit[] }
  | { ok: false; stale: true; path: string; reason: string; kind: "changed" | "create_exists" };

/**
 * Resolve a suggestion's change set into concrete commit files, re-checking
 * staleness for edits (Phase 1, 1.5): if the source blob moved since generation,
 * re-apply the hunks against the current content. If that fails, the branch
 * changed in a way the edit no longer fits — surface it rather than committing a
 * wrong or partial change. A `create` is refused when the path now exists;
 * a `delete` passes through.
 */
export async function resolveCommitFiles(
  files: ResolvableFile[],
  reader: FileReader,
  opts?: { noReapply?: boolean },
): Promise<CommitResolution> {
  const out: CommitFile[] = [];
  const reapplied: ReappliedEdit[] = [];
  for (const f of files) {
    if (f.op === "create") {
      // A path that exists now was created by someone else after the run
      // read the tree. Writing over it would silently replace their file, so
      // the commit is refused (the 0058 create_exists rule, at commit time).
      if (await reader(f.filePath)) {
        return { ok: false, stale: true, path: f.filePath, reason: "the file now exists", kind: "create_exists" };
      }
      out.push({ path: f.filePath, content: f.content });
      continue;
    }
    if (f.op === "delete") {
      out.push({ path: f.filePath, delete: true });
      continue;
    }

    // edit — verify the source hasn't moved since generation.
    const current = await reader(f.filePath);
    if (!current) {
      return { ok: false, stale: true, path: f.filePath, reason: "the file no longer exists", kind: "changed" };
    }
    if (f.sourceBlobSha && current.sha === f.sourceBlobSha) {
      out.push({ path: f.filePath, content: f.content });
      continue;
    }
    // An M routine (M-3a) is never re-applied: its line 2 was decided by the
    // server against the text the run read, so a moved routine is refused
    // and the run regenerated instead.
    if (opts?.noReapply) {
      return { ok: false, stale: true, path: f.filePath, reason: "the routine changed since the change was written", kind: "changed" };
    }
    // Blob changed (or SHA unknown): re-apply the hunks against current content.
    if (!f.hunks || f.hunks.length === 0) {
      return { ok: false, stale: true, path: f.filePath, reason: "the file changed and has no hunks to re-apply", kind: "changed" };
    }
    const res = applyHunks(current.content, f.hunks);
    if (res.ok) {
      out.push({ path: f.filePath, content: res.content });
      if (res.content !== f.content) {
        reapplied.push({ path: f.filePath, baseSha: current.sha, baseContent: current.content, content: res.content });
      }
    } else {
      return { ok: false, stale: true, path: f.filePath, reason: res.reason, kind: "changed" };
    }
  }
  return { ok: true, files: out, reapplied };
}

/** Message shown when a commit is blocked because the branch moved mid-run. */
export const STALE_BRANCH_MESSAGE = "The branch changed while this run was in progress.";
