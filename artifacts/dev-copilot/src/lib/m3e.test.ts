/**
 * M-3e: the run page tidy-ups (a to d) and the same-change confidence line.
 * The plan-review sentence (e) and the stack line (f) are written by the
 * server and tested there (`scoringInput.test.ts`, `m3eRunPage.test.ts`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidateTabWords, declinedNeeded, declineEntries, mBlocks, M_CLAIM_WORDS, NEEDED_MORE, neededForScreen } from './mRunView.ts';
import { standardsSection } from './mStandards.ts';
import { confidenceFigure, SAME_CHANGE_TEXT } from './runFailures.ts';

test('a. a run that ended with no code change says so on the candidate tab, never Not scored or Did not apply', () => {
  assert.deepEqual(candidateTabWords({ mDeclined: false }, true), { noChange: true });
  assert.deepEqual(candidateTabWords({ mDeclined: true }, false), { noChange: true });
  assert.deepEqual(candidateTabWords({}, false), { noChange: false });
});

test('b. a needed item is never cut inside a word; a long one ends with (more in the report)', () => {
  const short = 'Option: a new menu option for the held orders report';
  assert.equal(neededForScreen(short), short);
  const long = `Data export: ${'the export of held orders by division '.repeat(30)}`.trim();
  const shown = neededForScreen(long);
  assert.ok(shown.endsWith(` ${NEEDED_MORE}`));
  const body = shown.slice(0, -NEEDED_MORE.length - 1);
  assert.ok(long.startsWith(body));
  // The cut falls between words: the next character of the original is a space.
  assert.equal(long[body.length], ' ');
  assert.ok(shown.length <= 600 + NEEDED_MORE.length + 1);
  // One unbroken word longer than the limit is still cut, and still points to the report.
  assert.ok(neededForScreen('x'.repeat(700)).endsWith(NEEDED_MORE));
});

const needed = ['Data export: add HELD to the export', 'Option: a menu option for the report'];
const view = {
  checks: ['Run the unit tests for ZZXDEMO in your own account, and read the results.', `Make this by hand, outside Kandryn: ${needed[0]}`],
  needed,
  notes: [],
  earlyAccess: 'M generation is in early access. Results are not yet measured.',
};

test('c. on a declined run the needed items and the person checks show each item once', () => {
  const blocks = mBlocks(view);
  const all = blocks.flatMap((b) => b.lines);
  for (const n of needed) assert.equal(all.filter((l) => l.includes(n)).length, 1, n);

  // The "No code change proposed" panel already lists one: the candidate's blocks leave it out.
  const declined = [{ agent: 'claude', explanation: 'Not a routine change.', mDeclined: true, mDeclinedBy: 'agent' as const, mView: { ...view, needed: [needed[0]] } }];
  const elsewhere = declinedNeeded(declined);
  const rest = mBlocks(view, elsewhere).flatMap((b) => b.lines);
  assert.ok(!rest.some((l) => l.includes(needed[0])));
  assert.ok(rest.some((l) => l.includes(needed[1])));

  // Two declines listing the same item: the panel shows it once.
  const twice = declineEntries([
    { agent: 'claude', explanation: 'a', mDeclined: true, mView: { ...view, needed: [needed[0]] } },
    { agent: 'openai', explanation: 'b', mDeclined: true, mView: { ...view, needed: [needed[0]] } },
  ]);
  assert.equal(twice.flatMap((e) => e.needed).length, 1);
});

const base = {
  heading: 'Standards checks',
  summary: 'No routine in this candidate was checked.',
  newFindings: [],
  existing: [],
  existingCount: 0,
  existingLine: null,
  notChecked: [],
  notCheckedCopy: null,
  counts: { newFatal: 0, newStandard: 0 },
};

test('d. the Standards checks box is hidden when no routine was changed', () => {
  assert.equal(standardsSection({ ...base, state: 'no_routine' } as never), null);
  assert.notEqual(standardsSection({ ...base, state: 'clean', summary: 'Nothing found.' } as never), null);
});

test('the same change by both candidates: a sentence in place of the confidence figure', () => {
  assert.deepEqual(confidenceFigure({ confidence: 0, sameChange: true }), { kind: 'same', text: SAME_CHANGE_TEXT });
  assert.equal(SAME_CHANGE_TEXT, 'Both candidates made the same change');
  assert.deepEqual(confidenceFigure({ confidence: 81.6 }), { kind: 'figure', text: '82%' });
  for (const s of [SAME_CHANGE_TEXT, NEEDED_MORE]) assert.doesNotMatch(s, M_CLAIM_WORDS);
});
