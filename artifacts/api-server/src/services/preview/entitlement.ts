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

/**
 * Whether this user may ask for a screen mockup (one agent call per request).
 * True for everyone today; the plan check lands here and nowhere else.
 */
export async function canDrawScreenMockup(_userId: string): Promise<boolean> {
  return true;
}

/**
 * Whether this user may ask for a behavior table (one agent call per request).
 * True for everyone today; the plan check lands here and nowhere else.
 */
export async function canPrepareBehaviorTable(_userId: string): Promise<boolean> {
  return true;
}
