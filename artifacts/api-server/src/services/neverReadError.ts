/**
 * The error a never-read file raises (M-0). Its own db-free module so that
 * generation (aiService, which imports no database) can recognize it.
 *
 * It carries the path and the kind, never content: the message is fixed text,
 * so a log line or an error response built from it cannot hold a byte of the
 * file.
 */
import type { NeverReadKind } from "../../../../shared/types/neverRead.js";

export class NeverReadError extends Error {
  readonly path: string;
  readonly kind: NeverReadKind;
  constructor(path: string, kind: NeverReadKind) {
    super(`Kandryn never reads this file (${kind}).`);
    this.name = "NeverReadError";
    this.path = path;
    this.kind = kind;
  }
}

export function isNeverReadError(err: unknown): err is NeverReadError {
  return err instanceof NeverReadError;
}
