/**
 * Acceptance criteria for tracker items (0057). Pure: no database, no network.
 *
 * Jira has no standard acceptance criteria field. Teams keep them either in a
 * custom field or in a section of the description under a heading such as
 * "Acceptance Criteria". Sync reads the chosen custom field first and the
 * description section second; this module is both readers, the rule that
 * merges what the tracker said with what is stored, and the filter for the
 * field picker in project settings.
 *
 * Everything here works on the issue's ADF (Atlassian Document Format), not on
 * the flattened description text, because the flattening loses exactly what a
 * section needs: heading levels, bold, and which lists are numbered.
 *
 * The output keeps list markers ("- ", "1. ", "- [ ] ") so the behavior
 * table's splitter numbers one criterion per item, and a Given/When/Then
 * block stays on consecutive lines so the splitter keeps it together. The
 * description itself is never changed: the criteria are a copy of a section.
 *
 * The text is tracker-authored and untrusted. Nothing here interprets it;
 * every reader that puts it in a prompt already wraps or labels it.
 */

/** Longest acceptance criteria text stored, in characters. Cut at a line. */
export const AC_CHAR_CAP = 10_000;

export type CriteriaSource = "kandryn" | "jira_field" | "jira_description";

export interface AdfNode {
  type?: string;
  text?: string;
  content?: AdfNode[];
  attrs?: Record<string, unknown>;
  marks?: Array<{ type?: string }>;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/**
 * The labels a section heading may carry, by preference. When a description
 * has more than one kind, only the most preferred kind is taken, so a
 * team-wide "Definition of Done" does not pile generic criteria onto an item
 * that has real ones.
 */
const LABEL_RANK: Record<string, number> = {
  "acceptance criteria": 0,
  acceptance: 0,
  ac: 0,
  "definition of done": 1,
  "success criteria": 2,
};

/** The rank of a heading's text, or null when it is not a criteria label. */
export function labelRank(text: string): number | null {
  const t = text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s*:\s*$/, "")
    .toLowerCase();
  return t in LABEL_RANK ? LABEL_RANK[t] : null;
}

// ---------------------------------------------------------------------------
// Inline text
// ---------------------------------------------------------------------------

function inlineText(node: AdfNode): string {
  switch (node.type) {
    case "text":
      return node.text ?? "";
    case "hardBreak":
      return "\n";
    case "mention":
    case "status":
      return typeof node.attrs?.text === "string" ? node.attrs.text : "";
    case "emoji":
      return typeof node.attrs?.text === "string"
        ? node.attrs.text
        : typeof node.attrs?.shortName === "string"
          ? node.attrs.shortName
          : "";
    case "inlineCard":
      return typeof node.attrs?.url === "string" ? node.attrs.url : "";
    case "date": {
      const ts = Number(node.attrs?.timestamp);
      return Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : "";
    }
    default:
      return (node.content ?? []).map(inlineText).join("");
  }
}

/** A paragraph's text split into lines at hard breaks, trimmed, empties kept out. */
function paragraphLines(node: AdfNode): string[] {
  return inlineText(node)
    .split("\n")
    .map((l) => l.replace(/\s+$/, "").replace(/^\s+/, ""))
    .filter((l) => l.length > 0);
}

/** Whether every non-blank text run before the first hard break is bold. */
function firstLineIsBold(node: AdfNode): boolean {
  let sawText = false;
  for (const child of node.content ?? []) {
    if (child.type === "hardBreak") break;
    if (child.type !== "text") continue;
    if ((child.text ?? "").trim() === "") continue;
    sawText = true;
    if (!(child.marks ?? []).some((m) => m.type === "strong")) return false;
  }
  return sawText;
}

// ---------------------------------------------------------------------------
// Blocks to text
// ---------------------------------------------------------------------------

const LISTS = new Set(["bulletList", "orderedList", "taskList", "decisionList"]);
const CONTAINERS = new Set(["panel", "expand", "nestedExpand", "layoutSection", "layoutColumn", "bodiedExtension"]);

/** Render one block to lines. `indent` is used for content nested in a list item. */
function blockLines(node: AdfNode, indent = ""): string[] {
  switch (node.type) {
    case "paragraph":
    case "heading":
      return paragraphLines(node).map((l) => indent + l);
    case "bulletList":
    case "orderedList":
    case "taskList":
    case "decisionList":
      return listLines(node, indent);
    case "codeBlock":
      return inlineText(node)
        .split("\n")
        .filter((l) => l.trim() !== "")
        .map((l) => indent + l.replace(/\s+$/, ""));
    case "table":
      return tableLines(node, indent);
    case "rule":
    case "mediaSingle":
    case "mediaGroup":
    case "media":
      return [];
    default:
      // blockquote, panel, expand and anything unknown: render its children.
      return (node.content ?? []).flatMap((c) => blockLines(c, indent));
  }
}

/**
 * A list keeps its markers. Anything else inside an item (a second paragraph,
 * a nested list) becomes indented lines with no marker, which the splitter
 * reads as a continuation of the item rather than a criterion of its own.
 */
