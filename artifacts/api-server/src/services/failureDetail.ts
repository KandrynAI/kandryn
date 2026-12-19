/**
 * Safe facts about why a model call failed (M-3c, every language).
 *
 * A failed stage used to carry one code. That told a reader that a reply
 * "could not be read" and nothing about why: empty, cut off at the output
 * limit, the wrong shape, or not JSON at all. This holds the facts that
 * answer it, and nothing a provider, a customer or a model wrote:
 *
 *   statusClass   4xx, 5xx or network, from the HTTP status of a provider error
 *   errorType     the provider's own error TYPE (`invalid_request_error`), never its message
 *   stopReason    why the reply ended (`max_tokens`, `end_turn`, `length`)
 *   requestChars  the size of what was sent, in characters
 *   inputTokens   the provider's count of what was sent, when it reported one
 *   replyChars    the size of what came back, in characters
 *   outputTokens  the provider's count of what came back
 *   parseKind     empty, cut_off, wrong_shape or invalid_characters
 *
 * Codes are lowercase identifiers and numbers are non-negative integers;
 * anything else is dropped rather than shortened, the rule the run timeline
 * already follows (runEventCore.ts). Pure: no database, no logger.
 */

export const PARSE_KINDS = ["empty", "cut_off", "wrong_shape", "invalid_characters"] as const;
export type ParseKind = (typeof PARSE_KINDS)[number];

export interface FailureDetail {
  statusClass?: "4xx" | "5xx" | "network";
  errorType?: string;
  stopReason?: string;
  requestChars?: number;
  inputTokens?: number;
  replyChars?: number;
  outputTokens?: number;
  parseKind?: ParseKind;
}

const CODE_RE = /^[a-z0-9_.:-]{1,40}$/;
const NUM_KEYS = ["requestChars", "inputTokens", "replyChars", "outputTokens"] as const;
const DETAIL = Symbol.for("kandryn.failureDetail");

const code = (v: unknown): string | undefined => (typeof v === "string" && CODE_RE.test(v) ? v : undefined);
const count = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), 1e9) : undefined;

/** Keep only the known keys, each in its declared form. */
export function sanitizeFailureDetail(raw: unknown): FailureDetail | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const out: FailureDetail = {};
  if (o.statusClass === "4xx" || o.statusClass === "5xx" || o.statusClass === "network") out.statusClass = o.statusClass;
  const errorType = code(o.errorType);
  if (errorType) out.errorType = errorType;
  const stopReason = code(o.stopReason);
  if (stopReason) out.stopReason = stopReason;
  for (const k of NUM_KEYS) {
    const n = count(o[k]);
    if (n !== undefined) out[k] = n;
  }
  if (typeof o.parseKind === "string" && (PARSE_KINDS as readonly string[]).includes(o.parseKind)) {
    out.parseKind = o.parseKind as ParseKind;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Add facts to an error, for whoever classifies it later. Returns the error, unchanged otherwise. */
export function attachDetail<E>(err: E, detail: FailureDetail): E {
  if (err && typeof err === "object") {
    const prev = (err as Record<symbol, FailureDetail | undefined>)[DETAIL] ?? {};
    try {
      Object.defineProperty(err, DETAIL, { value: { ...prev, ...detail }, configurable: true, enumerable: false });
    } catch {
      // A frozen error keeps the facts it had.
    }
  }
  return err;
}

const field = (o: unknown, k: string): unknown => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined);

/**
 * The facts about one failed call: what the call site attached, plus what the
 * error's own shape says (an SDK error's status and type, a parse error's
 * kind). Never any message text.
 */
export function failureDetailOf(err: unknown): FailureDetail | undefined {
  const attached = (err && typeof err === "object" ? (err as Record<symbol, unknown>)[DETAIL] : undefined) ?? {};
  const derived: FailureDetail = {};
  const status = Number(field(err, "status"));
  if (Number.isFinite(status) && status >= 400 && status < 500) derived.statusClass = "4xx";
  else if (Number.isFinite(status) && status >= 500) derived.statusClass = "5xx";
  const name = String(field(err, "name") ?? "");
  if (/APIConnection|ConnectionError|FetchError/i.test(name)) derived.statusClass = "network";
  // Anthropic: `error: { type: "error", error: { type: "invalid_request_error" } }`.
  // OpenAI: `type: "invalid_request_error"`. The type only, never the message.
  const type = field(field(field(err, "error"), "error"), "type") ?? field(err, "type");
  if (typeof type === "string") derived.errorType = type;
  if (name === "ZodError") derived.parseKind = "wrong_shape";
  else if (name === "SyntaxError") derived.parseKind = "invalid_characters";
  return sanitizeFailureDetail({ ...derived, ...(attached as object) });
}

/** The kind of a reply that could not be parsed, from the reply text and its stop reason. */
export function parseKindOf(text: string, stopReason: string | null | undefined, err: unknown): ParseKind {
  if (stopReason === "max_tokens" || stopReason === "length") return "cut_off";
  if (text.trim().length === 0) return "empty";
  return String(field(err, "name")) === "ZodError" ? "wrong_shape" : "invalid_characters";
}
