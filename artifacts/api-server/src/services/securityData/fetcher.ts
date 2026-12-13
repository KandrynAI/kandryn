/**
 * The ONLY way security data code makes a request (SD-1a).
 *
 * Every request: https only, a host from ALLOWED_HOSTS (checked again on every
 * redirect, which is followed by hand), a timeout, and a response size cap
 * enforced while reading, so an oversized answer is cut off rather than
 * buffered. Nothing here takes customer data; callers pass URLs built from
 * the constants in sources.ts.
 *
 * `fetchImpl` is injectable so tests can serve fixtures and prove a refused
 * host never reaches the network.
 */
import { ALLOWED_HOSTS } from "./sources.js";

export type FetchFailure =
  | "host_refused"
  | "timeout"
  | "too_large"
  | "not_found"
  | "http_error"
  | "network";

export class SecurityDataFetchError extends Error {
  constructor(
    readonly kind: FetchFailure,
    readonly host: string,
    readonly status?: number,
  ) {
    super(`security data fetch failed: ${kind}${status ? ` (${status})` : ""} at ${host}`);
    this.name = "SecurityDataFetchError";
  }
}

export type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;

export interface FetchOptions {
  maxBytes: number;
  timeoutMs: number;
  /** Aborts with the caller, e.g. at the end of a 30 s chunk. */
  signal?: AbortSignal;
  fetchImpl?: FetchImpl;
}

const MAX_REDIRECTS = 3;

/** Throws host_refused unless `url` is https on an allowed host. Returns the host. */
export function checkUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SecurityDataFetchError("host_refused", "invalid");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) {
    throw new SecurityDataFetchError("host_refused", parsed.hostname || "invalid");
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname)) throw new SecurityDataFetchError("host_refused", parsed.hostname);
  return parsed.hostname;
}

export async function fetchBytes(url: string, opts: FetchOptions): Promise<Buffer> {
  const impl: FetchImpl = opts.fetchImpl ?? ((u, init) => fetch(u, init));
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;

  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const host = checkUrl(current);
    let res: Response;
    try {
      res = await impl(current, { method: "GET", redirect: "manual", signal });
    } catch {
      throw new SecurityDataFetchError(signal.aborted ? "timeout" : "network", host);
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => undefined);
      if (!location) throw new SecurityDataFetchError("http_error", host, res.status);
      current = new URL(location, current).toString();
      continue;
    }
    if (res.status === 404) {
      await res.body?.cancel().catch(() => undefined);
      throw new SecurityDataFetchError("not_found", host, 404);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new SecurityDataFetchError("http_error", host, res.status);
    }
    const declared = Number(res.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > opts.maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      throw new SecurityDataFetchError("too_large", host);
    }
    return readCapped(res, opts.maxBytes, host, signal);
  }
  throw new SecurityDataFetchError("http_error", "redirects");
}

async function readCapped(res: Response, maxBytes: number, host: string, signal: AbortSignal): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new SecurityDataFetchError("too_large", host);
      }
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof SecurityDataFetchError) throw err;
    throw new SecurityDataFetchError(signal.aborted ? "timeout" : "network", host);
  }
  return Buffer.concat(chunks);
}