function listLines(list: AdfNode, indent: string): string[] {
  const out: string[] = [];
  const start = Number(list.attrs?.order);
  let n = Number.isInteger(start) && start > 0 ? start : 1;
  const nested = indent !== "";
  for (const item of list.content ?? []) {
    // A nested task list sits beside its items, not inside one.
    if (LISTS.has(item.type ?? "")) {
      out.push(...listLines(item, `${indent}  `));
      continue;
    }
    let marker: string;
    if (nested) marker = "";
    else if (list.type === "orderedList") marker = `${n++}. `;
    else if (list.type === "taskList") marker = item.attrs?.state === "DONE" ? "- [x] " : "- [ ] ";
    else marker = "- ";

    // taskItem and decisionItem hold inline content; listItem holds blocks.
    const lines =
      item.type === "taskItem" || item.type === "decisionItem"
        ? inlineText(item).split("\n")
        : (item.content ?? []).flatMap((c) => (LISTS.has(c.type ?? "") ? listLines(c, "  ") : blockLines(c)));
    const kept = lines.map((l) => l.trim()).filter(Boolean);
    if (kept.length === 0) continue;
    out.push(indent + marker + kept[0]);
    for (const rest of kept.slice(1)) out.push(`${indent}  ${rest}`);
  }
  return out;
}

