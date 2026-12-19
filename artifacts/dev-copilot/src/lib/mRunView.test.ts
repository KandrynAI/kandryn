import { test } from 'node:test';
import assert from 'node:assert/strict';
import { M_CHECKS_HEADING, M_CLAIM_WORDS, M_NEEDED_HEADING, M_NEEDED_NOTE, mBlocks } from './mRunView.ts';

const view = {
  checks: ['Run the unit tests for ZZXDEMO in your own account, and read the results.'],
  needed: ['Option: a new menu option for the report'],
  notes: ['ZZXDEMO says it should not be modified. It was changed because its package is one this project owns.'],
  earlyAccess: 'M generation is in early access. Results are not yet measured.',
};

test('no view, no blocks', () => {
  assert.deepEqual(mBlocks(null), []);
  assert.deepEqual(mBlocks(undefined), []);
});

test('notes, then the needed list, then the checks, empty ones left out', () => {
  assert.deepEqual(mBlocks(view).map((b) => b.key), ['notes', 'needed', 'checks']);
  assert.deepEqual(mBlocks({ ...view, notes: [], needed: [] }).map((b) => b.key), ['checks']);
  assert.equal(mBlocks(view)[1].heading, M_NEEDED_HEADING);
  assert.equal(mBlocks(view)[2].heading, M_CHECKS_HEADING);
});

test('no fixed wording calls a change compliant, correct or safe', () => {
  for (const s of [M_CHECKS_HEADING, M_NEEDED_HEADING, M_NEEDED_NOTE, view.earlyAccess]) assert.doesNotMatch(s, M_CLAIM_WORDS);
});

// M-3c ------------------------------------------------------------------
import { NO_CHANGE_HEADING, declineEntries, mCommitRefusal, splitDeclined } from './mRunView.ts';

const notScored = { code: 'm_not_scored', sentence: 'This change was not scored, so it cannot be committed.', action: 'Re-run this item.' };

test('a decline is split from the changes and never offered as a candidate', () => {
  const planner = { agent: 'claude', explanation: 'A data export change.', mDeclined: true, mDeclinedBy: 'planner' as const, mView: { ...view, needed: ['Data export: add HELD'] } };
  const fovea = { agent: 'openai', explanation: 'Not a routine change.', mDeclined: true, mDeclinedBy: 'agent' as const, mView: null };
  const change = { agent: 'claude', explanation: 'x', mDeclined: false };
  const { declined, changes } = splitDeclined([planner, fovea, change]);
  assert.deepEqual(declined, [planner, fovea]);
  assert.deepEqual(changes, [change]);
  assert.deepEqual(declineEntries(declined), [
    { who: 'Planner', reason: 'A data export change.', needed: ['Data export: add HELD'] },
    { who: 'Fovea', reason: 'Not a routine change.', needed: [] },
  ]);
  assert.doesNotMatch(NO_CHANGE_HEADING, M_CLAIM_WORDS);
});

test('every other run: nothing is a decline', () => {
  const s = [{ agent: 'claude', explanation: 'x' }, { agent: 'openai', explanation: 'y' }];
  assert.deepEqual(splitDeclined(s), { declined: [], changes: s });
});

test('an unscored M change cannot be committed from the page; a scored one and any other change can', () => {
  assert.deepEqual(mCommitRefusal({ agent: 'claude', explanation: '', mNotScored: notScored }), notScored);
  assert.equal(mCommitRefusal({ agent: 'claude', explanation: '', mNotScored: null }), null);
  assert.equal(mCommitRefusal({ agent: 'claude', explanation: '' }), null);
  assert.equal(mCommitRefusal(null), null);
});
