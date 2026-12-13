/**
 * Reading one repository file and saying why when it cannot be read (SD-1b).
 *
 * `fetchFileContent` answers "" for a file GitHub will not inline (anything
 * over 1 MB comes back with `encoding: "none"` and no content) and Azure turns
 * every error into "" too, so a caller cannot tell an empty file from a
 * missing, oversized or unreadable one. The dependency inventory must tell
 * them apart: a lockfile that could not be read is recorded as unread, never
 * as a project with no dependencies.
 *
 * The provider calls are injected so the decisions here are tested without a
 * network. Nothing in this file logs or returns provider text.
 */

/** The largest file read: 10 MB. GitHub's blob route serves up to 100 MB. */
export const FILE_READ_CAP_BYTES = 10 * 1024 * 1024;

/** GitHub's contents API inlines a file only up to this size. */
export const GITHUB_INLINE_LIMIT_BYTES = 1024 * 1024;

export type FileReadFailure = "not_found" | "too_large" | "read_failed";

export type FileRead =
  | { ok: true; content: string; bytes: number }
  | { ok: false; reason: FileReadFailure };

/** The fields of a GitHub contents response this module reads. */
export type GithubContentsData =
  | unknown[]
  | { type?: string; size?: number; sha?: string; content?: string; encoding?: string };

export interface GithubFileApi {
  /** `repos.getContent` on the default branch. Throws as Octokit does. */
  getContent(path: string): Promise<GithubContentsData>;
  /** `git.getBlob`: base64 content of a blob of any size up to 100 MB. */
  getBlob(sha: string): Promise<{ content?: string; encoding?: string }>;
}

function decode(content: string, encoding: string | undefined): string {
  if ((encoding ?? "base64") === "base64") {
    return Buffer.from(content.replace(/\n/g, ""), "base64").toString("utf8");
  }
  return content;
}

function statusOf(err: unknown): number | undefined {
  const s = (err as { status?: unknown })?.status;
  return typeof s === "number" ? s : undefined;
}

/**
 * GitHub answers a file over 100 MB with a 403 whose error code is
 * `too_large`. Anything else 403 is a permission problem: read_failed.
 */
function isTooLargeError(err: unknown): boolean {
  const errors = (err as { response?: { data?: { errors?: Array<{ code?: unknown }> } } })?.response?.data?.errors;
  return Array.isArray(errors) && errors.some((e) => e?.code === "too_large");
}

/**
 * The content of a file the contents API did not inline, through the blob
 * route. Returns null when there is nothing to fetch (no sha, or the size is
 * over the cap), so the caller decides what that means.
 */
async function githubLargeContent(
  api: GithubFileApi,
  data: { size?: number; sha?: string },
  cap: number,
): Promise<string | null> {
  if (!data.sha || typeof data.size !== "number" || data.size > cap) return null;
  const blob = await api.getBlob(data.sha);
  const text = decode(blob.content ?? "", blob.encoding);
  return text;
}

/**
 * `fetchFileContent` for GitHub, unchanged except that a file between 1 MB and
 * the cap now returns its content instead of "". Errors still throw exactly as
 * before; a directory or a file over the cap is still "".
 */
export async function githubFetchFileContent(
  api: GithubFileApi,
  path: string,
  cap: number = FILE_READ_CAP_BYTES,
): Promise<string> {
  const data = await api.getContent(path);
  if (Array.isArray(data) || data.type !== "file") return "";
  if (data.encoding === "none" && !data.content) {
    return (await githubLargeContent(api, data, cap)) ?? "";
  }
  return decode(data.content ?? "", data.encoding);
}

/** One file from GitHub, or the reason it could not be read. Never throws. */
export async function githubReadFile(
  api: GithubFileApi,
  path: string,
  cap: number = FILE_READ_CAP_BYTES,
): Promise<FileRead> {
  let data: GithubContentsData;
  try {
    data = await api.getContent(path);
  } catch (err) {
    if (statusOf(err) === 404) return { ok: false, reason: "not_found" };
    if (statusOf(err) === 403 && isTooLargeError(err)) return { ok: false, reason: "too_large" };
    return { ok: false, reason: "read_failed" };
  }
  // A path that names a directory, a symlink or a submodule is not a file.
  if (Array.isArray(data) || data.type !== "file") return { ok: false, reason: "not_found" };
  if (typeof data.size === "number" && data.size > cap) return { ok: false, reason: "too_large" };

  try {
    let content: string;
    if (data.encoding === "none" && !data.content) {
      const large = await githubLargeContent(api, data, cap);
      if (large == null) return { ok: false, reason: "read_failed" };
      content = large;
    } else {
      content = decode(data.content ?? "", data.encoding);
    }
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > cap) return { ok: false, reason: "too_large" };
    return { ok: true, content, bytes };
  } catch {
    return { ok: false, reason: "read_failed" };
  }
}

/**
 * Read a response body, stopping once it passes `cap` bytes. Returns null when
 * it was over the cap, so an oversized file is never held in memory whole.
 */
export async function readBodyCapped(res: Response, cap: number): Promise<string | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * One file from Azure Repos, or the reason it could not be read. Never throws.
 * `fetchText` is the authenticated GET of the item as text.
 */
export async function azureReadFile(
  fetchText: () => Promise<Response>,
  cap: number = FILE_READ_CAP_BYTES,
): Promise<FileRead> {
  let res: Response;
  try {
    res = await fetchText();
  } catch {
    return { ok: false, reason: "read_failed" };
  }
  if (res.status === 404) {
    await res.body?.cancel().catch(() => undefined);
    return { ok: false, reason: "not_found" };
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    return { ok: false, reason: "read_failed" };
  }
  try {
    const content = await readBodyCapped(res, cap);
    if (content == null) return { ok: false, reason: "too_large" };
    return { ok: true, content, bytes: Buffer.byteLength(content, "utf8") };
  } catch {
    return { ok: false, reason: "read_failed" };
  }
}
