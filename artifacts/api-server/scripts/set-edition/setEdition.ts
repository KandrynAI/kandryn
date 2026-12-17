/**
 * Set a workspace's edition (ED-1). Run by Kandryn's operator, by hand; the
 * only way an edition changes after a workspace is created. No route does it,
 * and src/services/edition.guard.test.ts fails the build if one ever does.
 *
 *   DATABASE_URL=postgres://... pnpm exec tsx scripts/set-edition/setEdition.ts \
 *     --workspace <id> --edition <standard|vista> --dry-run
 *   DATABASE_URL=postgres://... pnpm exec tsx scripts/set-edition/setEdition.ts \
 *     --workspace <id> --edition <standard|vista> --apply
 *
 * Exactly one of --dry-run or --apply is required, so a run that changes
 * something is always asked for by name.
 *
 * --dry-run prints the workspace, its current edition and what would change,
 * and writes nothing. --apply changes the edition and writes one audit entry
 * (`workspace.edition_changed`, metadata {from, to, by: "operator"}) in the
 * same transaction; when the workspace already has that edition it changes
 * nothing and writes no entry. An unknown edition, a malformed id and a
 * workspace that does not exist are refused.
 *
 * It prints the workspace id, its name and editions only: never a user id, an
 * email, a credential or a database error's text (only its SQLSTATE code).
 *
 * Exit codes: 0 done (or nothing to do), 2 refused, 1 failed.
 */
import { and, eq } from "drizzle-orm";
import { auditLogTable, db, teamsTable } from "@workspace/db";
import { EDITION_IDS, isEdition, parseEdition, type Edition } from "../../../../shared/types/edition.js";

/** Who the audit entry names. Not a person: Kandryn's operator, from outside the app. Reports show it as "Kandryn". */
export { OPERATOR_ACTOR } from "../../src/services/reportPeopleCore.js";
import { OPERATOR_ACTOR } from "../../src/services/reportPeopleCore.js";

export interface SetEditionArgs {
  workspaceId: number;
  edition: Edition;
  apply: boolean;
}

export type Parsed = { ok: true; args: SetEditionArgs } | { ok: false; message: string };

const USAGE =
  "Usage: setEdition.ts --workspace <id> --edition <" + EDITION_IDS.join("|") + "> (--dry-run | --apply)";

/** Read the arguments. A refusal never echoes what was typed. */
export function parseArgs(argv: string[]): Parsed {
  let workspace: string | undefined;
  let edition: string | undefined;
  let dry = false;
  let apply = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--workspace") workspace = argv[++i];
    else if (a === "--edition") edition = argv[++i];
    else if (a === "--dry-run") dry = true;
    else if (a === "--apply") apply = true;
    else return { ok: false, message: `Refused: unexpected argument. ${USAGE}` };
  }
  if (dry === apply) return { ok: false, message: `Refused: give exactly one of --dry-run or --apply. ${USAGE}` };
  if (!workspace || !/^[1-9][0-9]{0,9}$/.test(workspace) || Number(workspace) > 2_147_483_647) {
    return { ok: false, message: `Refused: the workspace id must be a positive whole number. ${USAGE}` };
  }
  if (!isEdition(edition)) {
    return { ok: false, message: `Refused: unknown edition. Use one of: ${EDITION_IDS.join(", ")}.` };
  }
  return { ok: true, args: { workspaceId: Number(workspace), edition, apply } };
}

export type Outcome = "would_change" | "unchanged" | "changed" | "not_found" | "failed";

/** Do it, printing through `out`. Never throws. */
export async function setEdition(args: SetEditionArgs, out: (line: string) => void): Promise<Outcome> {
  try {
    return await db.transaction(async (tx) => {
      const [team] = await tx
        .select({ id: teamsTable.id, name: teamsTable.name, edition: teamsTable.edition })
        .from(teamsTable)
        .where(eq(teamsTable.id, args.workspaceId))
        .for("update");
      if (!team) {
        out(`Refused: no workspace with id ${args.workspaceId}. Nothing was changed.`);
        return "not_found" as const;
      }
      const current = parseEdition(team.edition);
      out(`Workspace ${team.id} ${JSON.stringify(team.name)}`);
      out(`Current edition: ${current}`);
      out(`Requested edition: ${args.edition}`);
      if (current === args.edition) {
        out(`Already ${current}. Nothing ${args.apply ? "was" : "would be"} changed and no audit entry ${args.apply ? "was" : "would be"} written.`);
        return "unchanged" as const;
      }
      if (!args.apply) {
        out(`Would change: ${current} -> ${args.edition}, and write one audit entry. Dry run: nothing was changed.`);
        return "would_change" as const;
      }
      const updated = await tx
        .update(teamsTable)
        .set({ edition: args.edition })
        .where(and(eq(teamsTable.id, team.id), eq(teamsTable.edition, team.edition)))
        .returning({ id: teamsTable.id });
      if (updated.length !== 1) throw new Error("edition moved under the lock");
      await tx.insert(auditLogTable).values({
        teamId: team.id,
        userId: OPERATOR_ACTOR,
        action: "workspace.edition_changed",
        entityType: "team",
        entityId: team.id,
        metadata: { from: current, to: args.edition, by: "operator" },
      });
      out(`Changed: ${current} -> ${args.edition}. Audit entry written.`);
      return "changed" as const;
    });
  } catch (err) {
    const code =
      (err as { code?: unknown })?.code ?? (err as { cause?: { code?: unknown } })?.cause?.code ?? "unknown";
    out(`Failed: the database could not be read or written (code ${typeof code === "string" ? code.replace(/[^0-9A-Za-z_]/g, "").slice(0, 12) : "unknown"}). Nothing was changed.`);
    return "failed";
  }
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.log(parsed.message);
    process.exit(2);
  }
  const outcome = await setEdition(parsed.args, (line) => console.log(line));
  process.exit(outcome === "failed" ? 1 : outcome === "not_found" ? 2 : 0);
}

if (process.argv[1] && /setEdition\.ts$/.test(process.argv[1])) void main();
