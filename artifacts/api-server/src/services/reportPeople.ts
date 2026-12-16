/**
 * People in reports (TA-6): display names only. The rules are in the pure
 * `reportPeopleCore.ts`; this file adds the name lookup.
 */
import { displayName } from "./runClaims.js";

export * from "./reportPeopleCore.js";

/** Display names for a set of user ids (the person's name, else "Another member"). */
export async function namesFor(ids: Iterable<string>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const id of new Set(ids)) out.set(id, await displayName(id));
  return out;
}

/** Fields on stored rows that hold a user id: who started, acknowledged or filed something. */
const PERSON_ID_FIELDS = ["triggeredBy", "acknowledgedBy", "createdBy"] as const;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);
}

/**
 * A response with every person field named, not identified (TA-8): each of
 * `triggeredBy`, `acknowledgedBy` and `createdBy`, wherever it sits, becomes
 * `<field>Name` with the person's display name, and the user id is dropped.
 * For scan and finding payloads, where no page needs the id as a handle.
 */
export async function withPersonNames<T>(value: T): Promise<T> {
  const ids = new Set<string>();
  const collect = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(collect);
    else if (isPlainObject(v)) {
      for (const f of PERSON_ID_FIELDS) if (typeof v[f] === "string") ids.add(v[f] as string);
      Object.values(v).forEach(collect);
    }
  };
  collect(value);
  const names = await namesFor(ids);
  const rename = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(rename);
    if (!isPlainObject(v)) return v;
    const out: Record<string, unknown> = {};
    for (const [k, inner] of Object.entries(v)) {
      if ((PERSON_ID_FIELDS as readonly string[]).includes(k)) {
        out[`${k}Name`] = typeof inner === "string" ? (names.get(inner) ?? "Another member") : null;
      } else {
        out[k] = rename(inner);
      }
    }
    return out;
  };
  return rename(value) as T;
}
