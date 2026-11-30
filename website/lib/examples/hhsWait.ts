import type { Milestone } from './types';

/**
 * Government health and human services: which milestone starts the wait.
 *
 * The point of the example is that two defensible definitions give two
 * different numbers, so both are computed from the same milestones rather
 * than written down as prose.
 *
 * Day-counting convention: whole days between two dates, so a referral on
 * May 1 and a first service on May 10 is 9 days, not 10.
 */
export const HHS_MILESTONES: Milestone[] = [
  { date: '2026-05-01', label: 'Referral received' },
  { date: '2026-05-04', label: 'Eligibility confirmed' },
  { date: '2026-05-06', label: 'Service authorized' },
  { date: '2026-05-10', label: 'First service delivered' },
];

export const HHS_RULE = 'The measure begins at service authorization.';

const DAY_MS = 24 * 60 * 60 * 1000;

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

function dateOf(label: string): string {
  const m = HHS_MILESTONES.find((x) => x.label === label);
  if (!m) throw new Error(`Unknown milestone: ${label}`);
  return m.date;
}

/** The program's own measure: authorization to first service. */
export function waitFromAuthorization(): number {
  return daysBetween(dateOf('Service authorized'), dateOf('First service delivered'));
}

/** The other reading, kept so the page can show what changes. */
export function waitFromReferral(): number {
  return daysBetween(dateOf('Referral received'), dateOf('First service delivered'));
}
