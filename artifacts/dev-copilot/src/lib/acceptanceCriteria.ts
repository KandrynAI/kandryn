/**
 * Display rules for a work item's acceptance criteria (0057): where they came
 * from, where Kandryn looks for a Jira item's, and what the Veria panel may
 * claim about them. Kept out of the .tsx files so they can be tested.
 */

export type CriteriaSource = 'kandryn' | 'jira_field' | 'jira_description';

/** Said under "no acceptance criteria" for a Jira item, wherever that is said. */
export const JIRA_CRITERIA_HINT =
  'For a Jira item, Kandryn looks for them in the field chosen in project settings, or under an Acceptance Criteria heading in the description.';

/** Where the criteria came from, in plain words; null when it was not recorded. */
export function criteriaSourceLabel(source: CriteriaSource | null | undefined): string | null {
  switch (source) {
    case 'jira_field':
      return 'From a Jira field';
    case 'jira_description':
      return 'From the Jira description';
    case 'kandryn':
      return 'Entered in Kandryn';
    default:
      return null;
  }
}

/** Whether an item came from Jira, from its `source` column. */
export function isJiraItem(source: string | null | undefined): boolean {
  return source === 'jira';
}

export const VERIA_NO_CRITERIA = 'No acceptance criteria to check against.';
export const VERIA_ALL_ADDRESSED = 'All acceptance criteria addressed.';
export const VERIA_NO_COVERAGE = 'Veria did not report coverage for the criteria.';

/**
 * What the Veria panel says above its coverage rows.
 *  - no criteria: a muted line, never the green one;
 *  - criteria, and every reported one covered: the green line;
 *  - criteria, and nothing reported: a muted line, because an empty report is
 *    not evidence that anything was addressed;
 *  - otherwise nothing above the rows.
 * `hasCriteria` null means not known (no work item on the response); then only
 * the coverage lists decide.
 */
export function veriaCoverageNote(input: {
  hasCriteria: boolean | null;
  covered: number;
  partial: number;
  missed: number;
}): { text: string; tone: 'muted' | 'green' } | null {
  const reported = input.covered + input.partial + input.missed;
  if (input.hasCriteria === false) return { text: VERIA_NO_CRITERIA, tone: 'muted' };
  if (reported === 0) return { text: VERIA_NO_COVERAGE, tone: 'muted' };
  if (input.partial === 0 && input.missed === 0) return { text: VERIA_ALL_ADDRESSED, tone: 'green' };
  return null;
}
