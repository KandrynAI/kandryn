import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SECRETS_COULD_NOT_RUN, SECRETS_LOADING, SECRETS_NONE, secretsView } from './secretsView.ts';

test('every state of the secrets check has its own view', () => {
  assert.deepEqual(secretsView({ loading: true, error: null, data: undefined }), { kind: 'loading', text: SECRETS_LOADING });
  assert.deepEqual(secretsView({ loading: false, error: null, data: { status: 'not_committed' } }), { kind: 'hidden' });
  const none = secretsView({ loading: false, error: null, data: { status: 'checked', results: [], filesChecked: 2, notChecked: [] } });
  assert.deepEqual(none, { kind: 'checked', found: [], none: SECRETS_NONE, notChecked: [] });
  const found = secretsView({
    loading: false,
    error: null,
    data: {
      status: 'checked',
      results: [{ kind: 'secret', secretKind: 'payment_key', filePath: 'src/pay.ts', line: 12 }],
      filesChecked: 1,
      notChecked: [{ filePath: '.env', reason: 'env_file' }, { filePath: 'a.ts', reason: 'no_diff' }],
    },
  });
  assert.equal(found.kind, 'checked');
  if (found.kind === 'checked') {
    assert.deepEqual(found.found, [{ key: 'src/pay.ts:12:payment_key', where: 'src/pay.ts:12', label: 'Payment provider key' }]);
    assert.equal(found.none, null);
    assert.equal(found.notChecked.length, 2);
    assert.match(found.notChecked[0], /never read/);
  }
});

test('a failure shows failureCopy wording, never raw error text', () => {
  const server = secretsView({
    loading: false,
    error: null,
    data: { status: 'failed', failure: { code: 'secret_check_failed', sentence: 'S.', action: 'A.' }, reference: 'abc123abc123' },
  });
  assert.deepEqual(server, { kind: 'error', sentence: 'S.', action: 'A.', reference: 'abc123abc123' });
  const raw = Object.assign(new Error('relation "suggestion_files" does not exist'), { body: { error: 'Failed query: select …' } });
  const view = secretsView({ loading: false, error: raw, data: undefined });
  assert.equal(view.kind, 'error');
  if (view.kind === 'error') {
    assert.equal(view.sentence, SECRETS_COULD_NOT_RUN);
    assert.ok(!JSON.stringify(view).includes('relation') && !JSON.stringify(view).includes('Failed query'));
  }
});