/** One line per body row, cells joined by " | ". A row of header cells is dropped. */
function tableLines(table: AdfNode, indent: string): string[] {
  const out: string[] = [];
  for (const row of table.content ?? []) {
    if (row.type !== "tableRow") continue;
    const cells = row.content ?? [];
    if (cells.length > 0 && cells.every((c) => c.type === "tableHeader")) continue;
    const texts = cells
      .map((c) =>
        (c.content ?? [])
          .flatMap((b) => blockLines(b))
          .map((l) => l.trim())
          .join(" ")
          .trim(),
      )
      .filter(Boolean);
    if (texts.length > 0) out.push(`${indent}- ${texts.join(" | ")}`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

/** Containers flattened, so a heading inside a panel or an expand is still seen. */
function flatBlocks(nodes: AdfNode[]): AdfNode[] {
  return nodes.flatMap((n) => (CONTAINERS.has(n.type ?? "") ? flatBlocks(n.content ?? []) : [n]));
}

type Opener =
  | { kind: "heading"; level: number; rank: number; rest: string[] }
  | { kind: "label"; rank: number; rest: string[] };

/**
 * Whether a block opens a criteria section:
 *  - a heading whose text is a label;
 *  - a paragraph whose first line is a label and is either all bold or ends
 *    in a colon ("Acceptance Criteria:" is the form Kandryn's own push to Jira
 *    writes, so an item created in Kandryn is read back the same way).
 * `rest` is the paragraph's remaining lines, which belong to the section.
 */
function opener(node: AdfNode): Opener | null {
  if (node.type === "heading") {
    const rank = labelRank(inlineText(node));
    if (rank === null) return null;
    const level = Number(node.attrs?.level);
    return { kind: "heading", level: Number.isInteger(level) ? level : 1, rank, rest: [] };
  }
  if (node.type !== "paragraph") return null;
  const lines = paragraphLines(node);
  if (lines.length === 0) return null;
  const rank = labelRank(lines[0]);
  if (rank === null) return null;
  if (!firstLineIsBold(node) && !/:\s*$/.test(lines[0])) return null;
  return { kind: "label", rank, rest: lines.slice(1) };
}

/** Whether a block ends a section that a bold or colon label opened. */
function endsLabelSection(node: AdfNode): boolean {
  if (node.type === "heading" || node.type === "rule") return true;
  if (node.type !== "paragraph") return false;
  if (opener(node)) return true;
  // A bold line ending in a colon ("Notes:", "Out of scope:") is a sub-heading
  // in the same style. A bold line without one ("Scenario 1: Login") is not.
  const lines = paragraphLines(node);
  return lines.length === 1 && firstLineIsBold(node) && /:\s*$/.test(lines[0]);
}

interface Section {
  rank: number;
  lines: string[];
}

function sections(doc: AdfNode): Section[] {
  const blocks = flatBlocks(doc.content ?? []);
  const found: Section[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const open = opener(blocks[i]);
    if (!open) continue;
    const lines = [...open.rest];
    let j = i + 1;
    for (; j < blocks.length; j++) {
      const b = blocks[j];
      if (open.kind === "heading") {
        if (b.type === "heading") {
          const level = Number(b.attrs?.level);
          if ((Number.isInteger(level) ? level : 1) <= open.level) break;
        }
      } else if (endsLabelSection(b)) {
        break;
      }
      lines.push(...blockLines(b));
    }
    found.push({ rank: open.rank, lines });
    i = j - 1;
  }
  return found.filter((s) => s.lines.length > 0);
}

/**
 * The acceptance criteria section of a Jira description, or null when there
 * is none. Every section with the most preferred label found is taken, in
 * order, joined by a blank line.
 */
export function criteriaFromDescription(description: unknown): string | null {
  if (!isAdfDoc(description)) return null;
  const all = sections(description);
  if (all.length === 0) return null;
  const best = Math.min(...all.map((s) => s.rank));
  const text = all
    .filter((s) => s.rank === best)
    .map((s) => s.lines.join("\n"))
    .join("\n\n");
  return capCriteria(text);
}

// ---------------------------------------------------------------------------
// Custom field
// ---------------------------------------------------------------------------

function isAdfDoc(v: unknown): v is AdfNode {
  return typeof v === "object" && v !== null && !Array.isArray(v) && (v as AdfNode).type === "doc";
}

function optionText(v: unknown): string | null {
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "object" && v !== null) {
    const o = v as { value?: unknown; name?: unknown };
    if (typeof o.value === "string") return o.value.trim() || null;
    if (typeof o.name === "string") return o.name.trim() || null;
  }
  return null;
}

/**
 * The text of a chosen custom field: a rich text field (ADF) read whole, a
 * plain text field as it is, a list of strings or options one per line. Any
 * other shape (a number, a user, a date) gives null, and sync falls back to
 * the description.
 */
export function criteriaFromField(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return capCriteria(value);
  if (isAdfDoc(value)) return capCriteria(flatBlocks(value.content ?? []).flatMap((b) => blockLines(b)).join("\n"));
  if (Array.isArray(value)) {
    const items = value.map(optionText).filter((s): s is string => s !== null);
    return capCriteria(items.map((s) => `- ${s}`).join("\n"));
  }
  const single = optionText(value);
  return single === null ? null : capCriteria(single);
}

/** Trim, collapse blank runs, and cut at the last line that fits the cap. Empty gives null. */
export function capCriteria(text: string): string | null {
  const t = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (t === "") return null;
  if (t.length <= AC_CHAR_CAP) return t;
  const cut = t.slice(0, AC_CHAR_CAP);
  const lastBreak = cut.lastIndexOf("\n");
  return (lastBreak > 0 ? cut.slice(0, lastBreak) : cut).trimEnd();
}

/** The chosen field first, then the description section, else nothing. */
export function resolveJiraCriteria(input: {
  fieldValue?: unknown;
  description?: unknown;
}): { text: string | null; source: CriteriaSource | null } {
  const fromField = criteriaFromField(input.fieldValue);
  if (fromField) return { text: fromField, source: "jira_field" };
  const fromDescription = criteriaFromDescription(input.description);
  if (fromDescription) return { text: fromDescription, source: "jira_description" };
  return { text: null, source: null };
}

// ---------------------------------------------------------------------------
// Merge with what is stored
// ---------------------------------------------------------------------------

export interface StoredCriteria {
  text: string | null;
  source: CriteriaSource | null;
}

/**
 * What a sync stores, given what the item holds and what the tracker said.
 *
 * Jira:
 *  - criteria from Jira replace whatever is stored (Jira is the source of
 *    truth for an item that lives there, as it is for title and description);
 *  - no criteria from Jira clear ones that came from Jira (a team deleted
 *    them), and keep ones entered in Kandryn or of unknown origin.
 * Azure DevOps (unchanged rule, source not recorded):
 *  - criteria from the tracker replace what is stored, with an unknown source;
 *  - none keeps what is stored.
 */
export function mergeCriteria(
  provider: "jira" | "azure-devops",
  prior: StoredCriteria,
  incoming: StoredCriteria,
): StoredCriteria {
  if (provider === "azure-devops") {
    return incoming.text !== null ? { text: incoming.text, source: null } : prior;
  }
  if (incoming.text !== null) return incoming;
  if (prior.source === "jira_field" || prior.source === "jira_description") return { text: null, source: null };
  return prior;
}

// ---------------------------------------------------------------------------
// The field picker
// ---------------------------------------------------------------------------

export interface JiraFieldOption {
  id: string;
  name: string;
}

const FIELD_ID = /^customfield_[0-9]{1,10}$/;

export function isCustomFieldId(id: unknown): id is string {
  return typeof id === "string" && FIELD_ID.test(id);
}

/**
 * The custom fields that can hold criteria, from Jira's GET /rest/api/3/field:
 * text fields (single or multi-line) and lists of strings or options. Names
 * that look like criteria come first, then the rest by name.
 */
export function pickCriteriaFields(raw: unknown): JiraFieldOption[] {
  if (!Array.isArray(raw)) return [];
  const out: JiraFieldOption[] = [];
  const seen = new Set<string>();
  for (const f of raw as Array<Record<string, unknown>>) {
    if (!f || f.custom !== true || !isCustomFieldId(f.id) || typeof f.name !== "string") continue;
    const schema = (f.schema ?? {}) as { type?: unknown; items?: unknown };
    const ok =
      schema.type === "string" ||
      schema.type === "option" ||
      (schema.type === "array" && (schema.items === "string" || schema.items === "option"));
    if (!ok || seen.has(f.id)) continue;
    seen.add(f.id);
    out.push({ id: f.id, name: f.name.trim().slice(0, 120) });
  }
  const likely = (n: string) => /acceptance|criteria|definition of done/i.test(n);
  return out.sort((a, b) => Number(likely(b.name)) - Number(likely(a.name)) || a.name.localeCompare(b.name));
}
