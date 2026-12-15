/**
 * Manages per-user integration credentials stored in the `integration_configs` DB table.
 * All operations are scoped by userId (Clerk user ID) for multi-tenant isolation.
 */
import { and, eq } from "drizzle-orm";
import { db, integrationConfigsTable, teamIntegrationsTable } from "@workspace/db";
import { encryptSecret, decryptSecret, isEncrypted, isEncryptionEnabled } from "./configCrypto.js";

export const CONFIG_KEYS = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GOOGLE_GEMINI_API_KEY",
  "GITHUB_COPILOT_TOKEN",
  "GITHUB_TOKEN",
  "AZURE_REPOS_ORG",
  "AZURE_REPOS_TOKEN",
  "AZURE_DEVOPS_ORG",
  "AZURE_DEVOPS_PROJECT",
  "AZURE_DEVOPS_PAT",
  "JIRA_DOMAIN",
  "JIRA_EMAIL",
  "JIRA_API_TOKEN",
  "CONFLUENCE_DOMAIN",
  "CONFLUENCE_EMAIL",
  "CONFLUENCE_API_TOKEN",
  "CONFLUENCE_SPACE_KEY",
  "NOTION_API_TOKEN",
  "NOTION_PARENT_PAGE",
  // Team preference (not a credential): how Aegis files findings in Jira —
  // "bug" | "subtask" | "smart". Stored team-level; read team-first.
  "AEGIS_JIRA_ISSUE_TYPE",
  // Personal preference (not a credential): whose model credentials this user's
  // runs spend — "own" | "kandryn". Stored here rather than in a new table
  // because AEGIS_JIRA_ISSUE_TYPE already set the precedent that a non-secret
  // preference may live in this store. It is encrypted at rest like everything
  // else, which costs nothing and keeps one code path.
  "AGENT_KEY_SOURCE",
] as const;

export type ConfigKey = (typeof CONFIG_KEYS)[number];

/** Get all config keys with masked values for a specific user */
export async function getAllConfigs(
  userId: string,
): Promise<Record<string, { set: boolean; masked: string }>> {
  const rows = await db
    .select()
    .from(integrationConfigsTable)
    .where(eq(integrationConfigsTable.userId, userId));

  const dbMap = new Map(rows.map((r) => [r.key, decryptSecret(r.value)]));

  const result: Record<string, { set: boolean; masked: string }> = {};
  for (const key of CONFIG_KEYS) {
    const value = dbMap.get(key) ?? "";
    result[key] = {
      set: value.length > 0,
      masked: value.length > 0 ? maskSecret(value) : "",
    };
  }
  return result;
}

/**
 * Get a single config value for a user (returns empty string if not set). When
 * `teamId` is provided, a team-level credential (team_integrations) wins over the
 * personal one — the multi-tenancy credential-resolution rule (0017).
 */
export async function getConfig(
  userId: string,
  key: ConfigKey,
  teamId?: number | null,
): Promise<string> {
  if (teamId != null) {
    const [t] = await db
      .select()
      .from(teamIntegrationsTable)
      .where(and(eq(teamIntegrationsTable.teamId, teamId), eq(teamIntegrationsTable.key, key)));
    if (t?.value) return decryptSecret(t.value);
  }
  const [row] = await db
    .select()
    .from(integrationConfigsTable)
    .where(
      and(
        eq(integrationConfigsTable.userId, userId),
        eq(integrationConfigsTable.key, key),
      ),
    );
  return row?.value ? decryptSecret(row.value) : "";
}

/**
 * One team-level value, with no personal fallback.
 *
 * `getConfig(userId, key, teamId)` resolves team-FIRST then personal, which is
 * the right rule for a shared credential. The workspace-ownership resolvers
 * need the two scopes separately, because their rule is the other way round:
 * a personal credential is an OVERRIDE the workspace permits, not a fallback
 * the workspace shadows. Hence this.
 */
export async function getTeamConfig(teamId: number, key: ConfigKey): Promise<string> {
  const [row] = await db
    .select()
    .from(teamIntegrationsTable)
    .where(and(eq(teamIntegrationsTable.teamId, teamId), eq(teamIntegrationsTable.key, key)));
  return row?.value ? decryptSecret(row.value) : "";
}

/**
 * Several team-level values, with no personal fallback (TA-3): what a shared
 * project's tracker and documentation connections are read from.
 */
export async function getTeamConfigs(
  teamId: number,
  keys: ConfigKey[],
): Promise<Partial<Record<ConfigKey, string>>> {
  const rows = await db.select().from(teamIntegrationsTable).where(eq(teamIntegrationsTable.teamId, teamId));
  const result: Partial<Record<ConfigKey, string>> = {};
  for (const r of rows) {
    if (!keys.includes(r.key as ConfigKey) || !r.value) continue;
    const value = decryptSecret(r.value);
    if (value) result[r.key as ConfigKey] = value;
  }
  return result;
}

/**
 * Get multiple config values for a user as a key→value map. When `teamId` is
 * provided, each key resolves team-first then personal (0017). Omitting `teamId`
 * preserves the original personal-only behaviour.
 */
