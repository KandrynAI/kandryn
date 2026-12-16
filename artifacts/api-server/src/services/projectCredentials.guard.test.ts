import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * One resolver decides which connection a project's outbound work spends (TA-3).
 *
 * `resolveProjectCredential` in projectCredentials.ts takes the PROJECT and
 * returns its workspace's connection, or the creator's own on a project that is
 * not shared. Anything that reads a credential by a user id instead, the
 * actor's, the creator's or the active workspace's, can spend the wrong
 * workspace's key on another workspace's project, and nothing would look
 * wrong. This guard fails the build when such a read appears.
 *
 * Two rules:
 *  1. The credential readers (the config store's getters and the two older
 *     resolvers) are named only in the files allowed below.
 *  2. The tracker and documentation field names are named only in the files
 *     allowed below, so nobody re-creates a reader with a raw query.
 *
 * Both rules are checked on a planted file too, so a guard that can no longer
 * fail is itself a failure.
 */

const SRC = join(fileURLToPath(new URL(".", import.meta.url)), "..");

const READERS =
  /\b(getConfig|getConfigs|getAllConfigs|getTeamConfig|getTeamConfigs|resolveGitCreds|resolveModelKey|resolveModelKeys|resolveWorkspaceGitCreds|resolveWorkspaceModelKeys)\b/;

/** Where a credential reader may be named, and why. */
export const READER_ALLOWED: Record<string, string> = {
  "services/projectCredentials.ts": "The resolver itself.",
  "services/gitToken.ts": "Defines the git readers; only the resolver and personal settings call them.",
  "services/modelKey.ts": "Defines the model readers; only the resolver and personal settings call them.",
  "services/configService.ts": "The store. It holds values and chooses none.",
  "routes/config.ts":
    "Personal settings: a person's own saved credentials, Test connection on the key they typed, " +
    "and the GitHub sign-in sync. None of it is project work.",
};

const FIELD_NAMES =
  /\b(JIRA_DOMAIN|JIRA_EMAIL|JIRA_API_TOKEN|AZURE_DEVOPS_ORG|AZURE_DEVOPS_PAT|AZURE_DEVOPS_PROJECT|CONFLUENCE_DOMAIN|CONFLUENCE_EMAIL|CONFLUENCE_API_TOKEN|CONFLUENCE_SPACE_KEY|NOTION_API_TOKEN|NOTION_PARENT_PAGE|AEGIS_JIRA_ISSUE_TYPE)\b/;

/** Where a tracker or documentation field name may appear, and why. */
export const FIELD_ALLOWED: Record<string, string> = {
  "services/projectCredentialsCore.ts": "Declares which fields make each connection.",
  "services/projectCredentials.ts": "Reads them, for the project, in one scope.",
  "services/configService.ts": "CONFIG_KEYS declares the names.",
  "routes/teams.ts": "TEAM_CONFIG_KEYS declares what a workspace may store.",
  "routes/config.ts": "Personal settings and Test connection.",
  "lib/env.ts": "Startup validation lists the names; it reads nothing at call time.",
  "adapters/jiraAdapter.ts": "A warning names the fields; the adapter is handed values and reads none.",
  "adapters/azureDevOpsAdapter.ts": "A warning names the fields; the adapter is handed values and reads none.",
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "node_modules") sourceFiles(full, out);
    } else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

interface Source {
  rel: string;
  code: string;
}

/** Every line naming a credential reader outside its allowed files. */
export function readerBypasses(files: Source[]): string[] {
  return scan(files, READERS, READER_ALLOWED);
}

/** Every line naming a tracker or documentation field outside its allowed files. */
export function fieldBypasses(files: Source[]): string[] {
  return scan(files, FIELD_NAMES, FIELD_ALLOWED);
}

function scan(files: Source[], pattern: RegExp, allowed: Record<string, string>): string[] {
  const out: string[] = [];
  for (const { rel, code } of files) {
    if (rel in allowed) continue;
    code.split("\n").forEach((line, i) => {
      if (pattern.test(line)) out.push(`${rel}:${i + 1}  ${line.trim()}`);
    });
  }
  return out;
}

const files: Source[] = sourceFiles(SRC).map((full) => ({
  rel: relative(SRC, full).split(sep).join("/"),
  code: stripComments(readFileSync(full, "utf8")),
}));

test("guard: the api-server sources were found", () => {
  assert.ok(files.length > 40, `expected the api-server sources, found ${files.length}`);
  assert.ok(files.some((f) => f.rel === "services/projectCredentials.ts"), "the resolver was not scanned");
});

test("no project-scoped code reads a credential by user id: only the resolver may", () => {
  const offenders = readerBypasses(files);
  assert.deepEqual(
    offenders,
    [],
    "Read the project's connection with resolveProjectCredential (services/projectCredentials.ts). " +
      "A read by user id can spend one workspace's key on another workspace's project.\n" +
      offenders.join("\n"),
  );
});

test("tracker and documentation field names appear only where they are declared or resolved", () => {
  const offenders = fieldBypasses(files);
  assert.deepEqual(offenders, [], offenders.join("\n"));
});

test("every allowed file still exists, so the allowlist cannot quietly outlive its reason", () => {
  const present = new Set(files.map((f) => f.rel));
  for (const rel of [...Object.keys(READER_ALLOWED), ...Object.keys(FIELD_ALLOWED)]) {
    assert.ok(present.has(rel), `${rel} is allowlisted but was not found`);
  }
});

test("the guard catches a planted bypass", () => {
  const planted: Source[] = [
    { rel: "routes/planted.ts", code: 'const creds = await resolveGitCreds(req.userId);' },
    { rel: "services/planted.ts", code: 'import { getConfigs } from "./configService.js";' },
    { rel: "services/planted2.ts", code: 'const t = await resolveModelKey(run.userId, "anthropic");' },
    { rel: "services/planted3.ts", code: 'const keys = ["JIRA_API_TOKEN"];' },
    { rel: "routes/config.ts", code: "const ok = await getConfig(userId, key);" },
  ];
  assert.equal(readerBypasses(planted).length, 3);
  assert.equal(fieldBypasses(planted).length, 1);
});
