/**
 * Set a workspace's edition (ED-1) and its "M generation" switch (M-3a). Run
 * by Kandryn's operator, by hand; the only way either changes after a
 * workspace is created. No route does it, and
 * src/services/edition.guard.test.ts fails the build if one ever does.
 *
 *   DATABASE_URL=postgres://... pnpm exec tsx scripts/set-edition/setEdition.ts \
 *     --workspace <id> [--edition <standard|vista>] [--m-generation <on|off>] --dry-run
 *   DATABASE_URL=postgres://... pnpm exec tsx scripts/set-edition/setEdition.ts \
 *     --workspace <id> [--edition <standard|vista>] [--m-generation <on|off>] --apply
 *
 * At least one of --edition and --m-generation, and exactly one of --dry-run
 * or --apply, are required, so a run that changes something is always asked
 * for by name.
 *
 * --dry-run prints the workspace, its current edition and switch and what
 * would change, and writes nothing. --apply makes the change and writes one
 * audit entry per thing changed (`workspace.edition_changed` or
 * `workspace.m_generation_changed`, metadata {from, to, by: "operator"}) in
 * the same transaction; what already has the asked-for value is not changed
 * and gets no entry. Refused, with nothing changed: an unknown edition or
 * switch value, a malformed id, a workspace that does not exist, M generation
 * on for a workspace that would not be VistA, and moving a workspace off
 * VistA while its M generation is on (turn it off in the same run).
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
  /** Null: leave the edition as it is. */
  edition: Edition | null;
  /** Null: leave the switch as it is. */
  mGeneration?: boolean | null;
  apply: boolean;
}

export type Parsed = { ok: true; args: SetEditionArgs } | { ok: false; message: string };

const USAGE =
  "Usage: setEdition.ts --workspace <id> [--edition <" + EDITION_IDS.join("|") + ">] [--m-generation <on|off>] (--dry-run | --apply)";

/** Read the arguments. A refusal never echoes what was typed. */
export function parseArgs(argv: string[]): Parsed {
  let workspace: string | undefined;
  let edition: string | undefined;
  let mGen: string | undefined;
  let dry = false;
  let apply = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--workspace") workspace = argv[++i];
    else if (a === "--edition") edition = argv[++i];
    else if (a === "--m-generation") mGen = argv[++i];
    else if (a === "--dry-run") dry = true;
    else if (a === "--apply") apply = true;
    else return { ok: false, message: `Refused: unexpected argument. ${USAGE}` };
  }
  if (dry === apply) return { ok: false, message: `Refused: give exactly one of --dry-run or --apply. ${USAGE}` };
  if (!workspace || !/^[1-9][0-9]{0,9}$/.test(workspace) || Number(workspace) > 2_147_483_647) {
    return { ok: false, message: `Refused: the workspace id must be a positive whole number. ${USAGE}` };
  }
  if (edition === undefined && mGen === undefined) {
    return { ok: false, message: `Refused: give --edition, --m-generation or both. ${USAGE}` };
  }
  if (edition !== undefined && !isEdition(edition)) {
    return { ok: false, message: `Refused: unknown edition. Use one of: ${EDITION_IDS.join(", ")}.` };
  }
  if (mGen !== undefined && mGen !== "on" && mGen !== "off") {
    return { ok: false, message: "Refused: --m-generation must be on or off." };
  }
  return {
    ok: true,
    args: {
      workspaceId: Number(workspace),
      edition: edition === undefined ? null : (edition as Edition),
      mGeneration: mGen === undefined ? null : mGen === "on",
      apply,
    },
  };
}

export type Outcome = "would_change" | "unchanged" | "changed" | "not_found" | "refused" | "failed";

const onOff = (b: boolean) => (b ? "on" : "off");

