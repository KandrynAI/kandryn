import test from 'node:test';
import assert from 'node:assert/strict';
import { waitForDecision } from './decisionWait.ts';

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const never = new Promise<never>(() => {});

test('a quick answer is returned as it is', async () => {
  const out = await waitForDecision(Promise.resolve({ status: 'succeeded' }), async () => false, { sleep: () => never });
  assert.deepEqual(out, { kind: 'answered', value: { status: 'succeeded' } });
});

test('a refusal before the decision shows is thrown to the caller', async () => {
  const refused = Promise.reject(new Error('403'));
  await assert.rejects(waitForDecision(refused, async () => false, { sleep: tick }), /403/);
});

test('a long request: resolves as started once the run row shows the decision, without waiting for the answer', async () => {
  let reads = 0;
  const out = await waitForDecision(never, async () => ++reads >= 2, { sleep: tick, pollMs: 1, capMs: 100 });
  assert.deepEqual(out, { kind: 'started' });
  assert.equal(reads, 2);
});

test('no answer and no decision within the cap: pending, not an error', async () => {
  const out = await waitForDecision(never, async () => false, { sleep: tick, pollMs: 10, capMs: 30 });
  assert.deepEqual(out, { kind: 'pending' });
});

test('a failed read of the run row is not a decision, and not an error', async () => {
  const out = await waitForDecision(never, async () => {
    throw new Error('network');
  }, { sleep: tick, pollMs: 10, capMs: 20 });
  assert.deepEqual(out, { kind: 'pending' });
});

test('a failure arriving after it resolved is not left unhandled', async () => {
  let fail!: (e: Error) => void;
  const sent = new Promise<never>((_, rej) => (fail = rej));
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  const out = await waitForDecision(sent, async () => true, { sleep: tick, pollMs: 1 });
  assert.deepEqual(out, { kind: 'started' });
  fail(new Error('late'));
  await new Promise((r) => setTimeout(r, 10));
  process.off('unhandledRejection', onUnhandled);
  assert.deepEqual(unhandled, []);
});
