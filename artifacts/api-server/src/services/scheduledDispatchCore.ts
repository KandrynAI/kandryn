import type { FailureCode } from "./failureCopy.js";

/**
 * The pure rules behind scheduledDispatch.ts, split out so they are unit
 * tested without a DATABASE_URL (the split accessCore.ts makes for access.ts).
 */

/** How long before its time a scheduled run counts as active on its item. */
export const SCHEDULED_ACTIVE_LEAD_MINUTES = 15;

export type DispatchHold = Extract<FailureCode, "held_item_busy" | "held_starter_left">;

/**
 * Pure: whether a due run must be held, and why. The starter is checked
 * first: a run whose starter left is held for that reason even when the item
 * is also busy, because that is the one a workspace admin has to act on.
 */
export function dispatchHoldReason(input: {
  starterWorksOnProject: boolean;
  otherRunActive: boolean;
  itemDispatchedThisTick: boolean;
}): DispatchHold | null {
  if (!input.starterWorksOnProject) return "held_starter_left";
  if (input.otherRunActive || input.itemDispatchedThisTick) return "held_item_busy";
  return null;
}
