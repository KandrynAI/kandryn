/**
 * The one resolver for a project's outbound work (TA-3): given a project and a
 * kind of credential, the connection to use, or a refusal. Rules and copy in
 * the pure projectCredentialsCore.ts.
 *
 * Every project-scoped call site goes through `resolveProjectCredential`.
 * `projectCredentials.guard.test.ts` fails the build when a file reads a
 * credential by user id any other way.
 *
 * Nothing here logs, returns or throws a credential value. A refusal carries a
 * fixed sentence and action from failureCopy.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, projectsTable, repositoriesTable, teamMembersTable } from "@workspace/db";
import { copyUserConfigsToTeam, getConfigs, getTeamConfigs, type ConfigKey } from "./configService.js";
import { GIT_CONNECTION_KEYS, resolveGitCreds, resolveWorkspaceGitCreds } from "./gitToken.js";
import {
  canUseKandrynAgents,
  MODEL_CONNECTION_KEYS,
  platformAvailable,
  resolveModelKeys,
  resolveWorkspaceModelKeys,
} from "./modelKey.js";
import { getWorkspaceSettings } from "./workspaceSettings.js";
import {
  CONNECTIONS,
  credentialScope,
  DOCUMENTATION_KEYS,
  isComplete,
  missingConnection,
  TRACKER_KEYS,
  trackerConnection,
  type CredentialProject,
  type ConnectionName,
  type CredentialKind,
  type CredentialScope,
  type DocumentationConnection,
} from "./projectCredentialsCore.js";
import { describeFailure, type FailureCopy } from "./failureCopy.js";
import type { GitTokenSource, RunKeySource } from "../../../../shared/types/agentKey.js";

export type { CredentialProject, CredentialScope } from "./projectCredentialsCore.js";
export { ConnectionMissingError } from "./projectCredentialsCore.js";

/** The project row the rule reads, or null when it does not exist. */
export async function loadCredentialProject(projectId: number): Promise<CredentialProject | null> {
  const [row] = await db
    .select({
      id: projectsTable.id,
      userId: projectsTable.userId,
      teamId: projectsTable.teamId,
      visibility: projectsTable.visibility,
      plmProvider: projectsTable.plmProvider,
    })
    .from(projectsTable)
    .where(eq(projectsTable.id, projectId));
  return row ?? null;
}

/**
 * The project a row's outbound work is charged to: its own project. A row with
 * no project (a repository from before 0020, a legacy task) has no workspace,
 * so it is its creator's own.
 */
export async function credentialProjectOf(row: {
  userId: string;
  projectId: number | null;
}): Promise<CredentialProject> {
  const project = row.projectId != null ? await loadCredentialProject(row.projectId) : null;
  return project ?? { id: 0, userId: row.userId, teamId: null, visibility: null, plmProvider: null };
}

/** A repository's project. */
export const credentialProjectForRepository = credentialProjectOf;
/** A run's project. */
export const credentialProjectForRun = credentialProjectOf;

/** Who is reading the refusal, when someone is. Background work passes nothing. */
export interface CredentialActor {
  userId: string;
}

async function actorIsAdmin(scope: CredentialScope, actor: CredentialActor | null | undefined): Promise<boolean> {
  if (!actor) return false;
  if (scope.type === "personal") return actor.userId === scope.userId;
  // The actor's role in the PROJECT's workspace, never their active one.
  const [row] = await db
    .select({ role: teamMembersTable.role })
    .from(teamMembersTable)
    .where(and(eq(teamMembersTable.teamId, scope.teamId), eq(teamMembersTable.userId, actor.userId)));
  return row?.role === "admin";
}

interface Resolved {
  scope: CredentialScope;
  /** Null when the work may go ahead; otherwise the fixed refusal to show. */
  refusal: FailureCopy | null;
  /** The reader's role in the project's workspace (the creator on a project that is not shared). */
  actorIsAdmin: boolean;
}

export interface ModelCredential extends Resolved {
  anthropic: string | undefined;
  openai: string | undefined;
  source: RunKeySource;
}

export interface RepositoryCredential extends Resolved {
  githubToken: string | undefined;
  azureReposToken: string | undefined;
  source: GitTokenSource;
}

export interface TrackerCredential extends Resolved {
  jira: { domain: string; email: string; token: string } | null;
  azureDevOps: { org: string; pat: string; project: string | undefined } | null;
  /** The Aegis issue-type preference held beside the tracker. Not a secret. */
  aegisIssueType: string;
}

export interface DocumentationCredential extends Resolved {
  confluence: { domain: string; email: string; token: string; spaceKey: string } | null;
  notion: { token: string; parentPage: string } | null;
}

export type CredentialRequest =
  /** `need: "anthropic"` refuses without that key; otherwise either key is enough. */
  | { kind: "model"; need?: "anthropic" }
  /** `write` refuses a project that is not shared too, as gitWriteRefusal always did. */
  | { kind: "repository"; provider: string | null; write?: boolean }
  | { kind: "tracker" }
  | { kind: "documentation"; target: DocumentationConnection };

