/**
 * Read many files of one commit (M-2a), for an index that reads a whole
 * repository: 34,000 routines one request each would spend a GitHub token's
 * hourly allowance several times over.
 *
 * Pure apart from the calls it is handed: gitService.ts injects the provider
 * calls, and every result passes back through NeverReadFilteredClient, which
 * refuses never-read paths before this runs and drops never-read content
 * after. Nothing here throws for one file; a file that cannot be read is
 * reported with a reason.
 *
 * GitHub: one GraphQL query reads GITHUB_BATCH files (`object(expression:
 * "<sha>:<path>")`), GITHUB_CONCURRENCY queries at a time. A file GitHub
 * returns cut short is read again on its own. Other hosts: one request per
 * file, FALLBACK_CONCURRENCY at a time.
 */

export type ManyRead =
  | { ok: true; content: string }
  | { ok: false; reason: "missing" | "binary" | "too_large" | "never_read" | "read_failed" };

export interface ReadManyResult {
  files: Map<string, ManyRead>;
  /** Requests made to the host. */
  requests: number;
}

export const GITHUB_BATCH = 50;
export const GITHUB_CONCURRENCY = 2;
export const FALLBACK_CONCURRENCY = 4;
/** A file larger than this is not read (no M routine comes near it). */
export const READ_MANY_MAX_BYTES = 1_000_000;

/** Reads one file at the commit; null when the path is not there; throws on any other failure. */
export type SingleRead = (path: string) => Promise<{ content: string } | null>;

export type GraphqlCall = (query: string, variables: Record<string, string>) => Promise<unknown>;

async function inPool<T>(items: T[], concurrency: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const item = items[next++];
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, run));
}

function sized(content: string): ManyRead {
  return Buffer.byteLength(content, "utf8") > READ_MANY_MAX_BYTES ? { ok: false, reason: "too_large" } : { ok: true, content };
}

async function readOne(path: string, single: SingleRead): Promise<ManyRead> {
  try {
    const f = await single(path);
    return f ? sized(f.content) : { ok: false, reason: "missing" };
  } catch {
    return { ok: false, reason: "read_failed" };
  }
}

/** One request per file, a few at a time. */
export async function boundedReadMany(
  paths: string[],
  single: SingleRead,
  concurrency = FALLBACK_CONCURRENCY,
): Promise<ReadManyResult> {
  const files = new Map<string, ManyRead>();
  let requests = 0;
  await inPool([...new Set(paths)], concurrency, async (path) => {
    requests++;
    files.set(path, await readOne(path, single));
  });
  return { files, requests };
}

/** The GraphQL query for one batch, with one variable per file. */
export function githubBatchQuery(count: number): string {
  const vars = Array.from({ length: count }, (_, i) => `$e${i}: String!`).join(", ");
  const fields = Array.from(
    { length: count },
    (_, i) => `f${i}: object(expression: $e${i}) { ... on Blob { text isBinary isTruncated byteSize } }`,
  ).join("\n    ");
  return `query($owner: String!, $name: String!, ${vars}) {\n  repository(owner: $owner, name: $name) {\n    ${fields}\n  }\n}`;
}

interface BlobReply {
  text?: string | null;
  isBinary?: boolean | null;
  isTruncated?: boolean | null;
  byteSize?: number | null;
}

/** GitHub: batches of GITHUB_BATCH files per GraphQL query. */
export async function githubReadMany(
  graphql: GraphqlCall,
  owner: string,
  name: string,
  commitSha: string,
  paths: string[],
  single: SingleRead,
): Promise<ReadManyResult> {
  const unique = [...new Set(paths)];
  const files = new Map<string, ManyRead>();
  let requests = 0;
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += GITHUB_BATCH) batches.push(unique.slice(i, i + GITHUB_BATCH));
  const again: string[] = [];
  await inPool(batches, GITHUB_CONCURRENCY, async (batch) => {
    const variables: Record<string, string> = { owner, name };
    batch.forEach((p, i) => (variables[`e${i}`] = `${commitSha}:${p}`));
    requests++;
    let repo: Record<string, BlobReply | null> | null = null;
    try {
      const reply = (await graphql(githubBatchQuery(batch.length), variables)) as {
        repository?: Record<string, BlobReply | null> | null;
      };
      repo = reply?.repository ?? null;
    } catch (err) {
      // A partial GraphQL reply (one path errored) still carries the rest.
      const data = (err as { data?: { repository?: Record<string, BlobReply | null> } }).data;
      repo = data?.repository ?? null;
    }
    batch.forEach((p, i) => {
      const blob = repo ? repo[`f${i}`] : undefined;
      if (!repo) files.set(p, { ok: false, reason: "read_failed" });
      else if (blob === null || blob === undefined) files.set(p, { ok: false, reason: "missing" });
      else if (blob.isBinary) files.set(p, { ok: false, reason: "binary" });
      else if ((blob.byteSize ?? 0) > READ_MANY_MAX_BYTES) files.set(p, { ok: false, reason: "too_large" });
      else if (blob.isTruncated || typeof blob.text !== "string") again.push(p);
      else files.set(p, sized(blob.text));
    });
  });
  if (again.length > 0) {
    const rest = await boundedReadMany(again, single);
    requests += rest.requests;
    for (const [p, r] of rest.files) files.set(p, r);
  }
  return { files, requests };
}
