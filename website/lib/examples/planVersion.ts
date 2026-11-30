/**
 * Health insurance: which plan version a claim is reviewed against.
 *
 * The receipt date is in the fixture precisely because the rule ignores it.
 * An example that only carries the field the rule uses cannot show a reader
 * what the rule decides.
 */
export interface PlanVersion {
  label: string;
  /** Inclusive first day this version is effective. */
  effectiveFrom: string;
}

export const PLAN_VERSIONS: PlanVersion[] = [
  { label: 'December version', effectiveFrom: '2026-01-01' },
  { label: 'January version', effectiveFrom: '2027-01-01' },
];

export const PLAN_CLAIM = {
  serviceDate: '2026-12-29',
  receiptDate: '2027-01-04',
};

export const PLAN_RULE = 'The service date selects the effective configuration.';

/** The latest version whose effective date is on or before the service date. */
export function versionForServiceDate(serviceDate: string): PlanVersion {
  const eligible = PLAN_VERSIONS.filter((v) => Date.parse(v.effectiveFrom) <= Date.parse(serviceDate));
  const chosen = eligible[eligible.length - 1];
  if (!chosen) throw new Error(`No plan version effective on ${serviceDate}`);
  return chosen;
}
