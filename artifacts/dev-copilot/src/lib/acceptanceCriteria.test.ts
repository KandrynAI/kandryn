import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  JIRA_CRITERIA_HINT,
  VERIA_ALL_ADDRESSED,
  VERIA_NO_COVERAGE,
  VERIA_NO_CRITERIA,
  criteriaSourceLabel,
  isJiraItem,
  veriaCoverageNote,
} from './acceptanceCriteria.ts';

test('source labels are plain words, and nothing for an unrecorded source', () => {
  assert.equal(criteriaSourceLabel('jira_field'), 'From a Jira field');
  assert.equal(criteriaSourceLabel('jira_description'), 'From the Jira description');
  assert.equal(criteriaSourceLabel('kandryn'), 'Entered in Kandryn');
  assert.equal(criteriaSourceLabel(null), null);
  assert.equal(criteriaSourceLabel(undefined), null);
});

test('the Jira hint names both places and no vendor', () => {
  assert.match(JIRA_CRITERIA_HINT, /project settings/);
  assert.match(JIRA_CRITERIA_HINT, /Acceptance Criteria heading/);
  assert.doesNotMatch(JIRA_CRITERIA_HINT, /—/);
  assert.equal(isJiraItem('jira'), true);
  assert.equal(isJiraItem('azure-devops'), false);
  assert.equal(isJiraItem(null), false);
});

test('Veria: no criteria is a muted line, never the green one', () => {
  assert.deepEqual(veriaCoverageNote({ hasCriteria: false, covered: 0, partial: 0, missed: 0 }), { text: VERIA_NO_CRITERIA, tone: 'muted' });
  // Even if the model reported coverage against criteria that do not exist.
  assert.deepEqual(veriaCoverageNote({ hasCriteria: false, covered: 2, partial: 0, missed: 0 }), { text: VERIA_NO_CRITERIA, tone: 'muted' });
});

test('Veria: green only when there were criteria and every reported one is covered', () => {
  assert.deepEqual(veriaCoverageNote({ hasCriteria: true, covered: 3, partial: 0, missed: 0 }), { text: VERIA_ALL_ADDRESSED, tone: 'green' });
  assert.equal(veriaCoverageNote({ hasCriteria: true, covered: 2, partial: 1, missed: 0 }), null);
  assert.equal(veriaCoverageNote({ hasCriteria: true, covered: 2, partial: 0, missed: 1 }), null);
});

test('Veria: criteria but an empty report claims nothing', () => {
  assert.deepEqual(veriaCoverageNote({ hasCriteria: true, covered: 0, partial: 0, missed: 0 }), { text: VERIA_NO_COVERAGE, tone: 'muted' });
  assert.deepEqual(veriaCoverageNote({ hasCriteria: null, covered: 0, partial: 0, missed: 0 }), { text: VERIA_NO_COVERAGE, tone: 'muted' });
});
