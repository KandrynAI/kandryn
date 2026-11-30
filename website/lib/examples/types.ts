/**
 * Shared types for the worked examples.
 *
 * Every example on the site is a fictional operating rule applied to fictional
 * data. The pages render these values; they never restate a number in prose
 * that the fixture does not produce, which is what stops the homepage and the
 * P&C page drifting apart.
 */

/** One interval in a clock that some states pause. */
export interface ClockSegment {
  days: number;
  label: string;
  /** Whether this interval accumulates toward the measured total. */
  counts: boolean;
}

/** A dated milestone on a service or case timeline. */
export interface Milestone {
  /** ISO date, so day arithmetic is done on real dates, not on labels. */
  date: string;
  label: string;
}
