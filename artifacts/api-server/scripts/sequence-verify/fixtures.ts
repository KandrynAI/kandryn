// Shared setup and teardown for the sequence suites.
import { db, auditLogTable, teamMembersTable, teamsTable } from "@workspace/db";
import { setTeamIntegration } from "../../src/services/teamService.js";

/**
 * Delete every workspace on this throwaway database, for the suites' resets.
 *
 * audit_log.team_id is ON DELETE RESTRICT (0065): a workspace with audit rows
 * cannot be deleted, which is the rule. These suites write audit rows through
 * the real routes and services, so they delete those rows first, as they
 * already delete every other table they use. The rule itself is untouched.
 * Audit writes are fire-and-forget, so one still in flight can land after the
 * delete; the loop waits for it instead of failing the reset.
 */
export async function clearTeams(): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    await db.delete(auditLogTable);
    try {
      await db.delete(teamsTable);
      return;
    } catch (err) {
      const code = (err as { cause?: { code?: string } }).cause?.code;
      if (code !== "23503" || attempt >= 50) throw err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

/**
 * Make `userId` an admin of the workspace and give the workspace agent keys,
 * which is what the app does for a real workspace. Run creation refuses with
 * 424 when the run owner's workspace has no agent credentials (0046), and
 * these suites test the order gate, not credentials. The keys are dummies: no
 * model is called, because creating a run does not start it. Needs a
 * throwaway CONFIG_ENCRYPTION_KEY, since a credential is never stored in the
 * clear (FF1).
 */
export async function seedWorkspace(teamId: number, userId: string): Promise<void> {
  await db.insert(teamMembersTable).values({ teamId, userId, role: "admin" });
  await setTeamIntegration(teamId, "ANTHROPIC_API_KEY", "sk-ant-sequence-verify-dummy", userId);
  await setTeamIntegration(teamId, "OPENAI_API_KEY", "sk-sequence-verify-dummy", userId);
}
