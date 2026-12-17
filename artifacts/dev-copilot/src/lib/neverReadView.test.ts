import { test } from 'node:test';
import assert from 'node:assert/strict';
import { neverReadLine } from './neverReadView.ts';

test('nothing at zero, when never counted, or with only unknown kinds', () => {
  assert.equal(neverReadLine(null), null);
  assert.equal(neverReadLine(undefined), null);
  assert.equal(neverReadLine({ total: 0, kinds: [] }), null);
  assert.equal(neverReadLine({ total: 2, kinds: [{ kind: 'paths', count: 2 }] }), null);
});

test('the count, the kinds with their counts, and the reason', () => {
  const line = neverReadLine({
    total: 1203,
    kinds: [
      { kind: 'global_export', count: 1200 },
      { kind: 'environment', count: 3 },
    ],
  });
  assert.deepEqual(line && { h: line.headline, k: line.kinds }, {
    h: '1,203 files in this repository are never read by Kandryn',
    k: 'Global exports (1,200), environment files (3).',
  });
  assert.match(line!.reason, /never reads, sends or stores/);
});

test('one file reads in the singular', () => {
  assert.equal(neverReadLine({ total: 1, kinds: [{ kind: 'health_message', count: 1 }] })?.headline, '1 file in this repository is never read by Kandryn');
});
