import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packageLinesView, packagesUnavailable, strayView } from './mPackagesView.ts';
import type { ServedPackages } from './mPackagesView.ts';

const base: ServedPackages = {
  status: 'ready',
  touched: { items: [], more: 0 },
  callsInto: { items: [], more: 0 },
  considered: null,
  strays: {},
};

test('one owned package: one neutral line', () => {
  const lines = packageLinesView({ ...base, touched: { items: [{ name: 'Sample Scheduling', folder: null, owned: true }], more: 0 } });
  assert.equal(lines.length, 1);
  assert.equal(lines[0].heading, 'Packages touched');
  assert.deepEqual(lines[0].items, [{ text: 'Sample Scheduling (owned by this project)', amber: false }]);
});

test('two packages, one not owned, and a call into a third', () => {
  const lines = packageLinesView({
    ...base,
    touched: { items: [{ name: 'A', folder: null, owned: true }, { name: 'B', folder: null, owned: false }], more: 2 },
    callsInto: { items: [{ name: 'C', folder: null, owned: false }], more: 0 },
  });
  assert.deepEqual(lines.map((l) => l.heading), ['Packages touched', 'Calls into']);
  assert.deepEqual(lines[0].items.map((i) => i.amber), [false, true]);
  assert.equal(lines[0].items[1].text, 'B (not owned)');
  assert.equal(lines[0].more, 'and 2 more');
  assert.equal(lines[1].items[0].text, 'C (not owned)');
  // M-3f: a package only called into is normal text, even when not owned.
  assert.equal(lines[1].items[0].amber, false);
});

test('no package list: the folder is named', () => {
  const lines = packageLinesView({ ...base, touched: { items: [{ name: null, folder: 'Scheduling', owned: false }], more: 0 } });
  assert.equal(lines[0].items[0].text, 'No package (by folder): Scheduling (not owned)');
});

test('a declined run shows only what was considered', () => {
  const lines = packageLinesView({ ...base, considered: { items: [{ name: 'A', folder: null, owned: true }], more: 0 } });
  assert.deepEqual(lines.map((l) => l.heading), ['Packages considered']);
  const none = packageLinesView({ ...base, considered: { items: [], more: 0 } });
  assert.equal(none[0].items.length, 0);
});

test('no index: no lines, one sentence; nothing at all for a non-M run', () => {
  const copy = { sentence: 's', action: 'a' };
  assert.deepEqual(packageLinesView({ ...base, status: 'no_index', unavailable: copy }), []);
  assert.deepEqual(packagesUnavailable({ ...base, status: 'no_index', unavailable: copy }), copy);
  assert.deepEqual(packageLinesView(null), []);
  assert.equal(packagesUnavailable(undefined), null);
  assert.equal(packagesUnavailable(base), null);
});

test('a candidate that strays gets one sentence with the packages', () => {
  const copy = { sentence: 'This candidate changed a routine in a package the plan did not name.', action: 'x' };
  assert.equal(strayView([], copy), null);
  assert.equal(strayView(null, copy), null);
  const v = strayView([{ name: 'B', folder: null, owned: false }], copy)!;
  assert.equal(v.packages, 'B (not owned)');
  assert.equal(v.sentence, copy.sentence);
});
