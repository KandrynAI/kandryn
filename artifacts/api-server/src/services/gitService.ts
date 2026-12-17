import { Octokit } from "@octokit/rest";
import { eq } from "drizzle-orm";
import { db, repositoriesTable } from "@workspace/db";
import type { Repository } from "@workspace/db";
import { detectStack, type StackProfile } from "../stack/detector.js";
import { logger } from "../lib/logger.js";
import { queryGraph } from "./graphifyService.js";
import { githubTree } from "./repoPaths.js";
import {
  azureReadFile,
  githubFetchFileContent,
  githubReadFile,
  type FileRead,
  type GithubContentsData,
  type GithubFileApi,
} from "./fileRead.js";
import type { GraphifyGraph } from "../../../../shared/types/graphifyGraph.js";
import { neverReadContent, neverReadPath } from "../../../../shared/types/neverRead.js";
import { countNeverRead, readablePaths } from "../../../../shared/types/neverReadLists.js";
import { isReaderGrant, type ReaderGrant } from "./neverReadReaders.js";
import { NeverReadError } from "./neverReadError.js";
import { isMProfile } from "../../../../shared/types/stack.js";
import { boundedReadMany, githubReadMany, type ManyRead, type ReadManyResult } from "./readMany.js";

export { NeverReadError, isNeverReadError } from "./neverReadError.js";

// ---------------------------------------------------------------------------
// Stack → file extension mapping
// ---------------------------------------------------------------------------

// Every language the detector can return has an entry here, keyed by the
// language itself (stackExtensions.guard.test.ts): a language with no entry,
// in a repository whose front and back end have none either, falls through to
// the default list and its own files are never read. The language entries for
// TypeScript, JavaScript, C# and Java add nothing their back end does not
// already map; Go's is the one a Go repository depends on.
export const STACK_EXTENSIONS: Readonly<Record<string, string[]>> = {
  react: [".ts", ".tsx", ".js", ".jsx", ".html", ".scss", ".css"],
  angular: [".ts", ".tsx", ".html", ".scss"],
  vue: [".ts", ".js", ".vue", ".html", ".scss"],
  dotnet: [".cs", ".csproj", ".razor", ".cshtml"],
  "java-spring": [".java", ".xml", ".properties", ".yml", ".yaml"],
  python: [".py", ".toml", ".cfg", ".ini"],
  nodejs: [".ts", ".js", ".mts", ".mjs", ".json"],
  // M (MUMPS) routines (M-1). Keyed by the language and by both M backends, so
  // an M repository's context is its routines and never a guessed default.
  m: [".m"],
  vista: [".m"],
  typescript: [".ts"],
  javascript: [".js"],
  csharp: [".cs"],
  java: [".java"],
  go: [".go"],
};

export function stackExtensions(stack: StackProfile): string[] {
  const exts = new Set<string>();
  const buckets = [stack.frontend, stack.backend, stack.language];
  for (const key of buckets) {
    const mapped = STACK_EXTENSIONS[key];
    if (mapped) mapped.forEach((e) => exts.add(e));
  }
  if (exts.size === 0) [".ts", ".js", ".py", ".java", ".cs"].forEach((e) => exts.add(e));
  return [...exts];
}

function matchesKeywords(filePath: string, keywords: string[]): boolean {
  const lower = filePath.toLowerCase();
  return keywords.some((kw) => lower.includes(kw.toLowerCase()));
}

function hasStackExtension(filePath: string, exts: string[]): boolean {
  return exts.some((ext) => filePath.toLowerCase().endsWith(ext));
}

// ---------------------------------------------------------------------------
// Provider-specific git interfaces
// ---------------------------------------------------------------------------

/** The repository's path list, and whether the provider cut it short. */
export interface RepoTree {
  paths: string[];
  /** GitHub marks a recursive tree it could not list in full. Azure never does. */
  truncated: boolean;
}

export interface GitProviderClient {
  fetchFilePaths(): Promise<string[]>;
  fetchFileTree(): Promise<RepoTree>;
  fetchFileContent(path: string): Promise<string>;
  /** One file, or why it could not be read (SD-1b). Never throws. */
  readFile(path: string): Promise<FileRead>;
  fetchFileWithSha(path: string): Promise<{ content: string; sha: string } | null>;
  /**
   * A file at one exact commit. Null only when the provider says the path is
   * not there; any other error throws, because a commit decides from this
   * whether a path exists and must never read "could not tell" as "absent".
   * Something other than a file at the path reads as present and empty.
   */
  fetchFileWithShaAt(path: string, commitSha: string): Promise<{ content: string; sha: string } | null>;
  /**
   * The path list at one exact commit (M-2a). Optional: a host without it is
   * read at the default branch through fetchFileTree.
   */
  fetchFileTreeAt?(commitSha: string): Promise<RepoTree>;
  /**
   * Many files at one exact commit in few requests (M-2a). Optional: a host
   * without it is read one file at a time, a few at once (readMany.ts).
   */
  readManyAt?(paths: string[], commitSha: string): Promise<ReadManyResult>;
  createBranch(branchName: string, fromRef: string): Promise<void>;
  getDefaultBranchSha(): Promise<string>;
  getBranchSha(branchName: string): Promise<string>;
  commitChanges(params: CommitParams): Promise<string>;
  createPullRequest(params: PullRequestParams): Promise<string>;
}

