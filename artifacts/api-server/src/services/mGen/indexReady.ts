/**
 * An M run needs its routine index (M-3c). Run 53 started two minutes before
 * the index build began and failed in a way that named neither cause nor
 * remedy; the planner and the context step both read the index, so an M run
 * without one is a run generating blind.
 *
 * The rule is the repository page's own state (`codeIndexSummary`): only
 * `built` lets an M run start, or a rebuild over a complete earlier index. Building (or not yet started), failed and
 * partial each refuse with their own sentence. Every other repository is
 * untouched: the index does not apply to it, so there is nothing to refuse.
 */
import type { FailureCode } from "../failureCopy.js";
import { codeIndexSummary, type CodeIndexView } from "../codeIndexService.js";

export type MIndexRefusal = Extract<FailureCode, "m_index_building" | "m_index_failed" | "m_index_partial">;

/** Pure: the refusal for an index state, or null when an M run may start. */
export function mIndexRefusalFor(view: CodeIndexView): MIndexRefusal | null {
  if (!view.applicable) return null;
  switch (view.state) {
    case "built":
      return null;
    case "failed":
      return "m_index_failed";
    case "partial":
      return "m_index_partial";
    case "building":
      // A rebuild over a complete earlier index (the default branch moved):
      // the earlier index still serves the run.
      return view.index && view.index.failedFiles === 0 ? null : "m_index_building";
    default:
      // building, or queued and not yet started, or never built
      return "m_index_building";
  }
}

/** The refusal for a repository, read from its index builds. */
export async function mIndexRefusal(repo: {
  id: number;
  userId: string;
  projectId: number | null;
  stackProfile: unknown;
}): Promise<MIndexRefusal | null> {
  return mIndexRefusalFor(await codeIndexSummary(repo));
}
