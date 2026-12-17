/**
 * What `repositories.graph_error` holds, and what leaves the server from it (M-0).
 *
 * The column holds a failureCopy CODE, optionally followed by `#` and the
 * indexing service's reference: never text from the service, the extractor, a
 * provider or an exception. Text from the extractor can quote a file it was
 * parsing, and a clone error can carry the URL with its token in it.
 *
 * On the way out, anything that is not that shape (a row written before M-0)
 * reads as `graph_index_failed`, so old raw text is never shown.
 */
import { describeFailure, isFailureCode, type FailureCode, type FailureCopy } from "./failureCopy.js";

/** The codes the indexing service may send in its callback. */
export const GRAPH_CALLBACK_CODES: readonly FailureCode[] = Object.freeze([
  "graph_clone_failed",
  "graph_extract_failed",
  "graph_extract_timeout",
  "graph_index_failed",
]);

const REFERENCE = /^[0-9a-f]{8,16}$/;
const STORED = /^([a-z_]+)(?:#([0-9a-f]{8,16}))?$/;

/** A reference from the service, or null when it is not one we would show. */
export function cleanReference(value: unknown): string | null {
  return typeof value === "string" && REFERENCE.test(value) ? value : null;
}

/** The callback's code, or `graph_index_failed` for anything else. */
export function callbackCode(value: unknown): FailureCode {
  return typeof value === "string" && (GRAPH_CALLBACK_CODES as readonly string[]).includes(value)
    ? (value as FailureCode)
    : "graph_index_failed";
}

/** The value to store in graph_error. */
export function graphErrorValue(code: FailureCode, reference?: string | null): string {
  const ref = cleanReference(reference);
  return ref ? `${code}#${ref}` : code;
}

export interface PublicGraphError {
  error: string;
  failure: FailureCopy;
  reference: string;
}

/**
 * The stored value as a reader sees it: the fixed sentence, the copy and a
 * reference (the service's, else `graph-<repoId>`). Null when nothing is stored.
 */
export function publicGraphError(stored: string | null | undefined, repoId: number): PublicGraphError | null {
  if (stored == null || stored === "") return null;
  const m = STORED.exec(stored);
  const code: FailureCode = m && isFailureCode(m[1]) && m[1] !== "unknown" ? m[1] : "graph_index_failed";
  const failure = describeFailure(code);
  return { error: failure.sentence, failure, reference: (m && m[1] === code && m[2]) || `graph-${repoId}` };
}
