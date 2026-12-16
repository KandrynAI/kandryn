/**
 * Whose connection a project's outbound work spends (TA-3). Pure: no
 * database, so every rule is a unit test. The database half is
 * projectCredentials.ts, which every project-scoped call site goes through.
 *
 * The rule, from the founder's decision of 2026-12-15:
 *   - A SHARED project (visibility 'team' with a workspace) uses its
 *     workspace's connections and nothing else. Never the actor's personal
 *     credential, never the creator's, never the actor's active workspace, and
 *     no personal override under any policy. The workspace is the project's
 *     own `team_id`, so a person in two workspaces can never point one
 *     workspace's credentials at the other's project.
 *   - A project that is NOT shared keeps using its creator's own connections,
 *     exactly as before.
 *   - When the connection is missing the work is refused, with a sentence
 *     that tells a member to ask an admin and tells an admin where to connect
 *     it. There is no fallback.
 */
import { isShared } from "./accessCore.js";
import { describeFailure, type FailureCode, type FailureCopy } from "./failureCopy.js";

export type CredentialKind = "model" | "repository" | "tracker" | "documentation";

/** The parts of a project row the rule reads. */
export interface CredentialProject {
  id: number;
  userId: string;
  teamId: number | null;
  visibility: string | null;
  plmProvider: string | null;
}

export type CredentialScope =
  | { type: "workspace"; teamId: number }
  | { type: "personal"; userId: string };

/** Whose connections this project uses. Decided by the project alone, never by who is acting. */
export function credentialScope(project: CredentialProject): CredentialScope {
  if (isShared(project)) return { type: "workspace", teamId: project.teamId as number };
  return { type: "personal", userId: project.userId };
}

const WORKSPACE_MISSING: Record<CredentialKind, { member: FailureCode; admin: FailureCode }> = {
  model: { member: "workspace_model_missing", admin: "workspace_model_missing_admin" },
  repository: { member: "workspace_repository_missing", admin: "workspace_repository_missing_admin" },
  tracker: { member: "workspace_tracker_missing", admin: "workspace_tracker_missing_admin" },
  documentation: { member: "workspace_documentation_missing", admin: "workspace_documentation_missing_admin" },
};

/**
 * The refusal for a missing connection. `actorIsAdmin` is the reader's role in
 * the PROJECT's workspace; background work with no reader passes false, and
 * the member wording also names where an admin connects it.
 */
export function missingConnection(kind: CredentialKind, scope: CredentialScope, actorIsAdmin: boolean): FailureCopy {
  if (scope.type === "personal") return describeFailure("personal_connection_missing");
  const codes = WORKSPACE_MISSING[kind];
  return describeFailure(actorIsAdmin ? codes.admin : codes.member);
}

/** Thrown where work stops for a missing connection. The message is the fixed sentence, never a value. */
export class ConnectionMissingError extends Error {
  readonly failure: FailureCopy;
  constructor(failure: FailureCopy) {
    super(failure.sentence);
    this.name = "ConnectionMissingError";
    this.failure = failure;
  }
}

// --- trackers and documentation tools ---------------------------------------
// Their field names live here. The model and repository field names live in
// modelKey.ts and gitToken.ts, which their own guards hold to that.

export const TRACKER_KEYS = {
  jira: ["JIRA_DOMAIN", "JIRA_EMAIL", "JIRA_API_TOKEN"],
  azure_devops: ["AZURE_DEVOPS_ORG", "AZURE_DEVOPS_PAT"],
} as const;

/** Read with the tracker, never required: Azure DevOps closes items with it when present. */
export const TRACKER_OPTIONAL_KEYS = ["AZURE_DEVOPS_PROJECT", "AEGIS_JIRA_ISSUE_TYPE"] as const;

export const DOCUMENTATION_KEYS = {
  confluence: ["CONFLUENCE_DOMAIN", "CONFLUENCE_EMAIL", "CONFLUENCE_API_TOKEN", "CONFLUENCE_SPACE_KEY"],
  notion: ["NOTION_API_TOKEN", "NOTION_PARENT_PAGE"],
} as const;

export type TrackerConnection = keyof typeof TRACKER_KEYS;
export type DocumentationConnection = keyof typeof DOCUMENTATION_KEYS;

/** The connection a project's tracker binding needs. */
export function trackerConnection(plmProvider: string | null): TrackerConnection {
  return plmProvider === "azure-devops" ? "azure_devops" : "jira";
}

/** Every listed field is present and non-blank. */
export function isComplete(values: Partial<Record<string, string>>, keys: readonly string[]): boolean {
  return keys.every((k) => typeof values[k] === "string" && values[k]!.trim().length > 0);
}

/** The connections a workspace can hold, in the order the settings list shows them. */
export const CONNECTIONS = [
  { connection: "anthropic", kind: "model", label: "Agent A credentials" },
  { connection: "openai", kind: "model", label: "Agent B credentials" },
  { connection: "github", kind: "repository", label: "Repository access" },
  { connection: "azure_repos", kind: "repository", label: "Repository access (Azure Repos)" },
  { connection: "jira", kind: "tracker", label: "Jira" },
  { connection: "azure_devops", kind: "tracker", label: "Azure DevOps" },
  { connection: "confluence", kind: "documentation", label: "Confluence" },
  { connection: "notion", kind: "documentation", label: "Notion" },
] as const satisfies ReadonlyArray<{ connection: string; kind: CredentialKind; label: string }>;

export type ConnectionName = (typeof CONNECTIONS)[number]["connection"];

export function isConnectionName(value: unknown): value is ConnectionName {
  return CONNECTIONS.some((c) => c.connection === value);
}