/**
 * A file in a commit: content to write (create/edit), or a deletion (Phase 1).
 */
export type CommitFile = { path: string; content: string } | { path: string; delete: true };

export interface CommitParams {
  branchName: string;
  message: string;
  files: CommitFile[];
  /**
   * Base commit the new commit is built on. Defaults to the default branch's
   * HEAD (single-commit-per-branch, the original behavior). Pass the branch's
   * own HEAD to stack a second commit ON the branch (e.g. adding a test script
   * to the existing implementation PR) instead of overwriting it.
   */
  baseSha?: string;
}

export interface PullRequestParams {
  title: string;
  body: string;
  head: string;
  base: string;
}

// ---------------------------------------------------------------------------
// The never-read filter (M-0): the choke point every repository read passes
// ---------------------------------------------------------------------------

/**
 * Wraps a provider client so that no caller of GitService can list, read or
 * write a never-read file. Path lists drop never-read paths; a read of one is
 * refused before any request; a file whose first lines match a content rule
 * is dropped the moment it arrives (the text is discarded here, never
 * returned, stored or logged); a commit touching one is refused whole.
 * Exported only for its tests; `GitService.forRepo` is the one constructor.
 */
export class NeverReadFilteredClient implements GitProviderClient {
  /** What the last full path list held that is never read: kinds and counts only. */
  lastCounts: ReturnType<typeof countNeverRead> | null = null;

  constructor(private readonly inner: GitProviderClient) {}

  private refusePath(path: string): void {
    const kind = neverReadPath(path);
    if (kind) throw new NeverReadError(path, kind);
  }

  private dropByContent(path: string, content: string): void {
    const kind = neverReadContent(content);
    if (kind) throw new NeverReadError(path, kind);
  }

  async fetchFilePaths(): Promise<string[]> {
    const paths = await this.inner.fetchFilePaths();
    this.lastCounts = countNeverRead(paths);
    return readablePaths(paths);
  }

  async fetchFileTree(): Promise<RepoTree> {
    const tree = await this.inner.fetchFileTree();
    this.lastCounts = countNeverRead(tree.paths);
    return { paths: readablePaths(tree.paths), truncated: tree.truncated };
  }

  async fetchFileContent(path: string): Promise<string> {
    this.refusePath(path);
    const content = await this.inner.fetchFileContent(path);
    this.dropByContent(path, content);
    return content;
  }

  async readFile(path: string): Promise<FileRead> {
    // Recorded as unreadable: the dependency inventory never selects such a
    // file by name, and a manifest caught by content was not read.
    if (neverReadPath(path)) return { ok: false, reason: "read_failed" };
    const r = await this.inner.readFile(path);
    if (r.ok && neverReadContent(r.content)) return { ok: false, reason: "read_failed" };
    return r;
  }

  async fetchFileWithSha(path: string): Promise<{ content: string; sha: string } | null> {
    this.refusePath(path);
    const f = await this.inner.fetchFileWithSha(path);
    if (f) this.dropByContent(path, f.content);
    return f;
  }

  async fetchFileWithShaAt(path: string, commitSha: string): Promise<{ content: string; sha: string } | null> {
    this.refusePath(path);
    const f = await this.inner.fetchFileWithShaAt(path, commitSha);
    if (f) this.dropByContent(path, f.content);
    return f;
  }

  async fetchFileTreeAt(commitSha: string): Promise<RepoTree> {
    const tree = this.inner.fetchFileTreeAt
      ? await this.inner.fetchFileTreeAt(commitSha)
      : await this.inner.fetchFileTree();
    this.lastCounts = countNeverRead(tree.paths);
    return { paths: readablePaths(tree.paths), truncated: tree.truncated };
  }

  /** Never-read paths are refused before any request; never-read content is dropped on arrival. */
  async readManyAt(paths: string[], commitSha: string): Promise<ReadManyResult> {
    const files = new Map<string, ManyRead>();
    const allowed: string[] = [];
    for (const p of new Set(paths)) {
      if (neverReadPath(p)) files.set(p, { ok: false, reason: "never_read" });
      else allowed.push(p);
    }
    const single = async (path: string) => this.inner.fetchFileWithShaAt(path, commitSha);
    const got = this.inner.readManyAt
      ? await this.inner.readManyAt(allowed, commitSha)
      : await boundedReadMany(allowed, single);
    for (const p of allowed) {
      const r = got.files.get(p) ?? { ok: false, reason: "read_failed" };
      files.set(p, r.ok && neverReadContent(r.content) ? { ok: false, reason: "never_read" } : r);
    }
    return { files, requests: got.requests };
  }

