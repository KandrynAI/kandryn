/**
 * How a plan found its candidate files, in words (M-2c). The audit tab used
 * to show the stored value (`code_index`) as it is.
 */
const LABELS: Record<string, string> = {
  graph: "repository graph",
  keyword: "keyword search",
  code_index: "routine index",
};

export function retrievalModeLabel(mode: unknown): string {
  return typeof mode === "string" && mode in LABELS ? LABELS[mode] : "not recorded";
}
