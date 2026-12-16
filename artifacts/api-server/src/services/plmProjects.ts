import type { FailureCopy } from "./failureCopy.js";
import type { TrackerCredential } from "./projectCredentials.js";

/**
 * Lists / validates PLM projects for the project-creation wizard and the live
 * binding check on POST /api/projects. Reuses the same auth as the PLM adapters
 * (Jira: Basic email:token at {domain}/rest/api/3; ADO: Basic :pat at
 * dev.azure.com/{org}). The caller resolves the connection with
 * resolveProjectCredential (TA-3) and passes it in; nothing here reads one.
 */

export type PlmProvider = "jira" | "azure-devops";
export interface PlmProjectRef {
  key: string;
  name: string;
}

/** Distinguishes "credentials not connected" from a live PLM API failure. */
export class PlmError extends Error {
  constructor(
    message: string,
    public code: "not_connected" | "unreachable" = "unreachable",
    /** The fixed refusal when a connection is missing (TA-3); the route sends it as `failure`. */
    public failure: FailureCopy | null = null,
  ) {
    super(message);
    this.name = "PlmError";
  }
}

/** A missing tracker connection, as the PlmError every tracker route already handles. */
export function trackerRefusal(failure: FailureCopy): PlmError {
  return new PlmError(failure.sentence, "not_connected", failure);
}

/**
 * Normalize a stored Jira domain into an absolute origin `fetch()` accepts.
 * Users enter it as `acme.atlassian.net` (no scheme, sometimes a trailing
 * slash or a stray path); WHATWG fetch requires an absolute URL, so default to
 * https and strip everything after the host.
 */
export function normalizeJiraDomain(raw: string): string {
  let d = raw.trim();
  if (!/^https?:\/\//i.test(d)) d = `https://${d}`;
  try {
    return new URL(d).origin;
  } catch {
    return d.replace(/\/+$/, "");
  }
}

/**
 * The tracker's projects, read with the connection the resolver chose
 * (TA-3). The caller resolves it for the project being created, so a new
 * workspace project is validated with the workspace's tracker and nothing else.
 */
export async function listPlmProjects(
  tracker: Pick<TrackerCredential, "jira" | "azureDevOps" | "refusal">,
  provider: PlmProvider,
): Promise<PlmProjectRef[]> {
  if (tracker.refusal) throw trackerRefusal(tracker.refusal);
  if (provider === "jira") {
    const c = tracker.jira!;
    const domain = normalizeJiraDomain(c.domain);
    const auth = `Basic ${Buffer.from(`${c.email}:${c.token}`).toString("base64")}`;
    const res = await fetch(`${domain}/rest/api/3/project/search?maxResults=100`, {
      headers: { Authorization: auth, Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new PlmError(`Jira responded ${res.status} while listing projects.`);
    const data = (await res.json()) as { values?: Array<{ key: string; name: string }> };
    return (data.values ?? []).map((v) => ({ key: v.key, name: v.name }));
  }

  // azure-devops
  const c = tracker.azureDevOps!;
  const auth = `Basic ${Buffer.from(`:${c.pat}`).toString("base64")}`;
  const res = await fetch(
    `https://dev.azure.com/${c.org}/_apis/projects?api-version=7.1`,
    { headers: { Authorization: auth, Accept: "application/json" }, signal: AbortSignal.timeout(10000) },
  );
  if (!res.ok) throw new PlmError(`Azure DevOps responded ${res.status} while listing projects.`);
  const data = (await res.json()) as { value?: Array<{ id: string; name: string }> };
  // ADO projects have no short key; the project name is used as the key (spec §2.1).
  return (data.value ?? []).map((v) => ({ key: v.name, name: v.name }));
}

/**
 * Confirms the given project key/name is visible with the user's credentials.
 * Returns the canonical display name on success. Throws PlmError on a
 * not-connected / unreachable PLM.
 */
export async function validatePlmProject(
  tracker: Pick<TrackerCredential, "jira" | "azureDevOps" | "refusal">,
  provider: PlmProvider,
  key: string,
): Promise<{ ok: boolean; name?: string }> {
  const projects = await listPlmProjects(tracker, provider);
  const match = projects.find((p) => p.key === key || p.name === key);
  return match ? { ok: true, name: match.name } : { ok: false };
}
