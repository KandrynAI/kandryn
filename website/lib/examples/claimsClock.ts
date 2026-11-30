import type { ClockSegment } from './types';

/**
 * Property and casualty: a review clock the carrier pauses.
 *
 * Shared by the homepage and the P&C industry page. A single fixture is the
 * only way those two can be guaranteed to agree, and they are the pair a
 * reader is most likely to see one after the other.
 *
 * Day-counting convention: each segment is a whole number of elapsed days and
 * the segments are contiguous, so elapsed is their sum. State it on the page.
 */
export const CLAIMS_CLOCK: ClockSegment[] = [
  { days: 2, label: 'In review', counts: true },
  { days: 3, label: 'Waiting for documents', counts: false },
  { days: 1, label: 'In review', counts: true },
];

export const CLAIMS_RULE = 'Pause the review clock while requested documents are outstanding.';

export function elapsedDays(segments: ClockSegment[] = CLAIMS_CLOCK): number {
  return segments.reduce((n, s) => n + s.days, 0);
}

export function countedDays(segments: ClockSegment[] = CLAIMS_CLOCK): number {
  return segments.reduce((n, s) => (s.counts ? n + s.days : n), 0);
}
