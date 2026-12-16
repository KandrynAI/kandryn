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

/** Every named feature an edition can turn on. Nothing reads m_language_pack yet. */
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