  createBranch(branchName: string, fromRef: string): Promise<void> {
    return this.inner.createBranch(branchName, fromRef);
  }

  getDefaultBranchSha(): Promise<string> {
    return this.inner.getDefaultBranchSha();
  }

  getBranchSha(branchName: string): Promise<string> {
    return this.inner.getBranchSha(branchName);
  }

  async commitChanges(params: CommitParams): Promise<string> {
    for (const f of params.files) this.refusePath(f.path);
    return this.inner.commitChanges(params);
  }

  createPullRequest(params: PullRequestParams): Promise<string> {
    return this.inner.createPullRequest(params);
  }
}

// ---------------------------------------------------------------------------
// GitHub provider (via @octokit/rest)
// ---------------------------------------------------------------------------

export interface GitCreds {
  githubToken?: string;
  azureReposToken?: string;
}

class GitHubClient implements GitProviderClient {
  private readonly octokit: Octokit;
  private readonly owner: string;
  private readonly repo: string;
  private readonly defaultBranch: string;

  constructor(repoUrl: string, defaultBranch: string, creds?: GitCreds) {
    this.octokit = new Octokit({ auth: creds?.githubToken });
    this.defaultBranch = defaultBranch;

    const match = repoUrl.match(/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?(?:\/|$)/);
    if (!match) throw new Error(`Cannot parse GitHub URL: ${repoUrl}`);
    this.owner = match[1];
    this.repo = match[2];
  }

  async fetchFilePaths(): Promise<string[]> {
    return (await this.fetchFileTree()).paths;
  }

  async fetchFileTree(): Promise<RepoTree> {
    const { data } = await this.octokit.git.getTree({
      owner: this.owner,
      repo: this.repo,
      tree_sha: this.defaultBranch,
      recursive: "1",
    });
    return githubTree(data);
  }

  async fetchFileTreeAt(commitSha: string): Promise<RepoTree> {
    const { data } = await this.octokit.git.getTree({
      owner: this.owner,
      repo: this.repo,
      tree_sha: commitSha,
      recursive: "1",
    });
    return githubTree(data);
  }

  /** GITHUB_BATCH files per GraphQL query (readMany.ts). */
  async readManyAt(paths: string[], commitSha: string): Promise<ReadManyResult> {
    return githubReadMany(
      (query, variables) => this.octokit.graphql(query, variables),
      this.owner,
      this.repo,
      commitSha,
      paths,
      (path) => this.fetchFileWithShaAt(path, commitSha),
    );
  }

  /** The contents and blob calls `fileRead.ts` decides over. */
  private fileApi(): GithubFileApi {
    return {
      getContent: async (path) =>
        (
          await this.octokit.repos.getContent({
            owner: this.owner,
            repo: this.repo,
            path,
            ref: this.defaultBranch,
          })
        ).data as GithubContentsData,
      getBlob: async (sha) =>
        (await this.octokit.git.getBlob({ owner: this.owner, repo: this.repo, file_sha: sha })).data,
    };
  }

  async fetchFileContent(path: string): Promise<string> {
    // A file over GitHub's 1 MB inline limit is read through the blob route,
    // up to FILE_READ_CAP_BYTES; it used to come back as "" (SD-1b).
    return githubFetchFileContent(this.fileApi(), path);
  }

  async readFile(path: string): Promise<FileRead> {
    return githubReadFile(this.fileApi(), path);
  }

  /** Fetch a file's content and its blob SHA (null if the path is missing). */
  async fetchFileWithSha(path: string): Promise<{ content: string; sha: string } | null> {
    try {
      const { data } = await this.octokit.repos.getContent({
        owner: this.owner,
        repo: this.repo,
        path,
        ref: this.defaultBranch,
      });
      if (Array.isArray(data) || data.type !== "file") return null;
      const raw = (data as { content?: string; encoding?: string }).content ?? "";
      const encoding = (data as { encoding?: string }).encoding ?? "base64";
      const content =
        encoding === "base64" ? Buffer.from(raw.replace(/\n/g, ""), "base64").toString("utf8") : raw;
      return { content, sha: (data as { sha: string }).sha };
    } catch (err) {
      if ((err as { status?: number }).status === 404) return null;
      throw err;
    }
  }

