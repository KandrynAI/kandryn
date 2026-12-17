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
