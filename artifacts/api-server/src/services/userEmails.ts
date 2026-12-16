import { clerkClient } from "@clerk/express";

/**
 * The signed-in person's VERIFIED email addresses, from the sign-in provider.
 *
 * Only addresses the provider marks verified count: an unverified address is
 * one anybody can type into a sign-up form, so it proves nothing about who
 * received an invite. Throws when the provider cannot be reached; callers turn
 * that into a refusal, never into an acceptance.
 */
export async function verifiedEmails(userId: string): Promise<string[]> {
  const user = await clerkClient.users.getUser(userId);
  return user.emailAddresses
    .filter((e) => e.verification?.status === "verified")
    .map((e) => e.emailAddress);
}