  async fetchFileWithShaAt(path: string, commitSha: string): Promise<{ content: string; sha: string } | null> {
    try {
      const { data } = await this.octokit.repos.getContent({
        owner: this.owner,
        repo: this.repo,
        path,
        ref: commitSha,
      });
      // Something other than a file (a folder, a link) is there: present, with
      // no content an edit could match, so a create is refused and an edit
      // does not fit.
      if (Array.isArray(data) || data.type !== "file") return { content: "", sha: "" };
      const raw = (data as { content?: string; encoding?: string }).content ?? "";
      const encoding = (data as { encoding?: string }).encoding ?? "base64";
      const content =
        encoding === "base64" ? Buffer.from(raw.replace(/\n/g, ""), "base64").toString("utf8") : raw;
      return { content, sha: (data as { sha: string }).sha };
    } catch (err) {
      if ((err as { status?: number }).status === 404) return null;
      throw err;
    }
  }

  async getDefaultBranchSha(): Promise<string> {
    const { data } = await this.octokit.git.getRef({
      owner: this.owner,
      repo: this.repo,
      ref: `heads/${this.defaultBranch}`,
    });
    return data.object.sha;
  }

  async createBranch(branchName: string, fromRef: string): Promise<void> {
    try {
      await this.octokit.git.createRef({
        owner: this.owner,
        repo: this.repo,
        ref: `refs/heads/${branchName}`,
        sha: fromRef,
      });
    } catch (err) {
      // 422 "Reference already exists" — the deterministic branch task/<id> is
      // left from an earlier commit or a retry. Reuse it; commitChanges will
      // move it to the new commit.
      if ((err as { status?: number }).status === 422) {
        logger.info({ branchName }, "Branch already exists — reusing");
        return;
      }
      throw err;
    }
  }

  async getBranchSha(branchName: string): Promise<string> {
    const { data } = await this.octokit.git.getRef({
      owner: this.owner,
      repo: this.repo,
      ref: `heads/${branchName}`,
    });
    return data.object.sha;
  }

  async commitChanges(params: CommitParams): Promise<string> {
    const baseRef = params.baseSha ?? (await this.getDefaultBranchSha());

    // Content files → new blobs; deletions → tree entries with a null sha.
    const writes = params.files.filter((f): f is { path: string; content: string } => !("delete" in f));
    const deletes = params.files.filter((f): f is { path: string; delete: true } => "delete" in f);

    const blobs = await Promise.all(
      writes.map((f) =>
        this.octokit.git.createBlob({
          owner: this.owner,
          repo: this.repo,
          content: f.content,
          encoding: "utf-8",
        }).then((r) => ({ path: f.path, sha: r.data.sha })),
      ),
    );

    const { data: baseCommit } = await this.octokit.git.getCommit({
      owner: this.owner,
      repo: this.repo,
      commit_sha: baseRef,
    });

    const { data: tree } = await this.octokit.git.createTree({
      owner: this.owner,
      repo: this.repo,
      base_tree: baseCommit.tree.sha,
      tree: [
        ...blobs.map((b) => ({
          path: b.path,
          mode: "100644" as const,
          type: "blob" as const,
          sha: b.sha,
        })),
        // A null sha removes the path from the tree (deletion).
        ...deletes.map((d) => ({
          path: d.path,
          mode: "100644" as const,
          type: "blob" as const,
          sha: null,
        })),
      ],
    });

    const { data: commit } = await this.octokit.git.createCommit({
      owner: this.owner,
      repo: this.repo,
      message: params.message,
      tree: tree.sha,
      parents: [baseRef],
    });

    // force so a reused branch (task/<id> from a prior commit) can be moved to
    // the new commit even when it isn't a fast-forward. When baseSha is the
    // branch's own HEAD (test-script stacking) this is a fast-forward anyway.
    await this.octokit.git.updateRef({
      owner: this.owner,
      repo: this.repo,
      ref: `heads/${params.branchName}`,
      sha: commit.sha,
      force: true,
    });

    return commit.sha;
  }

