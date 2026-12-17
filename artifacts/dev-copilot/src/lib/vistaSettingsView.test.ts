import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPackage, addPrefix, isDirty, remove, showsVistaTab, statusLine, suggestions, toPayload, validPrefix } from './vistaSettingsView.ts';

test('the tab shows only where the server says the section applies', () => {
  assert.equal(showsVistaTab(null), false);
  assert.equal(showsVistaTab(undefined), false);
  assert.equal(showsVistaTab({ applicable: false }), false);
  assert.equal(showsVistaTab({ applicable: true, owned: null, knownPackages: [], canEdit: false }), true);
});

test('status line reads the saved setting', () => {
  assert.equal(statusLine(null), 'Not set. Kandryn looks across every package.');
  assert.equal(statusLine({ packages: ['Kite Club'], prefixes: [] }), 'Set: 1 package.');
  assert.equal(statusLine({ packages: ['A', 'B'], prefixes: ['KT'] }), 'Set: 2 packages and 1 prefix.');
});

test('list edits: trimmed, no repeats, prefixes upper-cased and checked', () => {
  assert.deepEqual(addPackage([], '  Kite   Club '), ['Kite Club']);
  assert.deepEqual(addPackage(['Kite Club'], 'kite club'), ['Kite Club']);
  assert.deepEqual(addPackage([], '   '), []);
  assert.deepEqual(addPrefix([], 'kt'), ['KT']);
  assert.deepEqual(addPrefix(['KT'], 'KT'), ['KT']);
  assert.deepEqual(addPrefix([], '1AB'), []);
  assert.equal(validPrefix('%zz'), true);
  assert.equal(validPrefix('TOOLONGNAME'), false);
  assert.deepEqual(remove(['A', 'B'], 'A'), ['B']);
});

test('payload, dirty check and suggestions', () => {
  assert.equal(toPayload([], []), null);
  assert.deepEqual(toPayload(['A'], []), { packages: ['A'], prefixes: [] });
  assert.equal(isDirty(null, [], []), false);
  assert.equal(isDirty(null, ['A'], []), true);
  assert.equal(isDirty({ packages: ['A'], prefixes: [] }, ['A'], []), false);
  assert.deepEqual(suggestions(['Kite Club', 'Weather'], ['kite club']), ['Weather']);
  assert.deepEqual(suggestions(undefined, []), []);
});
