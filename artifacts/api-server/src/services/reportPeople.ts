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
