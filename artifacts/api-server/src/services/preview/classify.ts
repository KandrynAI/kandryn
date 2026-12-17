/**
 * The change-preview classifier (PV-1): which kinds of change a suggestion
 * contains.
 *
 * Pure. No database, no network, no model, no process. Customer file content
 * is read as TEXT and matched with regular expressions; nothing in this module
 * imports, requires, evaluates or executes any of it, which is the same rule
 * the UI style extractor follows (0042) and for the same reason.
 *
 * Never throws. A malformed input returns an empty result, because a run must
 * be able to succeed with the preview entirely broken.
 */

import type {
  ChangePreviewFile,
  ChangePreviewIgnored,
  ChangePreviewKind,
  ChangePreviewKindName,
  ChangePreviewOp,
} from "../../../../../shared/types/changePreview.js";
import { CHANGE_PREVIEW_KIND_ORDER } from "../../../../../shared/types/changePreview.js";
import type { StackProfile } from "../../stack/detector.js";
import {
  BEHAVIOR_RULE,
  behaviorRuleFor,
  DATABASE_MIGRATION_RULE_IDS,
  IGNORE_RULES,
  REAL_ENV_FILE,
  RULES_BY_KIND,
  STYLE_ONLY_EXT,
  type RuleFile,
} from "./classifyRules.js";

/**
 * How much of a file's text any rule may see.
 *
 * 64 KB. Every content signal the rule tables look for — a controller
 * attribute, `migrationBuilder.`, `op.create_table`, `urlpatterns`, an
 * `openapi:` key, a DDL verb — appears in the first few kilobytes of a
 * hand-written file in practice, and this is a classification, not a parse:
 * the UI style extractor reads up to 200 KB per file because it builds an AST,
 * which this does not. Past the cap a file is classified by PATH ALONE, and
 * never dropped.
 */
export const CONTENT_SCAN_CAP = 64_000;

/** One changed file, as `suggestion_files` stores it. */
export interface ClassifyFileInput {
  filePath: string;
  op: ChangePreviewOp;
  /** Resolved content. Empty for a delete. */
  content?: string | null;
}

export interface ClassifyResult {
  kinds: ChangePreviewKind[];
  ignored: ChangePreviewIgnored[];
  unclassified: string[];
  /** Paths whose content exceeded the cap and were classified by path alone. */
  cappedPaths: string[];
}

const EMPTY: ClassifyResult = { kinds: [], ignored: [], unclassified: [], cappedPaths: [] };

/** Normalise a path: forward slashes, no leading "./" or "/". */
function normalisePath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\.?\//, "");
}

function prepareFile(input: ClassifyFileInput, stack: StackProfile | null): RuleFile | null {
  if (typeof input?.filePath !== "string" || input.filePath.trim() === "") return null;
  const op: ChangePreviewOp =
    input.op === "create" || input.op === "edit" || input.op === "delete" ? input.op : "edit";

  const path = normalisePath(input.filePath);
  const lower = path.toLowerCase();
  const segments = lower.split("/");
  const base = path.slice(path.lastIndexOf("/") + 1);
  const baseLower = base.toLowerCase();
  const dot = baseLower.lastIndexOf(".");
  const ext = dot > 0 ? baseLower.slice(dot) : "";

  const rawContent = typeof input.content === "string" ? input.content : "";
  // A real environment file's VALUES are never read, only its path. A committed
  // template is fine, but telling them apart is this one line's whole job.
  const secretFile = REAL_ENV_FILE.test(baseLower);
  const overCap = rawContent.length > CONTENT_SCAN_CAP;
  const content = secretFile || op === "delete" ? "" : rawContent.slice(0, CONTENT_SCAN_CAP);

  return {
    path,
    lower,
    base,
    baseLower,
    ext,
    segments,
    op,
    content,
    // A delete, a secret file and an over-cap file are all classified by path
    // alone. `hasContent` is what every content rule guards on.
    hasContent: content.length > 0 && !overCap,
    stack,
  };
}

const PATH_EXCLUSIONS = new Set(["ignore.test", "ignore.docs", "ignore.lockfile"]);

