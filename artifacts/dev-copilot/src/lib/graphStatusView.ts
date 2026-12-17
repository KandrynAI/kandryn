import type { RepositoryGraphStatus } from "@/services/api";

/**
 * The words for a failed or waiting index (M-0): the server's fixed sentence,
 * its action and the reference to quote. The server never sends the indexing
 * service's own text, so nothing here can show it.
 */
export function graphFailureText(status: Pick<RepositoryGraphStatus, "error" | "failure" | "reference"> | null | undefined): string | null {
  if (!status) return null;
  const sentence = status.failure?.sentence ?? status.error;
  if (!sentence) return null;
  const parts = [sentence];
  if (status.failure?.action) parts.push(status.failure.action);
  if (status.reference) parts.push(`Reference ${status.reference}.`);
  return parts.join(" ");
}
