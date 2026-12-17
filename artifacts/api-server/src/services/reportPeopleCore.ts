/**
 * People in reports (TA-6), the pure half: display names only, never an email address or a
 * user id, on screen or in an export.
 *
 * Reports read rows that carry user ids (who overrode a gate, who started a
 * scan, who an audit entry is about) and audit metadata that can carry an
 * invited address or a member's id. Everything leaving a report goes through
 * here. The pure half (`scrubMetadata`, `idsInMetadata`, `personKey`) is
 * tested without a database; names come from `displayName` (runClaims), which
 * reads the person's name and falls back to "Another member", never to an
 * address.
 */
import { createHash } from "node:crypto";

/**
 * The actor Kandryn's own operator writes audit entries as (the operator script
 * in scripts/, ED-1). Not a person, so it is never looked up: reports show it as
 * OPERATOR_NAME, never as "Another member".
 */
export const OPERATOR_ACTOR = "kandryn-operator";
export const OPERATOR_NAME = "Kandryn";

/** A key whose value is a user id. `userId`, `removedUserId`, `overriddenBy`... */
export function isPersonKey(key: string): boolean {
  return key === "userId" || /UserId$/.test(key) || /_user_id$/.test(key) || PERSON_KEYS.has(key);
}
const PERSON_KEYS = new Set(["overriddenBy", "triggeredBy", "approvedBy", "requestedBy", "invitedBy"]);

/** A key whose value must never be shown: an address, or raw error text. */
function isDroppedKey(key: string): boolean {
  return /email/i.test(key) || key === "error" || key === "ipAddress" || key === "userAgent";
}

const EMAIL_RE = /[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+/;

/** The name a person key is shown under: `removedUserId` → `removed`, `userId` → `person`. */
export function personLabel(key: string): string {
  if (key === "userId" || key === "user_id") return "person";
  if (/UserId$/.test(key)) return key.slice(0, -"UserId".length) || "person";
  if (/_user_id$/.test(key)) return key.slice(0, -"_user_id".length) || "person";
  return key;
}

/** Every user id named in a metadata object, at any depth. */
export function idsInMetadata(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const v of value) idsInMetadata(v, out);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isPersonKey(k) && typeof v === "string") out.add(v);
      else idsInMetadata(v, out);
    }
  }
  return out;
}

/**
 * Metadata as a report may show it: person keys renamed and their ids
 * replaced by names, addresses and raw error text removed, and any string
 * that looks like an address dropped wherever it sits.
 */
export function scrubMetadata(value: unknown, names: ReadonlyMap<string, string>): unknown {
  if (Array.isArray(value)) {
    return value.map((v) => scrubMetadata(v, names)).filter((v) => v !== undefined);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isDroppedKey(k)) continue;
      if (isPersonKey(k)) {
        if (typeof v === "string") out[personLabel(k)] = names.get(v) ?? UNNAMED;
        continue;
      }
      const clean = scrubMetadata(v, names);
      if (clean !== undefined) out[k] = clean;
    }
    return out;
  }
  if (typeof value === "string" && EMAIL_RE.test(value)) return undefined;
  return value;
}
const UNNAMED = "Another member";

/**
 * An opaque, stable key for one person in one workspace, so a report's
 * "filter by person" control never carries a user id. Not a secret: it only
 * has to differ from the id and be the same on the next request.
 */
export function personKey(teamId: number, userId: string): string {
  return createHash("sha256").update(`kandryn-person:${teamId}:${userId}`).digest("hex").slice(0, 16);
}