  async createPullRequest(params: PullRequestParams): Promise<string> {
    try {
      const { data } = await this.octokit.pulls.create({
        owner: this.owner,
        repo: this.repo,
        title: params.title,
        body: params.body,
        head: params.head,
        base: params.base,
      });
      return data.html_url;
    } catch (err) {
      // 422 when an open PR already exists for this head branch — reuse it
      // rather than failing the commit.
      if ((err as { status?: number }).status === 422) {
        const { data: existing } = await this.octokit.pulls.list({
          owner: this.owner,
          repo: this.repo,
          head: `${this.owner}:${params.head}`,
          state: "open",
        });
        if (existing.length > 0) {
          logger.info({ head: params.head, url: existing[0].html_url }, "PR already exists — reusing");
          return existing[0].html_url;
        }
      }
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// Azure Repos provider (raw REST API)
// ---------------------------------------------------------------------------

class AzureReposClient implements GitProviderClient {
  private readonly org: string;
  private readonly project: string;
  private readonly repoName: string;
  private readonly defaultBranch: string;
  private readonly authHeader: string;

  constructor(repoUrl: string, defaultBranch: string, creds?: GitCreds) {
    this.defaultBranch = defaultBranch;

    const match = repoUrl.match(/dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/]+)/);
    if (!match) throw new Error(`Cannot parse Azure Repos URL: ${repoUrl}`);
    [, this.org, this.project, this.repoName] = match;

    const pat = creds?.azureReposToken ?? "";
    this.authHeader = `Basic ${Buffer.from(`:${pat}`).toString("base64")}`;
  }

  private get baseUrl(): string {
    return `https://dev.azure.com/${this.org}/${this.project}/_apis/git/repositories/${this.repoName}`;
  }

  private async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const res = await fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        Authorization: this.authHeader,
        ...options.headers,
      },
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Azure Repos API ${res.status} at ${path}: ${body}`);
    }
    return res.json() as Promise<T>;
  }

  async fetchFilePaths(): Promise<string[]> {
    const data = await this.request<{ value: Array<{ path: string; isFolder: boolean }> }>(
      `/items?scopePath=/&recursionLevel=Full&versionDescriptor.version=${this.defaultBranch}&api-version=7.1`,
    );
    return (data.value ?? [])
      .filter((item) => !item.isFolder)
      .map((item) => item.path.replace(/^\//, ""));
  }

  async fetchFileTree(): Promise<RepoTree> {
    return { paths: await this.fetchFilePaths(), truncated: false };
  }

  async fetchFileContent(path: string): Promise<string> {
    const url = `${this.baseUrl}/items?path=/${path}&versionDescriptor.version=${this.defaultBranch}&api-version=7.1&$format=text`;
    const res = await fetch(url, {
      headers: { Authorization: this.authHeader },
    });
    if (!res.ok) return "";
    return res.text();
  }

  async readFile(path: string): Promise<FileRead> {
    // Unlike fetchFileContent, a failure is reported rather than read as "".
    const url = `${this.baseUrl}/items?path=/${path}&versionDescriptor.version=${this.defaultBranch}&api-version=7.1&$format=text`;
    return azureReadFile(() => fetch(url, { headers: { Authorization: this.authHeader } }));
  }

  async fetchFileWithSha(path: string): Promise<{ content: string; sha: string } | null> {
    try {
      const data = await this.request<{ objectId?: string; content?: string }>(
        `/items?path=/${path}&versionDescriptor.version=${this.defaultBranch}&includeContent=true&api-version=7.1`,
      );
      if (!data?.objectId) return null;
      return { content: data.content ?? "", sha: data.objectId };
    } catch {
      return null;
    }
  }

  async fetchFileWithShaAt(path: string, commitSha: string): Promise<{ content: string; sha: string } | null> {
    const url =
      `${this.baseUrl}/items?path=/${path}&versionDescriptor.version=${commitSha}` +
      `&versionDescriptor.versionType=commit&includeContent=true&api-version=7.1`;
    const res = await fetch(url, { headers: { "Content-Type": "application/json", Authorization: this.authHeader } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Azure Repos API ${res.status} reading a file at a commit`);
    const data = (await res.json()) as { objectId?: string; content?: string; isFolder?: boolean };
    if (data.isFolder || !data.objectId) return { content: "", sha: "" };
    return { content: data.content ?? "", sha: data.objectId };
  }

  async getDefaultBranchSha(): Promise<string> {
    const data = await this.request<{ value: Array<{ objectId: string }> }>(
      `/refs?filter=heads/${this.defaultBranch}&api-version=7.1`,
    );
    const ref = data.value?.[0];
    if (!ref) throw new Error(`Azure Repos: ref heads/${this.defaultBranch} not found`);
    return ref.objectId;
  }

  async createBranch(branchName: string, fromRef: string): Promise<void> {
    // Reuse the deterministic branch if it already exists (prior commit/retry).
    const existing = await this.request<{ value: Array<{ objectId: string }> }>(
      `/refs?filter=heads/${branchName}&api-version=7.1`,
    ).catch(() => ({ value: [] as Array<{ objectId: string }> }));
    if (existing.value?.length) {
      logger.info({ branchName }, "Azure Repos branch already exists — reusing");
      return;
    }
    const OLD_ZERO = "0000000000000000000000000000000000000000";
    await this.request(`/refs?api-version=7.1`, {
      method: "POST",
      body: JSON.stringify([
        {
          name: `refs/heads/${branchName}`,
          oldObjectId: OLD_ZERO,
          newObjectId: fromRef,
        },
      ]),
    });
  }

  async getBranchSha(branchName: string): Promise<string> {
    const data = await this.request<{ value: Array<{ objectId: string }> }>(
      `/refs?filter=heads/${branchName}&api-version=7.1`,
    );
    const ref = data.value?.[0];
    if (!ref) throw new Error(`Azure Repos: ref heads/${branchName} not found`);
    return ref.objectId;
  }

  async commitChanges(params: CommitParams): Promise<string> {
    const baseSha = params.baseSha ?? (await this.getDefaultBranchSha());

    const body = {
      refUpdates: [{ name: `refs/heads/${params.branchName}`, oldObjectId: baseSha }],
      commits: [
        {
          comment: params.message,
          changes: params.files.map((f) =>
            "delete" in f
              ? { changeType: "delete", item: { path: `/${f.path}` } }
              : {
                  changeType: "edit",
                  item: { path: `/${f.path}` },
                  newContent: { content: f.content, contentType: "rawtext" },
                },
          ),
        },
      ],
    };

    const data = await this.request<{ commits: Array<{ commitId: string }> }>(
      `/pushes?api-version=7.1`,
      { method: "POST", body: JSON.stringify(body) },
    );

    return data.commits?.[0]?.commitId ?? "";
  }

  async createPullRequest(params: PullRequestParams): Promise<string> {
    const body = {
      title: params.title,
      description: params.body,
      sourceRefName: `refs/heads/${params.head}`,
      targetRefName: `refs/heads/${params.base}`,
    };

    const data = await this.request<{ pullRequestId: number }>(`/pullrequests?api-version=7.1`, {
      method: "POST",
      body: JSON.stringify(body),
    });

    return `https://dev.azure.com/${this.org}/${this.project}/_git/${this.repoName}/pullrequest/${data.pullRequestId}`;
  }
}

