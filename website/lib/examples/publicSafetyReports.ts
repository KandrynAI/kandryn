/**
 * Public safety: two reports on one incident, with different owners.
 *
 * The incident reference is shared on purpose. An implementation that filters
 * the queue at incident level puts both reports in front of the supervisor,
 * which is the mistake the example exists to expose. No personal data.
 */
export type ReportState = 'submitted' | 'returned-for-correction';

export interface IncidentReport {
  reference: string;
  incident: string;
  state: ReportState;
  stateLabel: string;
  owner: string;
  nextAction: string;
}

export const SUPERVISORY_REVIEW = 'Supervisory review';
export const AUTHOR_CORRECTION = 'Author correction queue';

export const PUBLIC_SAFETY_REPORTS: IncidentReport[] = [
  {
    reference: 'RPT-1182-A',
    incident: 'INC-1182',
    state: 'submitted',
    stateLabel: 'Submitted',
    owner: 'Supervisor',
    nextAction: 'Approve or return',
  },
  {
    reference: 'RPT-1182-B',
    incident: 'INC-1182',
    state: 'returned-for-correction',
    stateLabel: 'Returned for correction',
    owner: 'Author',
    nextAction: 'Correct and resubmit',
  },
];

export const PUBLIC_SAFETY_RULE =
  'Submitted reports go to the supervisor. Reports returned for correction stay with the author until resubmitted.';

export function queueFor(report: IncidentReport): string {
  return report.state === 'submitted' ? SUPERVISORY_REVIEW : AUTHOR_CORRECTION;
}

/** Resubmission is the transition the acceptance test has to cover. */
export function queueAfterResubmission(): string {
  return SUPERVISORY_REVIEW;
}
