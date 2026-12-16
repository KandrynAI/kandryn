/**
 * What the server's catch-all error handler answers. Pure, so the rule can be
 * tested without Express.
 *
 * An error that reaches the catch-all is one no route chose to answer, so its
 * message is not written for a reader: it may be a driver's SQL, a provider's
 * reply, a library's parse error or a stack. None of it is sent. The response
 * is a fixed failureCopy sentence plus a short reference, and the log line
 * that carries the real error carries the same reference, so support can find
 * it from what the person saw.
 *
 * One exception: an error that already carries failureCopy wording (a
 * `failure` with a known code, as RunError does for a refusal) is answered with
 * that wording, because it was written for the reader.
 */
import { randomBytes } from "node:crypto";
import { describeFailure, isFailureCode, type FailureCopy } from "./failureCopy.js";

export interface ErrorResponse {
  status: number;
  body: { error: string; failure: FailureCopy; reference: string };
  /** Whether the log line is an error (5xx) or a warning (4xx). */
  level: "error" | "warn";
  reference: string;
}

/** Twelve hex characters: enough to find one log line, short enough to read out. */
export function newReference(): string {
  return randomBytes(6).toString("hex");
}

function statusOf(err: unknown): number {
  const s = (err as { status?: unknown; statusCode?: unknown } | null)?.status ?? (err as { statusCode?: unknown } | null)?.statusCode;
  return typeof s === "number" && Number.isInteger(s) && s >= 400 && s <= 599 ? s : 500;
}

function carriedFailure(err: unknown): FailureCopy | null {
  const f = (err as { failure?: unknown } | null)?.failure as Partial<FailureCopy> | null | undefined;
  if (!f || !isFailureCode(f.code)) return null;
  // Re-derive the copy from the code, so nothing but our own table is sent.
  return describeFailure(f.code);
}

export function errorResponse(err: unknown, reference: string = newReference()): ErrorResponse {
  const status = statusOf(err);
  const failure = carriedFailure(err) ?? describeFailure(status >= 500 ? "server_error" : "request_failed");
  return {
    status,
    body: { error: `${failure.sentence} Reference: ${reference}.`, failure, reference },
    level: status >= 500 ? "error" : "warn",
    reference,
  };
}