export async function getConfigs(
  userId: string,
  keys: ConfigKey[],
  teamId?: number | null,
): Promise<Partial<Record<ConfigKey, string>>> {
  const rows = await db
    .select()
    .from(integrationConfigsTable)
    .where(eq(integrationConfigsTable.userId, userId));
  const personal = new Map(rows.map((r) => [r.key as ConfigKey, decryptSecret(r.value)]));

  const team = new Map<ConfigKey, string>();
  if (teamId != null) {
    const trows = await db
      .select()
      .from(teamIntegrationsTable)
      .where(eq(teamIntegrationsTable.teamId, teamId));
    for (const r of trows) team.set(r.key as ConfigKey, decryptSecret(r.value));
  }

  const result: Partial<Record<ConfigKey, string>> = {};
  for (const key of keys) {
    const val = team.get(key) ?? personal.get(key);
    if (val) result[key] = val;
  }
  return result;
}

/**
 * Copy one person's stored values for `keys` into a workspace (TA-3, the
 * move-to-workspace action). The stored ciphertext is copied as it is, so the
 * value is never decrypted on this path; a row still in plaintext from before
 * encryption is encrypted first (and throws, before any write, when no key is
 * configured). One transaction, so a connection is never half moved. Returns
 * the keys copied: names only. The person's own copy is left where it is.
 */
export async function copyUserConfigsToTeam(
  userId: string,
  teamId: number,
  keys: readonly ConfigKey[],
  setBy: string,
): Promise<ConfigKey[]> {
  const rows = await db
    .select()
    .from(integrationConfigsTable)
    .where(eq(integrationConfigsTable.userId, userId));
  const wanted = rows
    .filter((r) => keys.includes(r.key as ConfigKey) && r.value)
    .map((r) => ({ key: r.key as ConfigKey, stored: isEncrypted(r.value) ? r.value : encryptSecret(r.value) }));
  await db.transaction(async (tx) => {
    for (const { key, stored } of wanted) {
      await tx
        .insert(teamIntegrationsTable)
        .values({ teamId, key, value: stored, setBy })
        .onConflictDoUpdate({
          target: [teamIntegrationsTable.teamId, teamIntegrationsTable.key],
          set: { value: stored, setBy, setAt: new Date() },
        });
    }
  });
  return wanted.map((w) => w.key);
}

/** Save a batch of key→value pairs to DB for a specific user */
export async function saveConfigs(
  userId: string,
  entries: Partial<Record<ConfigKey, string>>,
): Promise<void> {
  // Encrypt every value BEFORE the first write: with no key, encryptSecret
  // throws, and a batch must not be left half stored.
  const rows = (Object.entries(entries) as [ConfigKey, string][])
    .filter(([, value]) => value && value.trim() !== "")
    .map(([key, value]) => ({ key, encrypted: encryptSecret(value.trim()) }));
  for (const { key, encrypted } of rows) {
    await db
      .insert(integrationConfigsTable)
      .values({ userId, key, value: encrypted })
      .onConflictDoUpdate({
        target: [integrationConfigsTable.userId, integrationConfigsTable.key],
        set: { value: encrypted },
      });
  }
}

/**
 * One-time backfill: encrypt any plaintext rows in `integration_configs` and
 * `team_integrations` in place. Idempotent — already-enveloped rows are skipped,
 * so it can be re-run safely. When no key is configured it no-ops (nothing to
 * encrypt to), reporting `skipped: true`. Invoked by the CRON_SECRET-guarded
 * `/api/internal/encrypt-configs` endpoint after the key is set in production.
 */
export async function backfillEncryption(): Promise<{
  configs: number;
  teamIntegrations: number;
  skipped: boolean;
}> {
  if (!isEncryptionEnabled()) return { configs: 0, teamIntegrations: 0, skipped: true };

  let configs = 0;
  const rows = await db.select().from(integrationConfigsTable);
  for (const r of rows) {
    if (isEncrypted(r.value)) continue;
    await db
      .update(integrationConfigsTable)
      .set({ value: encryptSecret(r.value) })
      .where(
        and(
          eq(integrationConfigsTable.userId, r.userId),
          eq(integrationConfigsTable.key, r.key),
        ),
      );
    configs++;
  }

  let teamIntegrations = 0;
  const trows = await db.select().from(teamIntegrationsTable);
  for (const r of trows) {
    if (isEncrypted(r.value)) continue;
    await db
      .update(teamIntegrationsTable)
      .set({ value: encryptSecret(r.value) })
      .where(
        and(
          eq(teamIntegrationsTable.teamId, r.teamId),
          eq(teamIntegrationsTable.key, r.key),
        ),
      );
    teamIntegrations++;
  }

  return { configs, teamIntegrations, skipped: false };
}

/** Delete a config key for a specific user */
export async function deleteConfig(userId: string, key: ConfigKey): Promise<void> {
  await db
    .delete(integrationConfigsTable)
    .where(
      and(
        eq(integrationConfigsTable.userId, userId),
        eq(integrationConfigsTable.key, key),
      ),
    );
}

function maskSecret(value: string): string {
  if (value.length <= 4) return "••••••••";
  return "••••••••" + value.slice(-4);
}