export function resolveProjectCredential(
  project: CredentialProject,
  request: { kind: "model"; need?: "anthropic" },
  actor?: CredentialActor | null,
): Promise<ModelCredential>;
export function resolveProjectCredential(
  project: CredentialProject,
  request: { kind: "repository"; provider: string | null; write?: boolean },
  actor?: CredentialActor | null,
): Promise<RepositoryCredential>;
export function resolveProjectCredential(
  project: CredentialProject,
  request: { kind: "tracker" },
  actor?: CredentialActor | null,
): Promise<TrackerCredential>;
export function resolveProjectCredential(
  project: CredentialProject,
  request: { kind: "documentation"; target: DocumentationConnection },
  actor?: CredentialActor | null,
): Promise<DocumentationCredential>;
export async function resolveProjectCredential(
  project: CredentialProject,
  request: CredentialRequest,
  actor?: CredentialActor | null,
): Promise<ModelCredential | RepositoryCredential | TrackerCredential | DocumentationCredential> {
  const scope = credentialScope(project);
  const isAdmin = await actorIsAdmin(scope, actor);
  const refuse = (missing: boolean): FailureCopy | null =>
    missing ? missingConnection(request.kind, scope, isAdmin) : null;

  switch (request.kind) {
    case "model": {
      const keys =
        scope.type === "workspace"
          ? await resolveWorkspaceModelKeys(scope.teamId, project.userId)
          : await resolveModelKeys(scope.userId);
      const missing = request.need === "anthropic" ? !keys.anthropic : !keys.anthropic && !keys.openai;
      return { ...keys, scope, actorIsAdmin: isAdmin, refusal: refuse(missing) };
    }
    case "repository": {
      const creds =
        scope.type === "workspace"
          ? await resolveWorkspaceGitCreds(scope.teamId)
          : await resolveGitCreds(scope.userId);
      const token = request.provider === "azure-repos" ? creds.azureReposToken : creds.githubToken;
      // A shared project is refused for a read as well as a write: reading
      // anonymously is not the workspace's connection. A project that is not
      // shared keeps the old rule, where only a write needs a token.
      const missing = !token && (scope.type === "workspace" || request.write === true);
      return {
        githubToken: creds.githubToken,
        azureReposToken: creds.azureReposToken,
        source: creds.source,
        scope,
        actorIsAdmin: isAdmin,
        refusal: refuse(missing),
      };
    }
    case "tracker": {
      const keys = [
        ...TRACKER_KEYS.jira,
        ...TRACKER_KEYS.azure_devops,
        "AZURE_DEVOPS_PROJECT",
        "AEGIS_JIRA_ISSUE_TYPE",
      ] as ConfigKey[];
      const c = await readScope(scope, keys);
      const jira = isComplete(c, TRACKER_KEYS.jira)
        ? { domain: c.JIRA_DOMAIN!, email: c.JIRA_EMAIL!, token: c.JIRA_API_TOKEN! }
        : null;
      const azureDevOps = isComplete(c, TRACKER_KEYS.azure_devops)
        ? { org: c.AZURE_DEVOPS_ORG!, pat: c.AZURE_DEVOPS_PAT!, project: c.AZURE_DEVOPS_PROJECT || undefined }
        : null;
      const needed = trackerConnection(project.plmProvider);
      const missing = needed === "jira" ? jira == null : azureDevOps == null;
      const pref = c.AEGIS_JIRA_ISSUE_TYPE;
      return {
        jira,
        azureDevOps,
        aegisIssueType: pref === "bug" || pref === "subtask" ? pref : "smart",
        scope,
        actorIsAdmin: isAdmin,
        refusal: refuse(missing),
      };
    }
    case "documentation": {
      const keys = [...DOCUMENTATION_KEYS.confluence, ...DOCUMENTATION_KEYS.notion] as ConfigKey[];
      const c = await readScope(scope, keys);
      const confluence = isComplete(c, DOCUMENTATION_KEYS.confluence)
        ? {
            domain: c.CONFLUENCE_DOMAIN!,
            email: c.CONFLUENCE_EMAIL!,
            token: c.CONFLUENCE_API_TOKEN!,
            spaceKey: c.CONFLUENCE_SPACE_KEY!,
          }
        : null;
      const notion = isComplete(c, DOCUMENTATION_KEYS.notion)
        ? { token: c.NOTION_API_TOKEN!, parentPage: c.NOTION_PARENT_PAGE! }
        : null;
      const missing = request.target === "confluence" ? confluence == null : notion == null;
      return { confluence, notion, scope, actorIsAdmin: isAdmin, refusal: refuse(missing) };
    }
  }
}

/** One scope's values, never both: a workspace's own, or the creator's own. */
async function readScope(scope: CredentialScope, keys: ConfigKey[]): Promise<Partial<Record<ConfigKey, string>>> {
  return scope.type === "workspace" ? getTeamConfigs(scope.teamId, keys) : getConfigs(scope.userId, keys);
}

