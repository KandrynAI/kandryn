import { resolveCommitFiles, type ReappliedEdit, type ResolvableFile } from "./commitResolver.js";
import { neverReadPath } from "../../../../shared/types/neverRead.js";
import { gitWriteRefusal } from "./gitCredsCore.js";
import type { CommitFile, CommitParams } from "./gitService.js";
import { computeFileDiff } from "./diffService.js";
import type { DiffHunk } from "../../../../shared/types/codeSuggestion.js";

/**
 * One commit of a suggestion, with every file read at ONE commit.
 *
 * Before this, the files were read at the default branch BY NAME and the
 * commit was then built on the default branch's head read again later. A
 * commit landing between the two reads was silently undone for any file this
 * change also touched: our content, computed from the older text, replaced
 * theirs in the new tree. Now the head is read once, every file is read at
 * that exact commit, the branch starts there and the commit's parent is that
 * commit, so whatever lands afterwards is never part of what we write.
 *
 * The head is read a second time just before the first write. If it moved,
 * nothing is written and the caller says so: the change would still be built
 * on the commit it was checked against, but the person asked to commit onto
 * the code as it is, and that is no longer what they would get.
 *
 * Strict edit matching is unchanged (resolveCommitFiles). Nothing is written
 * until every file has resolved, so there is never a partial commit.
 */
export interface PinnedGit {
  defaultBranchHead(): Promise<string>;
  fetchFileWithShaAt(path: string, commitSha: string): Promise<{ content: string; sha: string } | null>;
  createBranch(taskId: string, fromSha?: string): Promise<void>;
  commitChanges(params: CommitParams): Promise<string>;
}

export type PinnedCommitRefusal =
  | { ok: false; code: "commit_file_changed"; path: string; reason: string }
  | { ok: false; code: "commit_create_exists"; path: string; reason: string }
  | { ok: false; code: "commit_head_moved" }
  | { ok: false; code: "commit_never_read"; path: string; reason: string }
  | { ok: false; code: "git_refused"; message: string };

export type PinnedCommitResult =
  | { ok: true; commitHash: string; baseSha: string; files: CommitFile[]; reapplied: ReappliedEdit[] }
  | PinnedCommitRefusal;

export async function commitAtHead(
  git: PinnedGit,
  files: ResolvableFile[],
  params: {
    taskId: string;
    message: string;
    creds: { githubToken: string | undefined; azureReposToken: string | undefined };
    provider: string;
    actorIsAdmin: boolean;
    /** An M repository (M-3a): an edit whose source moved is refused, never re-applied. */
    noReapply?: boolean;
  },
): Promise<PinnedCommitResult> {
  // Refuse before reading or writing. Without this the client is built
  // unauthenticated and the provider answers 404, which reads as a missing
  // branch rather than a missing credential (run #42).
  const refusal = gitWriteRefusal(params.creds, params.provider, params.actorIsAdmin);
  if (refusal) return { ok: false, code: "git_refused", message: refusal };

  // A file Kandryn never reads or changes (M-0) is refused before any read,
  // whole: a suggestion stored before M-0 may still name one.
  const never = files.find((f) => neverReadPath(f.filePath) !== null);
  if (never) return { ok: false, code: "commit_never_read", path: never.filePath, reason: "never read" };

  const head = await git.defaultBranchHead();
  const resolved = await resolveCommitFiles(files, (p) => git.fetchFileWithShaAt(p, head), { noReapply: params.noReapply });
  if (!resolved.ok) {
    return {
      ok: false,
      code: resolved.kind === "create_exists" ? "commit_create_exists" : "commit_file_changed",
      path: resolved.path,
      reason: resolved.reason,
    };
  }

  if ((await git.defaultBranchHead()) !== head) return { ok: false, code: "commit_head_moved" };

  await git.createBranch(params.taskId, head);
  const commitHash = await git.commitChanges({
    branchName: `task/${params.taskId}`,
    message: params.message,
    files: resolved.files,
    baseSha: head,
  });
  return { ok: true, commitHash, baseSha: head, files: resolved.files, reapplied: resolved.reapplied };
}

/**
 * What a suggestion file row must hold after a commit that re-applied it.
 *
 * The review, the security scan and the runbook read `suggestion_files`
 * (content, and the diff the scan places findings against). When the commit
 * re-applied an edit onto newer code, the stored content is the OLDER
 * version, which was never committed: a scan of it can miss what shipped and
 * flag what did not. So the row is brought to what was committed, with the
 * diff recomputed against the text it was applied to. The hunks (what the
 * agent proposed) are left as they are.
 */
export function committedFileUpdate(edit: ReappliedEdit): {
  content: string;
  diff: DiffHunk[];
  linesAdded: number;
  linesRemoved: number;
  sourceBlobSha: string;
} {
  const d = computeFileDiff(edit.baseContent, edit.content);
  return {
    content: edit.content,
    diff: d.hunks,
    linesAdded: d.linesAdded,
    linesRemoved: d.linesRemoved,
    sourceBlobSha: edit.baseSha,
  };
}
