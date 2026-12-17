// Workspace editions (ED-1): the one list of editions and what each turns on.
//
// The server and the app both read this file. Nothing else may decide what an
// edition turns on: a later feature names itself in FEATURES, an edition lists
// the features it turns on, and the server asks `isFeatureOnForProject`
// (services/edition.ts), which reads the edition from the project's own
// workspace.
//
// The database CHECK on teams.edition (docs/db/0070_workspace_edition.sql and
// lib/db/src/schema/teams.ts) must list exactly these editions;
// services/edition.test.ts fails the build when the two disagree.

/** Every named feature an edition can turn on. m_language_pack is read by the M generation gate (M-1). */
export const EDITION_FEATURES = ["m_language_pack"] as const;
export type EditionFeature = (typeof EDITION_FEATURES)[number];

interface EditionSpec {
  /** The label shown beside the workspace name; null shows nothing. */
  label: string | null;
  /** What this edition turns on beyond Standard. */
  features: readonly EditionFeature[];
}

export const EDITIONS = {
  standard: { label: null, features: [] },
  vista: { label: "VistA edition", features: ["m_language_pack"] },
} as const satisfies Record<string, EditionSpec>;

export type Edition = keyof typeof EDITIONS;

export const EDITION_IDS = Object.keys(EDITIONS) as Edition[];

/** What a workspace is when nothing says otherwise, and what anything unreadable reads as. */
export const DEFAULT_EDITION: Edition = "standard";

export function isEdition(value: unknown): value is Edition {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(EDITIONS, value);
}

/** An edition from anything: an unknown or missing value is Standard, never a guess upward. */
export function parseEdition(value: unknown): Edition {
  return isEdition(value) ? value : DEFAULT_EDITION;
}

export function editionHasFeature(edition: unknown, feature: EditionFeature): boolean {
  const spec: EditionSpec = EDITIONS[parseEdition(edition)];
  return spec.features.includes(feature);
}

/** The label beside a workspace name, or null when there is none to show. */
export function editionLabel(edition: unknown): string | null {
  return EDITIONS[parseEdition(edition)].label;
}

/**
 * The edition a new workspace is born with, from the DEFAULT_WORKSPACE_EDITION
 * setting: a known edition as written (surrounding spaces ignored), else
 * Standard. `invalid` says a value was set but named no edition.
 */
export function editionFromSetting(raw: string | undefined): { edition: Edition; invalid: boolean } {
  const value = raw?.trim();
  if (!value) return { edition: DEFAULT_EDITION, invalid: false };
  if (isEdition(value)) return { edition: value, invalid: false };
  return { edition: DEFAULT_EDITION, invalid: true };
}

/**
 * Is M (MUMPS) generation ready? (M-1). THE switch, off until a later prompt
 * turns it on by changing this one line, in review, with a deploy.
 *
 * While it is off, nothing that would send M code to a model runs on an M
 * repository, in any workspace. Once it is on, it runs only where the
 * project's own workspace has the m_language_pack feature.
 */
export const M_GENERATION_READY: boolean = false;

/**
 * Whether model work on an M repository may run, decided from three things:
 * the feature on the project's workspace (its edition), the workspace's own
 * operator switch "M generation" (M-3a, teams.m_generation, set only by
 * Kandryn's operator), and the code switch above. "not_enabled" is checked
 * first, so a workspace without M support hears that, not that generation is
 * coming. The operator switch has no effect where the edition is not VistA.
 */
export type MGenerationState = "ready" | "not_enabled" | "not_ready";

export function mGenerationState(
  featureOn: boolean,
  operatorOn: boolean = false,
  ready: boolean = M_GENERATION_READY,
): MGenerationState {
  if (!featureOn) return "not_enabled";
  return ready || operatorOn ? "ready" : "not_ready";
}

/**
 * The model work Kandryn does, as the M gate names it (M-3a). Once M
 * generation may run for a project, the actions in M_ALLOWED_ACTIONS run on
 * its M repositories and every other one is refused with
 * `m_action_unavailable`. Before that, all of them are refused as in M-1.
 */
export const M_ACTIONS = [
  "generation",
  "review",
  "security_scan",
  "runbook",
  "remediation",
  "test_generation",
  "repository_security_scan",
  "repository_code_review",
  "screen_mockup",
  "behavior_table",
] as const;
export type MAction = (typeof M_ACTIONS)[number];

/**
 * Planning, both generators and ranking are "generation" (one run). Review,
 * the per-run security scan with the core rules, and the runbook follow a
 * commit. Remediation (a fix drafted or started from a finding) is not in the
 * list: it was not named as allowed, so it stays refused.
 */
export const M_ALLOWED_ACTIONS: readonly MAction[] = ["generation", "review", "security_scan", "runbook"];

export function mActionAllowed(action: MAction): boolean {
  return M_ALLOWED_ACTIONS.includes(action);
}
