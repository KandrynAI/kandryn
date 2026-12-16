import { clerkClient } from "@clerk/express";
import { displayNameOf } from "./prAttribution.js";

/**
 * The display name a pull request credits for a change (TA-3), from Clerk.
 * Never an email address; null when there is no name or Clerk cannot answer,
 * and the pull request then simply carries no requester line.
 */
export async function requesterName(userId: string): Promise<string | null> {
  try {
    return displayNameOf(await clerkClient.users.getUser(userId));
  } catch {
    return null;
  }
}