// ---------------------------------------------------------------------------
// GitService — public API
// ---------------------------------------------------------------------------

export class GitService {
  private readonly repo: Repository;
  /** Every read and write goes through the never-read filter (M-0). */
  private readonly client: NeverReadFilteredClient;
  /** Unfiltered: reachable only through `openNeverReadFile`, with a reader grant. */
  private readonly unfiltered: GitProviderClient;

  private constructor(repo: Repository, client: GitProviderClient) {
    this.repo = repo;
    this.unfiltered = client;
    this.client = new NeverReadFilteredClient(client);
  }

  /**
   * The never-read counts of the last full path list this service fetched, for
   * the repository page (M-0): kinds and counts only. Null before any list.
   */
  neverReadSummary(): { total: number; kinds: Array<{ kind: string; count: number }>; countedAt: string } | null {
    const c = this.client.lastCounts;
    return c ? { ...c, countedAt: new Date().toISOString() } : null;
  }

  /** For tests: a GitService over a fake provider, filtered exactly as `forRepo`'s. */
  static forClient(repo: Repository, client: GitProviderClient): GitService {
    return new GitService(repo, client);
  }

  /**
   * The one way past the filter, for a registered named reader
   * (services/neverReadReaders.ts). Refused without a grant that module
   * minted; the caller is responsible for dropping every line it does not keep.
   */
  async openNeverReadFile(grant: ReaderGrant, path: string): Promise<string | null> {
    if (!isReaderGrant(grant)) throw new Error("A never-read file can be opened only by a registered reader.");
    try {
      return await this.unfiltered.fetchFileContent(path);
    } catch {
      return null;
    }
  }

  /**
   * `skipDetect` leaves an empty stack profile alone: for a caller that only
   * reads files (the dependency inventory) or detects for itself (the stack
   * route), so detection does not run twice.
   */
  static async forRepo(repoId: number, creds?: GitCreds, opts?: { skipDetect?: boolean }): Promise<GitService> {
    const [repo] = await db
      .select()
      .from(repositoriesTable)
      .where(eq(repositoriesTable.id, repoId));

    if (!repo) throw new Error(`Repository ${repoId} not found`);
    if (!repo.url) {
      throw new Error(
        `Repository ${repoId} has no URL — it needs reconfiguration. Set a valid repository URL and try again.`,
      );
    }

    const provider = (process.env.GIT_PROVIDER ?? repo.provider) as "github" | "azure-repos";
    const client =
      provider === "github"
        ? new GitHubClient(repo.url, repo.defaultBranch, creds)
        : new AzureReposClient(repo.url, repo.defaultBranch, creds);

    const service = new GitService(repo, client);

    const profile = repo.stackProfile as Record<string, string> | null;
    const hasProfile = profile && Object.keys(profile).length > 0 &&
      Object.values(profile).some((v) => v !== "none");

    if (!hasProfile && !opts?.skipDetect) {
      logger.info({ repoId }, "No stack profile — running first-connection detection");
      await service.connect();
    }

    return service;
  }

