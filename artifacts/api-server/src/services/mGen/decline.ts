/**
 * "No code change proposed" (M-3c). Declining is a valid result for an M
 * request that is not a routine change: a data export, a database file, an
 * option, a protocol, a remote procedure definition, a template or the data
 * dictionary. The planner or an agent says so with a reason and a list of
 * what is needed; the run then finishes with no change to commit.
 *
 * Pure. The reasons and the needed items are model text: they are shown and
 * written as text, never as markup, and nothing here calls them compliant,
 * correct or safe.
 */
import type { MNeededItem } from "../../../../../shared/types/codeSuggestion.js";
import { neededLine } from "./needed.js";
import { M_NEEDED_HEADING } from "./personChecks.js";

export const NO_CHANGE_HEADING = "No code change proposed";

export interface DeclineEntry {
  /** Who declined, as the page names them: "Planner", "Raptia", "Fovea". */
  who: string;
  reason: string;
  needed: MNeededItem[];
}

/** The needed items across every decline, each once. */
export function mergedNeeded(entries: DeclineEntry[]): MNeededItem[] {
  const seen = new Set<string>();
  const out: MNeededItem[] = [];
  for (const e of entries) {
    for (const n of e.needed) {
      const key = `${n.kind}:${n.text.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(n);
    }
  }
  return out;
}

/** The runbook a declined run carries, written by Kandryn with no model call. */
export function declineRunbook(entries: DeclineEntry[], packageLines: string[] = []): string {
  const lines = [
    `# ${NO_CHANGE_HEADING}`,
    "",
    "Kandryn proposed no routine change for this work item, so there is nothing to commit or install.",
    "",
    // M-3d: the packages the planner looked at, from the routine index.
    ...(packageLines.length > 0 ? [...packageLines, ""] : []),
    "## Why",
    ...entries.map((e) => `- ${e.who}: ${e.reason}`),
    "",
    `## ${M_NEEDED_HEADING}`,
  ];
  const needed = mergedNeeded(entries);
  if (needed.length === 0) lines.push("- Nothing was listed.");
  else for (const n of needed) lines.push(`- ${neededLine(n)}`);
  return `${lines.join("\n")}\n`;
}