/**
 * The ignore reason a path alone earns when it is a test, a document or a
 * lockfile ("test file", "documentation", "lockfile"), else null. The same
 * rules the classifier ignores those files by, for a later step that must
 * never send one (the behavior table).
 */
export function excludedByPath(path: string): string | null {
  const f = prepareFile({ filePath: path, op: "edit", content: "" }, null);
  if (!f) return null;
  return IGNORE_RULES.find((r) => PATH_EXCLUSIONS.has(r.id) && safeMatch(r.match, f))?.reason ?? null;
}

const LIST_EXCLUSIONS = new Set(["ignore.lockfile", "ignore.generated"]);

/**
 * The reason a path is left out of the file list a generating agent is shown
 * ("lockfile", "generated or vendored file"), else null. Tests and documents
 * stay in that list, because an agent may well need to edit one.
 */
export function excludedFromFileList(path: string): string | null {
  const f = prepareFile({ filePath: path, op: "edit", content: "" }, null);
  if (!f) return null;
  return IGNORE_RULES.find((r) => LIST_EXCLUSIONS.has(r.id) && safeMatch(r.match, f))?.reason ?? null;
}

/**
 * Classify a suggestion's change set.
 *
 * A file may appear under more than one kind — a controller is an API change
 * and a behavior change at once. Within a kind the FIRST matching rule wins, so
 * the stored rule id is deterministic.
 */
export function classifyChange(
  files: ClassifyFileInput[] | null | undefined,
  stack?: StackProfile | null,
): ClassifyResult {
  try {
    if (!Array.isArray(files) || files.length === 0) return { ...EMPTY };

    const byKind = new Map<ChangePreviewKindName, ChangePreviewFile[]>();
    const ignored: ChangePreviewIgnored[] = [];
    const unclassified: string[] = [];
    const cappedPaths: string[] = [];

    for (const raw of files) {
      const f = prepareFile(raw, stack ?? null);
      if (!f) continue;

      const rawLength = typeof raw.content === "string" ? raw.content.length : 0;
      if (rawLength > CONTENT_SCAN_CAP) cappedPaths.push(f.path);

      const ignoreRule = IGNORE_RULES.find((r) => safeMatch(r.match, f));
      if (ignoreRule) {
        ignored.push({ path: f.path, reason: ignoreRule.reason });
        continue;
      }

      let matchedAny = false;
      let isSchemaChange = false;

      for (const { kind, rules } of RULES_BY_KIND) {
        const rule = rules.find((r) => safeMatch(r.match, f));
        if (!rule) continue;
        matchedAny = true;
        if (kind === "database" && DATABASE_MIGRATION_RULE_IDS.has(rule.id)) isSchemaChange = true;
        push(byKind, kind, { path: f.path, op: f.op, rule: rule.id, ...(rule.weak ? { weak: true } : {}) });
      }

      // Behavior last, and never for a schema change or a styling-only file.
      // In an M repository a .m file is an M routine (M-1); elsewhere the general rule.
      const behaviorRule = behaviorRuleFor(f);
      if (!isSchemaChange && !STYLE_ONLY_EXT.has(f.ext) && safeMatch(behaviorRule.match, f)) {
        matchedAny = true;
        push(byKind, "behavior", { path: f.path, op: f.op, rule: behaviorRule.id });
      }

      if (!matchedAny) unclassified.push(f.path);
    }

    const kinds: ChangePreviewKind[] = CHANGE_PREVIEW_KIND_ORDER.filter((k) => (byKind.get(k) ?? []).length > 0).map(
      (kind) => ({ kind, files: byKind.get(kind) ?? [], detail: null }),
    );

    return { kinds, ignored, unclassified, cappedPaths };
  } catch {
    // Bad input is not a run failure. The caller records "failed" and the run
    // carries on untouched.
    return { ...EMPTY };
  }
}

function push(
  map: Map<ChangePreviewKindName, ChangePreviewFile[]>,
  kind: ChangePreviewKindName,
  file: ChangePreviewFile,
): void {
  const list = map.get(kind);
  if (list) list.push(file);
  else map.set(kind, [file]);
}

/** One bad regex or one odd string must not take the whole classification down. */
function safeMatch(match: (f: RuleFile) => boolean, f: RuleFile): boolean {
  try {
    return match(f) === true;
  } catch {
    return false;
  }
}
