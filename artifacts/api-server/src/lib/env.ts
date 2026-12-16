import { logger } from "./logger.js";

interface EnvSpec {
  name: string;
  critical: boolean;
  description: string;
}

const REQUIRED_ENV: EnvSpec[] = [
  { name: "PORT",          critical: true,  description: "HTTP port the API server binds to" },
  { name: "DATABASE_URL",  critical: true,  description: "PostgreSQL connection string" },
  { name: "SESSION_SECRET",critical: false, description: "Secret used to sign session cookies" },
];

const OPTIONAL_ENV: EnvSpec[] = [
  { name: "ANTHROPIC_API_KEY", critical: false, description: "Claude API key (AI suggestions degrade to mocks when absent)" },
  { name: "OPENAI_API_KEY",    critical: false, description: "OpenAI API key (AI suggestions degrade to mocks when absent)" },
  { name: "GITHUB_TOKEN",      critical: false, description: "GitHub PAT for Git integration" },
  { name: "AZURE_REPOS_TOKEN", critical: false, description: "Azure Repos PAT for Git integration" },
  { name: "ADO_ORG",           critical: false, description: "Azure DevOps organisation slug for PLM sync" },
  { name: "ADO_TOKEN",         critical: false, description: "Azure DevOps PAT for PLM sync" },
  { name: "JIRA_DOMAIN",       critical: false, description: "Jira instance domain (e.g. acme.atlassian.net)" },
  { name: "JIRA_EMAIL",        critical: false, description: "Jira account email for PLM sync" },
  { name: "JIRA_TOKEN",        critical: false, description: "Jira API token for PLM sync" },
  { name: "CRON_SECRET",       critical: false, description: "Bearer secret guarding /api/internal/dispatch-runs (scheduled runs won't dispatch without it)" },
  { name: "APP_BASE_URL",      critical: false, description: "Public app origin used in run-notification email links and commit-status URLs (default https://app.kandryn.com)" },
  { name: "ENABLE_DEMO_AGENTS",critical: false, description: "When 'true', adds mock AntiGravity/Copilot suggestions (default off)" },
  { name: "CONFIG_ENCRYPTION_KEY", critical: false, description: "32-byte key (base64/hex) encrypting integration credentials at rest; when absent or invalid, saving a credential is refused" },
  { name: "CORS_ALLOWED_ORIGINS", critical: false, description: "Comma-separated cross-origin browser allowlist (default: app.kandryn.com, kandryn.com, localhost dev). Add preview-deploy origins here." },
  // Project knowledge (0041). All three unset = the feature is simply off: the
  // routes answer 503 and nothing else changes. Only the NAMES appear in the
  // startup log; the service-role key's value is never logged anywhere.
  { name: "SUPABASE_URL",             critical: false, description: "Supabase project URL, for the private project-knowledge storage bucket (document upload is unavailable without it)" },
  { name: "SUPABASE_SERVICE_ROLE_KEY",critical: false, description: "Supabase service-role key used to sign knowledge upload URLs (never logged; document upload is unavailable without it)" },
  { name: "KNOWLEDGE_BUCKET",         critical: false, description: "Private Supabase storage bucket holding uploaded project documents (default 'project-knowledge')" },
  // Live run timeline (0044). Default ON; set to 'false' to stop recording run
  // events entirely. Emission is best-effort either way, so turning it off
  // changes nothing about how a run executes or what it produces.
  { name: "RUN_EVENTS_ENABLED",       critical: false, description: "When 'false', the live run timeline records nothing (default on; run behaviour is identical either way)" },
  // Workspace editions (ED-1). Only a workspace created from now on takes it;
  // nothing existing changes. Unset or unknown = 'standard'.
  { name: "DEFAULT_WORKSPACE_EDITION", critical: false, description: "Edition a NEW workspace is created with: 'standard' or 'vista' (default 'standard'; an unknown value is read as 'standard')" },
];

/**
 * The two secrets a live host must have, by NAME only. Missing from the
 * result means present (and, for the key, usable). Pure, so it can be tested.
 * - CONFIG_ENCRYPTION_KEY: without a usable key no credential can be saved.
 * - GRAPHIFY_SERVICE_SECRET: without it the indexing callback is refused, and
 *   the indexing service refuses every request.
 */
export function securityEnvGaps(
  env: Record<string, string | undefined>,
  encryptionKeyUsable: boolean,
): string[] {
  const gaps: string[] = [];
  if (!encryptionKeyUsable) gaps.push("CONFIG_ENCRYPTION_KEY");
  if (!env.GRAPHIFY_SERVICE_SECRET?.trim()) gaps.push("GRAPHIFY_SERVICE_SECRET");
  return gaps;
}

/**
 * One clear line at startup when either secret is missing. Never refuses to
 * start (a later change makes it a hard stop once production is confirmed to
 * have both), and never prints a value.
 */
export function logSecurityEnvGaps(encryptionKeyUsable: boolean): void {
  const gaps = securityEnvGaps(process.env, encryptionKeyUsable);
  if (gaps.length === 0) return;
  logger.error(
    { missing: gaps },
    `Security configuration incomplete: ${gaps.join(" and ")} ${gaps.length === 1 ? "is" : "are"} missing or invalid. Credentials cannot be saved without CONFIG_ENCRYPTION_KEY; indexing is refused without GRAPHIFY_SERVICE_SECRET.`,
  );
}

/**
 * Validates all known environment variables at startup.
 * Logs warnings for missing optional vars, and exits the process
 * if any critical var is missing.
 */
export function validateEnv(): void {
  const missing: EnvSpec[] = [];
  const warnings: EnvSpec[] = [];

  for (const spec of REQUIRED_ENV) {
    if (!process.env[spec.name]) {
      if (spec.critical) missing.push(spec);
      else warnings.push(spec);
    }
  }

  for (const spec of OPTIONAL_ENV) {
    if (!process.env[spec.name]) {
      warnings.push(spec);
    }
  }

  // Log optional gaps as info so they're visible in startup output
  if (warnings.length > 0) {
    logger.info(
      { missing: warnings.map((w) => w.name) },
      "Optional/non-critical env vars not set — related features will be degraded or unavailable",
    );
    for (const w of warnings) {
      logger.debug(`  ${w.name}: ${w.description}`);
    }
  }

  // Critical failures — log each clearly and exit
  if (missing.length > 0) {
    logger.fatal(
      { missing: missing.map((m) => m.name) },
      "Critical environment variables are missing — cannot start",
    );
    for (const m of missing) {
      logger.fatal(`  ${m.name}: ${m.description}`);
    }
    process.exit(1);
  }

  logger.info("Environment validation passed");
}
