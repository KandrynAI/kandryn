// Pure display rules for workspaces and personal projects (TA-8), kept out of
// the .tsx files so they can be tested.

import { editionLabel } from "../../../../shared/types/edition.ts";

/**
 * The label beside a workspace name for its edition (ED-1): "VistA edition"
 * for a VistA workspace, null (show nothing) for Standard, a missing value or
 * anything the app does not know. The words come from shared/types/edition.ts.
 */
export function workspaceEditionLabel(edition: unknown): string | null {
  return editionLabel(edition);
}

/** The word every list shows beside a project that is not shared with a workspace. */
export const PERSONAL_LABEL = "Personal";

/** A project's name as a list or select shows it: personal ones say so. */
export function projectListLabel(p: { name: string; personal?: boolean }): string {
  return p.personal ? `${p.name} (${PERSONAL_LABEL})` : p.name;
}

/** The switcher appears only for a person in more than one workspace. */
export function showWorkspaceSwitcher(workspaces: readonly unknown[] | undefined): boolean {
  return (workspaces?.length ?? 0) > 1;
}

/** The connections a move can be missing (the server's kinds), in words. */
const MISSING_WORDS: Record<string, string> = {
  model: "Agent model keys",
  tracker: "Tracker (Jira or Azure DevOps)",
  repository: "Repository access",
};

/** Names for the server's `missing` list; an unknown kind is skipped, never echoed. */
export function missingConnectionNames(missing: unknown): string[] {
  if (!Array.isArray(missing)) return [];
  return missing.flatMap((k) => (typeof k === "string" && MISSING_WORDS[k] ? [MISSING_WORDS[k]] : []));
}

/**
 * What the move section says, decided from the viewer's own workspace and role.
 * Only a personal project's creator can open its settings, so the creator is
 * the viewer; the server re-checks both rules.
 */
export type MoveOffer =
  | { kind: "none" }
  | { kind: "no_workspace" }
  | { kind: "not_admin"; workspace: string }
  | { kind: "offer"; workspace: string; teamId: number };

export function moveOffer(
  project: { personal?: boolean } | null,
  team: { id: number; name: string } | null,
  isAdmin: boolean,
): MoveOffer {
  if (!project?.personal) return { kind: "none" };
  if (!team) return { kind: "no_workspace" };
  if (!isAdmin) return { kind: "not_admin", workspace: team.name };
  return { kind: "offer", workspace: team.name, teamId: team.id };
}
