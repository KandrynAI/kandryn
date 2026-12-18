import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findingLine, standardsSection } from './mStandards.ts';
import { M_CLAIM_WORDS } from './mRunView.ts';
import type { MStandardsView } from '@/services/api';

const line = (severity: 'fatal' | 'standard' | 'warning', n: number, section: string | null = '2.4') => ({
  routine: 'ZZXDEMO',
  line: n,
  severity,
  severityWord: severity[0].toUpperCase() + severity.slice(1),
  ruleId: 'r',
  description: 'A command is written in lowercase.',
  section,
});

const base: MStandardsView = {
  heading: 'Standards checks',
  state: 'new',
  summary: '2 new in this change. These are Kandryn\'s text checks. The VA checker in your own account is the check that counts.',
  newFindings: [line('fatal', 9, null), line('standard', 8)],
  existingCount: 1,
  existingLine: '1 already in the file before this change',
  existing: [line('warning', 3)],
  notChecked: [],
  notCheckedCopy: null,
  counts: { newFatal: 1, newStandard: 1 },
};

test('no view, no section', () => {
  assert.equal(standardsSection(null), null);
  assert.equal(standardsSection(undefined), null);
});

test('new findings in the server order, then one collapsed line for what was already there', () => {
  const s = standardsSection(base)!;
  assert.deepEqual(s.newLines, [
    'ZZXDEMO line 9. Fatal. A command is written in lowercase.',
    'ZZXDEMO line 8. Standard. A command is written in lowercase. Standard section 2.4.',
  ]);
  assert.equal(s.existingLine, '1 already in the file before this change');
  assert.equal(s.existingLines.length, 1);
});

test('clean: the summary only, no collapsed line', () => {
  const clean = { ...base, state: 'clean' as const, summary: 'No problems found by Kandryn\'s text checks. The VA checker in your own account is the check that counts.', newFindings: [], existing: [], existingCount: 0, existingLine: null };
  const s = standardsSection(clean)!;
  assert.deepEqual(s.newLines, []);
  assert.equal(s.existingLine, null);
  assert.equal(s.summary, clean.summary);
});

test('could not run: each routine with its reference and the action', () => {
  const s = standardsSection({
    ...base,
    state: 'not_checked',
    newFindings: [],
    existing: [],
    existingCount: 0,
    existingLine: null,
    notChecked: [{ routine: 'ZZXDEMO', reference: 'a1b2c3d4e5f6' }],
    notCheckedCopy: { code: 'm_check_not_run', sentence: "Kandryn's text checks could not run on this routine.", action: 'Run the VA checker in your own account.' },
  } as MStandardsView)!;
  assert.deepEqual(s.notCheckedLines, ["ZZXDEMO: Kandryn's text checks could not run on this routine. Reference a1b2c3d4e5f6."]);
  assert.equal(s.notCheckedAction, 'Run the VA checker in your own account.');
});

test('no wording calls a change compliant, correct or safe', () => {
  const s = standardsSection(base)!;
  for (const t of [s.summary, ...s.newLines, findingLine(line('warning', 1))]) assert.doesNotMatch(t, M_CLAIM_WORDS);
});
