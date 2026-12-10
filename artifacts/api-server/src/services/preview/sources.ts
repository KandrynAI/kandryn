/**
 * A changed file's text before the change, rebuilt from what is already
 * stored, with no Git call.
 *
 * `suggestion_files.diff` is computed by `diffService.computeFileDiff` with
 * full context (`FULL_CONTEXT = 1_000_000`), so every unchanged line of the
 * file is in it. The old file is therefore the context lines and the deleted
 * lines, in order; the new file is `content`. A create has no old file. An
 * edit written before diffs were stored (0024) has nothing to rebuild from and
 * reads as null, which callers treat as "not available", never as empty.
 *
 * Pure. Never throws.
 */

interface StoredDiffLine {
  type?: unknown;
  content?: unknown;
}

/** The old text of an edited file, or null when it cannot be rebuilt. */
export function rebuildBefore(op: string, diff: unknown): string | null {
  try {
    if (op === "create") return "";
    if (op !== "edit" || !Array.isArray(diff) || diff.length === 0) return null;
    const lines: string[] = [];
    for (const hunk of diff as Array<{ lines?: unknown }>) {
      if (!hunk || !Array.isArray(hunk.lines)) return null;
      for (const line of hunk.lines as StoredDiffLine[]) {
        if (typeof line?.content !== "string") return null;
        if (line.type === "context" || line.type === "del") lines.push(line.content);
      }
    }
    return lines.join("\n");
  } catch {
    return null;
  }
}
