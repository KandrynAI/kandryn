import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeSummary } from './runFailures.ts';
import { previewCardState } from './changePreview.ts';

/** M-3f, fix a: a suggestion that did not apply changed nothing, and says what it tried to change. */
const failed = (p: string) => ({ filePath: p, applyStatus: 'failed', linesAdded: 0, linesRemoved: 0 });
const applied = (p: string, a: number, r: number) => ({ filePath: p, applyStatus: 'applied', linesAdded: a, linesRemoved: r });

test('a suggestion that did not apply: no "files changed", no line counts, the files it tried', () => {
  const s = changeSummary([failed('Packages/Order Entry/Routines/ORWU.m'), failed('R/ORWU16.m'), failed('R/SDWU.m')]);
  assert.equal(s.text, 'Did not apply. It tried to change 3 files: ORWU.m, ORWU16.m, SDWU.m.');
  assert.equal(s.added, null);
  assert.equal(s.removed, null);
  assert.doesNotMatch(s.text, /files changed|\+0/);
  // One failed file among applied ones still means nothing was changed.
  assert.equal(changeSummary([applied('a.ts', 3, 1), failed('b.ts')]).added, null);
  const many = changeSummary(Array.from({ length: 7 }, (_, i) => failed(`f${i}.m`)));
  assert.match(many.text, /f4\.m and 2 more\.$/);
});

test('an applied suggestion reads as before', () => {
  const s = changeSummary([applied('a.ts', 3, 1), applied('b.ts', 2, 0)]);
  assert.deepEqual(s, { text: '2 files changed', added: 5, removed: 1 });
  assert.equal(changeSummary([applied('a.ts', 1, 0)]).text, '1 file changed');
});

test('the change preview never lists a file that did not apply as "changed"', () => {
  const preview = {
    kinds: [{ kind: 'behavior', files: [{ path: 'R/ORWU.m', op: 'edit', rule: 'behavior.m_routine' }] }],
    unclassified: [],
  };
  const notApplied = previewCardState({ preview: preview as never, previewStatus: 'ready', files: [{ applyStatus: 'failed' }] });
  assert.equal(notApplied.kind, 'list');
  if (notApplied.kind !== 'list') return;
  assert.equal(notApplied.notApplied, true);
  assert.equal(notApplied.rows[0].files[0].opLabel, 'tried to change');
  const ok = previewCardState({ preview: preview as never, previewStatus: 'ready', files: [{ applyStatus: 'applied' }] });
  assert.equal(ok.kind === 'list' && ok.rows[0].files[0].opLabel, 'changed');
});
