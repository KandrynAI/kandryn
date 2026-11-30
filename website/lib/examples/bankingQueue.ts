/**
 * Banking: two applications, one status, two destinations.
 *
 * "Pending" is a status, not a routing decision. The fixture carries the
 * reason, because the reason is what the rule reads.
 */
export type PendingReason = 'documented-exception' | 'missing-documents';

export interface LoanApplication {
  reference: string;
  status: string;
  reason: PendingReason;
  reasonLabel: string;
}

export const BANKING_APPLICATIONS: LoanApplication[] = [
  {
    reference: 'APP-4417',
    status: 'Pending',
    reason: 'documented-exception',
    reasonLabel: 'Documented policy exception, qualifying category',
  },
  {
    reference: 'APP-4420',
    status: 'Pending',
    reason: 'missing-documents',
    reasonLabel: 'Awaiting income documentation',
  },
];

export const BANKING_RULE =
  'Qualifying documented exceptions go to second approval. Missing-document cases go to follow-up.';

export const SECOND_APPROVAL = 'Second approval';
export const DOCUMENT_FOLLOW_UP = 'Document follow-up';

export function routeTo(app: LoanApplication): string {
  return app.reason === 'documented-exception' ? SECOND_APPROVAL : DOCUMENT_FOLLOW_UP;
}
