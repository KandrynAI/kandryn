/**
 * Moving a personal project into a workspace (TA-8).
 *
 * Nobody can create a personal project any more; the ones that exist keep
 * working for their creator alone. This is the one way out: the creator, who
 * must be an admin of the target workspace, moves it in with one explicit,
 * audited action. Afterwards it is an ordinary shared project and follows
 * every workspace rule, including spending the workspace's connections and
 * never the creator's. So the move is refused, and nothing changes, unless the
 * workspace already holds every connection the project needs:
 *   - model credentials (every project runs agents);
 *   - the tracker its binding names (Jira or Azure DevOps);
 *   - repository access for the provider of each connected repository.
 * The check is the resolver itself (projectCredentials.ts), asked about the
 * project as it would be after the move, so "connected" means exactly what a
 * run on the moved project would find.
 */
import { and, eq, ne, or, isNull } from "drizzle-orm";
import { db, projectsTable, repositoriesTable } from "@workspace/db";
import { isShared } from "./accessCore.js";
import type { CredentialKind, CredentialProject } from "./projectCredentialsCore.js";
import { resolveProjectCredential } from "./projectCredentials.js";
import type { FailureCode } from "./failureCopy.js";

export type MoveRefusal = { ok: false; code: FailureCode; status: number; missing?: CredentialKind[] };
export type MoveResult = { ok: true; fromTeamId: number | null } | MoveRefusal;

/** Which connections the project would be missing in the workspace. Values never leave the resolver. */
export async function missingForMove(
  project: CredentialProject,
  teamId: number,
  actorUserId: string,
): Promise<CredentialKind[]> {
  const after: CredentialProject = { ...project, teamId, visibility: "team" };
  const actor = { userId: actorUserId };
  const missing: CredentialKind[] = [];
  if ((await resolveProjectCredential(after, { kind: "model" }, actor)).refusal) missing.push("model");
  if (project.plmProvider === "jira" || project.plmProvider === "azure-devops") {
    if ((await resolveProjectCredential(after, { kind: "tracker" }, actor)).refusal) missing.push("tracker");
  }
  const providers = new Set(
    (
      await db.select({ provider: repositoriesTable.provider }).from(repositoriesTable).where(eq(repositoriesTable.projectId, project.id))
    ).map((r) => r.provider),
  );
  for (const provider of providers) {
    const res = await resolveProjectCredential(after, { kind: "repository", provider }, actor);
    if (res.refusal && !missing.includes("repository")) missing.push("repository");
  }
  return missing;
}

/**
 * The move. The caller has already been shown to be the project's creator and
 * an admin of `teamId` (the route checks both). Conditional on the project
 * still being personal, so two moves at once make one change.
 */
export async function moveProjectToWorkspace(
  projectId: number,
  teamId: number,
  actorUserId: string,
): Promise<MoveResult> {
  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
  if (!project) return { ok: false, code: "project_move_not_allowed", status: 404 };
  if (isShared(project)) return { ok: false, code: "project_move_already_shared", status: 409 };
  if (project.userId !== actorUserId) return { ok: false, code: "project_move_not_allowed", status: 403 };

  const missing = await missingForMove(project, teamId, actorUserId);
  if (missing.length > 0) return { ok: false, code: "project_move_missing_connection", status: 409, missing };

  if (project.plmProjectKey != null) {
    const [dup] = await db
      .select({ id: projectsTable.id })
      .from(projectsTable)
      .where(
        and(
          eq(projectsTable.teamId, teamId),
          eq(projectsTable.visibility, "team"),
          eq(projectsTable.plmProvider, project.plmProvider),
          eq(projectsTable.plmProjectKey, project.plmProjectKey),
          ne(projectsTable.id, project.id),
        ),
      )
      .limit(1);
    if (dup) return { ok: false, code: "project_move_duplicate", status: 409 };
  }

  const moved = await db
    .update(projectsTable)
    .set({ teamId, visibility: "team" })
    .where(and(eq(projectsTable.id, projectId), or(ne(projectsTable.visibility, "team"), isNull(projectsTable.teamId))))
    .returning({ id: projectsTable.id });
  if (moved.length === 0) return { ok: false, code: "project_move_already_shared", status: 409 };
  return { ok: true, fromTeamId: project.teamId };
}
