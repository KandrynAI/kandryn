/**
 * The components an M change needs that Kandryn does not make (M-3a): an
 * option, a protocol, a remote procedure definition, a template or a data
 * dictionary change. The agent lists them in its reply under "needed"; this
 * keeps what is well formed, one line each. The text is the model's and is
 * shown only as text.
 */
import type { MNeededItem } from "../../../../../shared/types/codeSuggestion.js";
import { M_NEEDED_KINDS, M_NEEDED_LABELS, type MNeededKind } from "./promptText.js";

export const NEEDED_MAX = 20;
/**
 * Characters kept of one item (M-3e: was 240, cut mid-word). The run page
 * shortens a long item at a word and points to the report, which has it all.
 */
export const NEEDED_TEXT_MAX = 2000;

/** Text cut to `max` characters at a word boundary, never inside a word. */
export function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max + 1);
  const space = head.lastIndexOf(" ");
  return (space > 0 ? head.slice(0, space) : text.slice(0, max)).trimEnd();
}

const KIND_ALIASES: Record<string, MNeededKind> = {
  option: "option",
  options: "option",
  protocol: "protocol",
  protocols: "protocol",
  remote_procedure: "remote_procedure",
  rpc: "remote_procedure",
  remote_procedure_definition: "remote_procedure",
  template: "template",
  templates: "template",
  data_dictionary: "data_dictionary",
  dd: "data_dictionary",
  data_dictionary_change: "data_dictionary",
  data_export: "data_export",
  export: "data_export",
  data_extract: "data_export",
  database_file: "database_file",
  database: "database_file",
};

/** The agent's "needed" list, kept to the known kinds, one line of plain text each, deduplicated, 20 at most. */
export function parseNeeded(raw: unknown): MNeededItem[] {
  if (!Array.isArray(raw)) return [];
  const out: MNeededItem[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const key = typeof o.kind === "string" ? o.kind.trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
    const kind = KIND_ALIASES[key];
    if (!kind || typeof o.text !== "string") continue;
    const text0 = o.text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
    const kept = cutAtWord(text0, NEEDED_TEXT_MAX);
    const text = kept;
    if (!text) continue;
    const dedupe = `${kind}:${text.toLowerCase()}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    out.push({ kind, text });
    if (out.length >= NEEDED_MAX) break;
  }
  return out;
}

/** A stored list read back; anything unexpected is dropped. */
export function storedNeeded(raw: unknown): MNeededItem[] {
  return parseNeeded(raw);
}

/** One line per item, as the run page and the runbook write it. */
export function neededLine(item: MNeededItem): string {
  return `${M_NEEDED_LABELS[item.kind]}: ${item.text}`;
}

export { M_NEEDED_KINDS };
