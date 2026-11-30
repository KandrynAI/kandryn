/**
 * The worked-example assertions from the brief, section A7.
 *
 * `website/` has no test runner and adding one would be a new dependency for
 * six assertions, so this runs on Node's own type stripping:
 *
 *   node --experimental-strip-types scripts/examples.test.ts
 *
 * Every number the site prints comes from `lib/examples/`, and this file is
 * what stops one of them being edited on a page without the fixture moving
 * with it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { CLAIMS_CLOCK, countedDays, elapsedDays } from '../lib/examples/claimsClock.ts';
import { waitFromAuthorization, waitFromReferral } from '../lib/examples/hhsWait.ts';
import { expectedRefund, money, RETAIL_LINE } from '../lib/examples/retailRefund.ts';
import {
  BANKING_APPLICATIONS,
  DOCUMENT_FOLLOW_UP,
  routeTo,
  SECOND_APPROVAL,
} from '../lib/examples/bankingQueue.ts';
import { PLAN_CLAIM, versionForServiceDate } from '../lib/examples/planVersion.ts';
import {
  AUTHOR_CORRECTION,
  PUBLIC_SAFETY_REPORTS,
  queueAfterResubmission,
  queueFor,
  SUPERVISORY_REVIEW,
} from '../lib/examples/publicSafetyReports.ts';

test('claims: 3 review days across 6 elapsed days', () => {
  assert.equal(countedDays(), 3);
  assert.equal(elapsedDays(), 6);
  // The pause is the whole point: without it the two numbers are the same.
  assert.equal(CLAIMS_CLOCK.filter((s) => !s.counts).length, 1);
});

test('HHS: 4 days from authorization, 9 days from referral', () => {
  assert.equal(waitFromAuthorization(), 4);
  assert.equal(waitFromReferral(), 9);
});

test('retail: $40 expected refund', () => {
  assert.equal(expectedRefund(), 40);
  assert.equal(money(expectedRefund()), '$40');
  assert.equal(RETAIL_LINE.originalPrice - RETAIL_LINE.allocatedDiscount, 40);
});

test('banking: exception to second approval, missing documents to follow-up', () => {
  const [exception, missing] = BANKING_APPLICATIONS;
  assert.equal(routeTo(exception), SECOND_APPROVAL);
  assert.equal(routeTo(missing), DOCUMENT_FOLLOW_UP);
  // Same status, different destination. That is the finding.
  assert.equal(exception.status, missing.status);
});

test('health insurance: service date selects the version, not the receipt date', () => {
  assert.equal(versionForServiceDate(PLAN_CLAIM.serviceDate).label, 'December version');
  assert.equal(versionForServiceDate('2027-01-01').label, 'January version');
  // The claim arrives inside the January window and still reviews against
  // December. Reading the receipt date instead would give the other answer,
  // which is the implementation error the example exists to catch.
  assert.equal(versionForServiceDate(PLAN_CLAIM.receiptDate).label, 'January version');
  assert.notEqual(
    versionForServiceDate(PLAN_CLAIM.serviceDate).label,
    versionForServiceDate(PLAN_CLAIM.receiptDate).label,
  );
});

test('public safety: two reports on one incident, separate owners', () => {
  const [submitted, returned] = PUBLIC_SAFETY_REPORTS;
  assert.equal(submitted.incident, returned.incident);
  assert.notEqual(submitted.owner, returned.owner);
  assert.equal(queueFor(submitted), SUPERVISORY_REVIEW);
  assert.equal(queueFor(returned), AUTHOR_CORRECTION);
  assert.equal(queueAfterResubmission(), SUPERVISORY_REVIEW);
});