  async connect(): Promise<StackProfile> {
    const filePaths = await this.client.fetchFilePaths();
    // Pass a content reader so database + test-framework detection can inspect
    // signal files (appsettings.json, *.csproj, Program.cs, …), not just names.
    const stackProfile = await detectStack(filePaths, (p) => this.client.fetchFileContent(p));
    // Runtime and framework versions come from the dependency inventory, not
    // from detection; a re-detect keeps the ones already read (SD-1b).
    const versions = (this.repo.stackProfile as { versions?: unknown } | null)?.versions;

    await db
      .update(repositoriesTable)
      .set({
        stackProfile: versions ? { ...stackProfile, versions } : stackProfile,
        neverReadSummary: this.neverReadSummary(),
        // An M repository connected or re-detected asks for its routine index
        // (M-2a); dispatcher step 8c decides whether it gets one.
        ...(isMProfile(stackProfile) ? { codeIndexRequestedAt: new Date() } : {}),
      })
      .where(eq(repositoriesTable.id, this.repo.id));

    logger.info({ repoId: this.repo.id, stackProfile }, "Stack profile saved on first connection");
    return stackProfile;
  }

  async fetchFileContext(
    taskId: string,
    keywords: string[],
    stack: StackProfile,
  ): Promise<string> {
    return (await this.fetchKeywordContext(taskId, keywords, stack)).context;
  }

  /**
   * The keyword context, and which files in it were cut by the character
   * limit (0058): an edit to a file the agent saw only in part is recorded as
   * such when it fails.
   */
  private async fetchKeywordContext(
    taskId: string,
    keywords: string[],
    stack: StackProfile,
  ): Promise<{ context: string; truncated: string[]; filesRead: number }> {
    const allPaths = await this.client.fetchFilePaths();
    const exts = stackExtensions(stack);

    const ranked = allPaths
      .filter((p) => hasStackExtension(p, exts))
      .map((p) => ({
        path: p,
        score: (matchesKeywords(p, keywords) ? 2 : 0) +
          (keywords.some((kw) => p.toLowerCase().includes(kw.toLowerCase())) ? 1 : 0),
      }))
      .filter((f) => f.score > 0 || allPaths.filter((p) => hasStackExtension(p, exts)).length < 20)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    if (ranked.length === 0) {
      logger.warn({ taskId, keywords }, "No matching files found for task context");
      return { context: "", truncated: [], filesRead: 0 };
    }

    const CHAR_LIMIT = 8000;
    let output = "";
    const truncated: string[] = [];
    // How many repository files reached the context (M-1): zero means the
    // agents will generate without seeing any file from this repository.
    let filesRead = 0;

    for (const { path } of ranked) {
      if (output.length >= CHAR_LIMIT) break;
      try {
        const content = await this.client.fetchFileContent(path);
        if (content) filesRead++;
        const header = `\n// === ${path} ===\n`;
        const chunk = header + content;
        const remaining = CHAR_LIMIT - output.length;
        if (chunk.length > remaining) truncated.push(path);
        output += chunk.slice(0, remaining);
      } catch (err) {
        logger.warn({ path, err }, "Failed to fetch file content — skipping");
      }
    }

    return { context: output.trim(), truncated, filesRead };
  }

  /**
   * Graph-aware file context (Graphify). When a usable graph is provided, query
   * it for the most relevant nodes and fetch only those file sections — far
   * fewer tokens than keyword-guessing whole files. Falls back to the keyword
   * method (fetchFileContext) when there's no graph or the query is empty.
   */
  async fetchFileContextWithGraph(
    taskId: string,
    keywords: string[],
    stack: StackProfile,
    graph: GraphifyGraph | null,
  ): Promise<{ context: string; usedGraph: boolean; truncated: string[]; filesRead: number }> {
    if (!graph || !graph.nodes?.length) {
      return { ...(await this.fetchKeywordContext(taskId, keywords, stack)), usedGraph: false };
    }

    const results = queryGraph(graph, keywords, 8);
    if (results.length === 0) {
      return { ...(await this.fetchKeywordContext(taskId, keywords, stack)), usedGraph: false };
    }

    const sections: string[] = [];
    // Files shown only as a window or a prefix (0058).
    const truncated = new Set<string>();
    let totalChars = 0;
    const MAX_CHARS = 6000; // tighter budget — graph context is more precise

    for (const result of results) {
      if (totalChars >= MAX_CHARS) break;
      try {
        const { section: content, cut } = await this.fetchFileSection(result.filePath, result.lineStart, result.lineEnd);
        if (content) {
          if (cut) truncated.add(result.filePath);
          const header =
            `// ${result.filePath}` +
            (result.lineStart ? ` (lines ${result.lineStart}-${result.lineEnd ?? "+"})` : "") +
            ` [${result.relation}, confidence: ${(result.confidence * 100).toFixed(0)}%]\n`;
          sections.push(header + content);
          totalChars += header.length + content.length;
        }
      } catch {
        // Skip files that can't be fetched — don't fail the run.
      }
    }

    if (sections.length === 0) {
      return { ...(await this.fetchKeywordContext(taskId, keywords, stack)), usedGraph: false };
    }
    return { context: sections.join("\n\n---\n\n"), usedGraph: true, truncated: [...truncated], filesRead: sections.length };
  }

