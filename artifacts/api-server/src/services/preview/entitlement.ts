/**
 * Whether an account may use change previews.
 *
 * True for everyone today. It exists so a plan check lands in ONE file rather
 * than being threaded through the run pipeline later, which is the same reason
 * `canUseJiraApp` exists (services/jiraExt/entitlement.ts).
 */
export async function canUsePreview(_userId: string): Promise<boolean> {
  return true;
}
