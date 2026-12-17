import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TO_BE_ASSIGNED, formFrom, patchLabel, releaseDirty, releaseProblems, toReleasePayload } from './vistaReleaseView.ts';

test('the patch id reads "To be assigned" until one is set', () => {
  assert.equal(patchLabel(null), TO_BE_ASSIGNED);
  assert.equal(patchLabel({ packageVersion: '1.0', patchId: null, siteProgrammer: null, testNaming: 'namespaced' }), TO_BE_ASSIGNED);
  assert.equal(patchLabel({ packageVersion: '1.0', patchId: 'ZZS*1.0*12', siteProgrammer: null, testNaming: 'zz' }), 'ZZS*1.0*12');
});

test('an empty form sends null and a filled one is trimmed and upper-cased', () => {
  assert.equal(toReleasePayload(formFrom(null)), null);
  assert.deepEqual(toReleasePayload({ packageVersion: ' 1.0 ', patchId: 'zzs*1.0*12', siteProgrammer: 'isf/ab', testNaming: 'zz' }), {
    packageVersion: '1.0',
    patchId: 'ZZS*1.0*12',
    siteProgrammer: 'ISF/AB',
    testNaming: 'zz',
  });
});

test('each field the server would refuse gets one hint', () => {
  assert.deepEqual(releaseProblems(formFrom(null)), []);
  assert.equal(releaseProblems({ packageVersion: 'one', patchId: '', siteProgrammer: '', testNaming: 'namespaced' }).length, 1);
  assert.equal(releaseProblems({ packageVersion: '', patchId: 'ZZS-12', siteProgrammer: '', testNaming: 'namespaced' }).length, 1);
  assert.match(releaseProblems({ packageVersion: '2.0', patchId: 'ZZS*1.0*12', siteProgrammer: '', testNaming: 'namespaced' })[0], /must match/);
  assert.equal(releaseProblems({ packageVersion: '', patchId: '', siteProgrammer: 'a<b', testNaming: 'namespaced' }).length, 1);
});

test('dirty only when what would be sent differs', () => {
  const saved = { packageVersion: '1.0', patchId: null, siteProgrammer: 'ISF/AB', testNaming: 'namespaced' as const };
  assert.equal(releaseDirty(saved, { packageVersion: '1.0', patchId: '', siteProgrammer: 'isf/ab', testNaming: 'namespaced' }), false);
  assert.equal(releaseDirty(saved, { packageVersion: '1.0', patchId: '', siteProgrammer: 'ISF/AB', testNaming: 'zz' }), true);
});