  /**
   * The context for a chosen list of files, read in order until the budget is
   * spent (M-2a: the routines the routine index found). Same shape as the
   * keyword and graph contexts.
   */
  async fetchContextForPaths(paths: string[], maxChars = 6000): Promise<{ context: string; truncated: string[]; filesRead: number }> {
    const sections: string[] = [];
    const truncated: string[] = [];
    let total = 0;
    for (const path of paths) {
      if (total >= maxChars) break;
      try {
        const content = await this.getFileContent(path);
        if (!content) continue;
        const room = Math.max(0, maxChars - total);
        const shown = content.length > room ? content.slice(0, room) : content;
        if (shown.length < content.length) truncated.push(path);
        const header = `// ${path}\n`;
        sections.push(header + shown);
        total += header.length + shown.length;
      } catch {
        // Skip files that can't be fetched, as the other contexts do.
      }
    }
    return { context: sections.join("\n\n---\n\n"), truncated, filesRead: sections.length };
  }

  private async getFileContent(filePath: string): Promise<string> {
    return this.client.fetchFileContent(filePath);
  }

  /** One file, or why it could not be read: not found, too large or read failed (SD-1b). */
  async readFile(path: string): Promise<FileRead> {
    return this.client.readFile(path);
  }

  /** The default branch's HEAD commit. */
  async defaultBranchSha(): Promise<string> {
    return this.client.getDefaultBranchSha();
  }

  /** Fetch a file's content + blob SHA (null if missing) — Phase 1 edit apply. */
  async fetchFileWithSha(path: string): Promise<{ content: string; sha: string } | null> {
    return this.client.fetchFileWithSha(path);
  }

  /** The repository's full recursive path list — the planner's directory tree (Phase 2). */
  async fetchFilePaths(): Promise<string[]> {
    return this.client.fetchFilePaths();
  }

  /** The path list with the provider's truncation flag (0058), for deciding whether a path exists. */
  async fetchFileTree(): Promise<RepoTree> {
    return this.client.fetchFileTree();
  }

  /** A window of a file for graph context, and whether it is less than the whole file (0058). */
  private async fetchFileSection(
    filePath: string,
    lineStart?: number,
    lineEnd?: number,
  ): Promise<{ section: string; cut: boolean }> {
    const content = await this.getFileContent(filePath);
    if (!content) return { section: "", cut: false };
    if (!lineStart) return { section: content.slice(0, 2000), cut: content.length > 2000 };

    const lines = content.split("\n");
    const start = Math.max(0, lineStart - 5); // 5 lines before
    const end = Math.min(lines.length, (lineEnd ?? lineStart + 40) + 5); // 5 lines after
    return { section: lines.slice(start, end).join("\n"), cut: start > 0 || end < lines.length };
  }

  /** The default branch's head commit, read now. */
  async defaultBranchHead(): Promise<string> {
    return this.client.getDefaultBranchSha();
  }

  /** The path list at one exact commit, never-read paths removed (M-2a). */
  async fetchFileTreeAt(commitSha: string): Promise<RepoTree> {
    return this.client.fetchFileTreeAt(commitSha);
  }

  /** Many files at one exact commit in few requests, through the never-read filter (M-2a). */
  async readManyAt(paths: string[], commitSha: string): Promise<ReadManyResult> {
    return this.client.readManyAt(paths, commitSha);
  }

  /** A file at one exact commit (null only when the path is not there). */
  async fetchFileWithShaAt(path: string, commitSha: string): Promise<{ content: string; sha: string } | null> {
    return this.client.fetchFileWithShaAt(path, commitSha);
  }

  /**
   * Create `task/<id>`. With `fromSha` the branch starts at that exact commit
   * (the one a commit's files were read at); without it, at the default
   * branch's head as it is now.
   */
  async createBranch(taskId: string, fromSha?: string): Promise<void> {
    const branchName = `task/${taskId}`;
    const sha = fromSha ?? (await this.client.getDefaultBranchSha());
    await this.client.createBranch(branchName, sha);
    logger.info({ branchName, repoId: this.repo.id }, "Branch created");
  }

  async commitChanges(params: CommitParams): Promise<string> {
    const sha = await this.client.commitChanges(params);
    logger.info({ sha, branch: params.branchName, repoId: this.repo.id }, "Changes committed");
    return sha;
  }

  /** Current HEAD sha of an existing branch (for stacking a follow-up commit). */
  async branchHeadSha(branchName: string): Promise<string> {
    return this.client.getBranchSha(branchName);
  }

  async createPullRequest(params: PullRequestParams): Promise<string> {
    const url = await this.client.createPullRequest(params);
    logger.info({ url, repoId: this.repo.id }, "Pull request created");
    return url;
  }

  get stackProfile(): StackProfile {
    return this.repo.stackProfile as StackProfile;
  }

  get defaultBranch(): string {
    return this.repo.defaultBranch;
  }
}
