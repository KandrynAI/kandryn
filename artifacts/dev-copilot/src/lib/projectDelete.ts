/**
 * The project delete dialog's rules and words (TA-7), kept out of the .tsx so
 * they can be tested. The server checks the typed name too; this only decides
 * when the button is enabled.
 */

/** The typed name matches when it equals the project's name, ignoring outer spaces. */
export function deleteNameMatches(typed: string, projectName: string): boolean {
  return typed.trim() !== "" && typed.trim() === projectName.trim();
}

/** What a delete removes. Kandryn's own records only. */
export const DELETE_REMOVES: readonly string[] = [
  "Its work items, runs and scheduled runs, with their plans, suggestions and timelines.",
  "Its repository connection, with the index and the security and code review scan results.",
  "Its uploaded documents, the files and what was read from them.",
  "Its UI style profile and domain rules.",
];

/** What a delete keeps. */
export const DELETE_KEEPS: readonly string[] = [
  "The audit log and every override decision, which stay readable in reports.",
  "The repository itself and every branch and pull request in it.",
  "The tracker project and every item in it.",
];

export const DELETE_IN_FLIGHT_NOTE = "A project with a run in progress cannot be deleted until the run finishes.";