// --- the workspace's connections list, and moving one in (TA-3) -------------

/** The stored field names of each connection. Names only. */
const CONNECTION_KEYS: Record<ConnectionName, { required: readonly ConfigKey[]; optional: readonly ConfigKey[] }> = {
  anthropic: { required: MODEL_CONNECTION_KEYS.anthropic, optional: [] },
  openai: { required: MODEL_CONNECTION_KEYS.openai, optional: [] },
  github: { required: GIT_CONNECTION_KEYS.github, optional: [] },
  azure_repos: { required: GIT_CONNECTION_KEYS.azure_repos, optional: [] },
  jira: { required: TRACKER_KEYS.jira, optional: ["AEGIS_JIRA_ISSUE_TYPE"] },
  azure_devops: { required: TRACKER_KEYS.azure_devops, optional: ["AZURE_DEVOPS_PROJECT"] },
  confluence: { required: DOCUMENTATION_KEYS.confluence, optional: [] },
  notion: { required: DOCUMENTATION_KEYS.notion, optional: [] },
};

export interface WorkspaceConnection {
  connection: ConnectionName;
  kind: CredentialKind;
  label: string;
  /** The workspace holds it (for an agent connection: or Kandryn provides it). */
  present: boolean;
  /** Present because the workspace runs on Kandryn's agents, not its own keys. */
  providedByKandryn: boolean;
  /** Shared projects that need it today; null for a documentation tool, which is used only when someone sends a runbook there. */
  neededBy: number | null;
  /** The reading admin holds a complete copy under My account, so it can be moved. */
  canMoveOwn: boolean;
}

/**
 * Which connections this workspace has and which it is missing, for the
 * workspace's admins. Every answer is a yes, a no or a count: values are
 * decrypted only to test that they are not blank, and never leave here.
 */
export async function workspaceConnections(teamId: number, adminUserId: string): Promise<WorkspaceConnection[]> {
  const projects = await db
    .select({ id: projectsTable.id, plmProvider: projectsTable.plmProvider })
    .from(projectsTable)
    .where(and(eq(projectsTable.teamId, teamId), eq(projectsTable.visibility, "team")));
  const ids = projects.map((p) => p.id);
  const repos = ids.length
    ? await db
        .select({ provider: repositoriesTable.provider })
        .from(repositoriesTable)
        .where(inArray(repositoriesTable.projectId, ids))
    : [];
  const allKeys = Object.values(CONNECTION_KEYS).flatMap((k) => k.required) as ConfigKey[];
  const [team, own, settings, entitled] = await Promise.all([
    getTeamConfigs(teamId, allKeys),
    getConfigs(adminUserId, allKeys),
    getWorkspaceSettings(teamId),
    canUseKandrynAgents(adminUserId),
  ]);
  const kandryn = settings.agentKeySource === "kandryn" && platformAvailable() && entitled;
  const needed: Record<ConnectionName, number | null> = {
    anthropic: projects.length,
    openai: projects.length,
    github: repos.filter((r) => r.provider === "github").length,
    azure_repos: repos.filter((r) => r.provider === "azure-repos").length,
    jira: projects.filter((p) => p.plmProvider === "jira").length,
    azure_devops: projects.filter((p) => p.plmProvider === "azure-devops").length,
    confluence: null,
    notion: null,
  };
  return CONNECTIONS.map((c) => {
    const keys = CONNECTION_KEYS[c.connection].required;
    const held = isComplete(team, keys);
    const viaKandryn = c.kind === "model" && kandryn;
    return {
      connection: c.connection,
      kind: c.kind,
      label: c.label,
      present: held || viaKandryn,
      providedByKandryn: viaKandryn && !held,
      neededBy: needed[c.connection],
      canMoveOwn: !held && isComplete(own, keys),
    };
  });
}

export type MoveOutcome =
  | { moved: true; keys: ConfigKey[] }
  | { moved: false; refusal: FailureCopy; status: number };

/**
 * Copy the admin's own complete connection into the workspace (TA-3). Refused
 * when the workspace already holds it, so a working workspace connection is
 * never replaced by this button, and when the admin's own copy is incomplete.
 * The ciphertext is copied as stored (configService.copyUserConfigsToTeam):
 * nothing here decrypts more than a blank test, and only key names come back.
 */
export async function moveConnectionToWorkspace(
  teamId: number,
  adminUserId: string,
  connection: ConnectionName,
): Promise<MoveOutcome> {
  const { required, optional } = CONNECTION_KEYS[connection];
  const [team, own] = await Promise.all([
    getTeamConfigs(teamId, [...required]),
    getConfigs(adminUserId, [...required]),
  ]);
  if (isComplete(team, required)) {
    return { moved: false, refusal: describeFailure("connection_move_exists"), status: 409 };
  }
  if (!isComplete(own, required)) {
    return { moved: false, refusal: describeFailure("connection_move_nothing"), status: 422 };
  }
  const keys = await copyUserConfigsToTeam(adminUserId, teamId, [...required, ...optional], adminUserId);
  return { moved: true, keys };
}
