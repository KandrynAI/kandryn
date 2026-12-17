import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mRepositoryLines, M_REPOSITORY_LINE } from './mRepositoryView.ts';

test('an M repository shows the neutral line and the server sentence', () => {
  assert.deepEqual(mRepositoryLines({ state: 'not_ready', sentence: 'M generation is not available yet.' }), [
    M_REPOSITORY_LINE,
    'M generation is not available yet.',
  ]);
  assert.deepEqual(mRepositoryLines({ state: 'not_enabled', sentence: 'M support is not turned on for this workspace.' }), [
    M_REPOSITORY_LINE,
    'M support is not turned on for this workspace.',
  ]);
  assert.deepEqual(mRepositoryLines({ state: 'ready', sentence: null }), [M_REPOSITORY_LINE]);
});

test('any other repository shows nothing', () => {
  assert.equal(mRepositoryLines(null), null);
  assert.equal(mRepositoryLines(undefined), null);
});