/** Do it, printing through `out`. Never throws. */
export async function setEdition(args: SetEditionArgs, out: (line: string) => void): Promise<Outcome> {
  try {
    return await db.transaction(async (tx) => {
      const [team] = await tx
        .select({ id: teamsTable.id, name: teamsTable.name, edition: teamsTable.edition, mGeneration: teamsTable.mGeneration })
        .from(teamsTable)
        .where(eq(teamsTable.id, args.workspaceId))
        .for("update");
      if (!team) {
        out(`Refused: no workspace with id ${args.workspaceId}. Nothing was changed.`);
        return "not_found" as const;
      }
      const current = parseEdition(team.edition);
      const currentM = team.mGeneration === true;
      const wantEdition = args.edition ?? current;
      const wantM = args.mGeneration ?? currentM;
      out(`Workspace ${team.id} ${JSON.stringify(team.name)}`);
      out(`Current edition: ${current}`);
      out(`Current M generation: ${onOff(currentM)}`);
      if (args.edition !== null) out(`Requested edition: ${args.edition}`);
      if (args.mGeneration != null) out(`Requested M generation: ${onOff(args.mGeneration)}`);
      // M generation works only on a VistA workspace: never turned on elsewhere,
      // and a workspace never leaves VistA with it still on.
      if (wantM && wantEdition !== "vista") {
        out(
          currentM && args.mGeneration == null
            ? "Refused: this workspace's M generation is on. Turn it off in the same run (--m-generation off) before moving it off VistA. Nothing was changed."
            : "Refused: M generation can be turned on only for a VistA workspace. Nothing was changed.",
        );
        return "refused" as const;
      }
      const editionChanges = wantEdition !== current;
      const mChanges = wantM !== currentM;
      const verb = args.apply ? "was" : "would be";
      if (!editionChanges && !mChanges) {
        out(`Already as asked. Nothing ${verb} changed and no audit entry ${verb} written.`);
        return "unchanged" as const;
      }
      const changes = [
        editionChanges ? `edition ${current} -> ${wantEdition}` : null,
        mChanges ? `M generation ${onOff(currentM)} -> ${onOff(wantM)}` : null,
      ].filter(Boolean);
      const entries = changes.length === 1 ? "one audit entry" : "two audit entries";
      if (!args.apply) {
        out(`Would change: ${changes.join(", ")}, and write ${entries}. Dry run: nothing was changed.`);
        return "would_change" as const;
      }
      if (editionChanges) {
        const updated = await tx
          .update(teamsTable)
          .set({ edition: wantEdition })
          .where(and(eq(teamsTable.id, team.id), eq(teamsTable.edition, team.edition)))
          .returning({ id: teamsTable.id });
        if (updated.length !== 1) throw new Error("edition moved under the lock");
        await tx.insert(auditLogTable).values({
          teamId: team.id,
          userId: OPERATOR_ACTOR,
          action: "workspace.edition_changed",
          entityType: "team",
          entityId: team.id,
          metadata: { from: current, to: wantEdition, by: "operator" },
        });
      }
      if (mChanges) {
        const updated = await tx
          .update(teamsTable)
          .set({ mGeneration: wantM })
          .where(and(eq(teamsTable.id, team.id), eq(teamsTable.mGeneration, currentM)))
          .returning({ id: teamsTable.id });
        if (updated.length !== 1) throw new Error("M generation moved under the lock");
        await tx.insert(auditLogTable).values({
          teamId: team.id,
          userId: OPERATOR_ACTOR,
          action: "workspace.m_generation_changed",
          entityType: "team",
          entityId: team.id,
          metadata: { from: onOff(currentM), to: onOff(wantM), by: "operator" },
        });
      }
      out(`Changed: ${changes.join(", ")}. ${changes.length === 1 ? "Audit entry" : "Audit entries"} written.`);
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
  process.exit(outcome === "failed" ? 1 : outcome === "not_found" || outcome === "refused" ? 2 : 0);
}

if (process.argv[1] && /setEdition\.ts$/.test(process.argv[1])) void main();
