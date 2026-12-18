/**
 * Workspace editions (ED-1): THE one place the server reads teams.edition.
 *
 * What an edition turns on lives in shared/types/edition.ts. Whether a feature
 * is on for a project is `isFeatureOnForProject`, decided from the PROJECT's
 * own workspace: never the actor's active workspace, never the creator's. A
 * personal project has no governing workspace (`governingTeamId`), so it is
 * always Standard, whatever workspace its creator is in.
 *
 * Nothing here writes the edition. A new workspace takes
 * `newWorkspaceEdition()` at its birth; after that only Kandryn's operator
 * changes it, with scripts/set-edition. edition.guard.test.ts fails the build
 * on a read of the column outside this file, or a write anywhere in src/.
 */
import { eq, inArray } from "drizzle-orm";
import { db, projectsTable, teamsTable } from "@workspace/db";
import {
  DEFAULT_EDITION,
  editionFromSetting,
  editionHasFeature,
  mActionAllowed,
  mGenerationState,
  parseEdition,
  type Edition,
  type EditionFeature,
  type MAction,
  type MGenerationState,
} from "../../../../shared/types/edition.js";
import { isMProfile } from "../../../../shared/types/stack.js";
import { describeFailure, type FailureCopy } from "./failureCopy.js";
import { governingTeamId } from "./accessCore.js";
import { logger } from "../lib/logger.js";

let warnedBadDefault = false;

/**
 * The edition a workspace is born with: DEFAULT_WORKSPACE_EDITION when it names
 * an edition, else Standard. A value that is set but unknown is logged once
 * (the name of the setting, never its value) and read as Standard.
 */
export function newWorkspaceEdition(env: NodeJS.ProcessEnv = process.env): Edition {
  const { edition, invalid } = editionFromSetting(env.DEFAULT_WORKSPACE_EDITION);
  if (invalid && !warnedBadDefault) {
    warnedBadDefault = true;
    logger.warn("DEFAULT_WORKSPACE_EDITION is not a known edition; new workspaces are Standard");
  }
  return edition;
}

/** The edition of a workspace row already loaded (for what the server sends about it). */
export function editionOfTeamRow(team: { edition?: unknown }): Edition {
  return parseEdition(team.edition);
}

/** One workspace's edition; a workspace that does not exist reads as Standard. */
export async function workspaceEdition(teamId: number): Promise<Edition> {
  const [row] = await db.select({ edition: teamsTable.edition }).from(teamsTable).where(eq(teamsTable.id, teamId));
  return parseEdition(row?.edition);
}

/** Editions for several workspaces at once (the switcher). Missing ids are absent. */
export async function workspaceEditions(teamIds: number[]): Promise<Map<number, Edition>> {
  const out = new Map<number, Edition>();
  if (teamIds.length === 0) return out;
  const rows = await db
    .select({ id: teamsTable.id, edition: teamsTable.edition })
    .from(teamsTable)
    .where(inArray(teamsTable.id, teamIds));
  for (const r of rows) out.set(r.id, parseEdition(r.edition));
  return out;
}

/**
 * The edition that governs a project: its own workspace's when it is shared,
 * Standard when it is personal or does not exist.
 */
export async function projectEdition(projectId: number): Promise<Edition> {
  const [project] = await db
    .select({ teamId: projectsTable.teamId, visibility: projectsTable.visibility })
    .from(projectsTable)
    .where(eq(projectsTable.id, projectId));
  if (!project) return DEFAULT_EDITION;
  const teamId = governingTeamId(project);
  if (teamId == null) return DEFAULT_EDITION;
  return workspaceEdition(teamId);
}

/**
 * Is this feature on for this project? The one question later edition
 * features ask, and the only way they may ask it.
 */
export async function isFeatureOnForProject(projectId: number, feature: EditionFeature): Promise<boolean> {
  return editionHasFeature(await projectEdition(projectId), feature);
}

/**
 * The governing workspace's edition and its operator switch "M generation"
 * (M-3a), for a project. A personal or missing project reads as Standard with
 * the switch off.
 */
async function projectMSettings(projectId: number): Promise<{ edition: Edition; mGeneration: boolean }> {
  const [project] = await db
    .select({ teamId: projectsTable.teamId, visibility: projectsTable.visibility })
    .from(projectsTable)
    .where(eq(projectsTable.id, projectId));
  const teamId = project ? governingTeamId(project) : null;
  if (teamId == null) return { edition: DEFAULT_EDITION, mGeneration: false };
  const [row] = await db
    .select({ edition: teamsTable.edition, mGeneration: teamsTable.mGeneration })
    .from(teamsTable)
    .where(eq(teamsTable.id, teamId));
  return { edition: parseEdition(row?.edition), mGeneration: row?.mGeneration === true };
}

/**
 * May model work run on an M repository in this project? (M-1, M-3a)
 * Decided from the project's own workspace: its edition must turn on the M
 * language pack, and either the code switch in shared/types/edition.ts or the
 * workspace's operator switch must be on. A project that does not exist, or a
 * personal one, has no M support.
 */
export async function mGenerationStateForProject(projectId: number | null | undefined): Promise<MGenerationState> {
  if (projectId == null) return mGenerationState(false);
  const { edition, mGeneration } = await projectMSettings(projectId);
  return mGenerationState(editionHasFeature(edition, "m_language_pack"), mGeneration);
}

/**
 * THE one answer to "can this project run M generation" (M-3a). Every M
 * refusal asks it, through `mGenerationRefusal`.
 */
export async function canRunMGeneration(projectId: number | null | undefined): Promise<boolean> {
  return (await mGenerationStateForProject(projectId)) === "ready";
}

/**
 * The refusal for anything that would send a repository's code to a model,
 * when that repository is M and the work may not run; null otherwise
 * (including every repository that is not M). The one check every such route
 * and service makes, server side: a hidden button is not the protection.
 *
 * While M generation cannot run for the project, every action is refused as
 * in M-1. Once it can, the actions outside M_ALLOWED_ACTIONS are still
 * refused, with `m_action_unavailable`.
 */
export async function mGenerationRefusal(
  projectId: number | null | undefined,
  stackProfile: unknown,
  action: MAction,
): Promise<FailureCopy | null> {
  if (!isMProfile(stackProfile)) return null;
  const state = await mGenerationStateForProject(projectId);
  if (state === "not_enabled") return describeFailure("m_not_enabled");
  if (state === "not_ready") return describeFailure("m_generation_unavailable");
  return mActionAllowed(action) ? null : describeFailure("m_action_unavailable");
}
