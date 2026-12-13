import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canScanAgain, findingsHeader, observationsTitle, orderFindings, partialLines } from './securityScanView.ts';
import type { AegisFinding } from '../services/api.ts';

const f = (severity: AegisFinding['severity'], origin?: AegisFinding['origin']): AegisFinding => ({
  id: `${severity}-${origin}`,
  severity,
  owasp: 'A03:Injection',
  title: 't',
  detail: 'd',
  remediation: 'r',
  ...(origin ? { origin } : {}),
});

test('the findings header counts new and already in the file, never observations', () => {
  assert.equal(findingsHeader([f('high', 'introduced'), f('low', 'unknown'), f('medium', 'existing')]), '2 new · 1 already in the file');
  assert.equal(findingsHeader([f('medium')]), '1 finding');
  assert.equal(findingsHeader([f('info')]), 'No findings');
  assert.equal(observationsTitle(3), 'Observations (not findings) · 3');
});

test('new findings are listed first', () => {
  const out = orderFindings([f('critical', 'existing'), f('low', 'introduced')]);
  assert.deepEqual(out.map((x) => x.origin), ['introduced', 'existing']);
});

test('a partly scanned file says which lines were not scanned', () => {
  assert.deepEqual(partialLines({ partialFiles: [{ filePath: 'src/a.ts', unsentRanges: [[1, 60], [240, 300]] }] }), [
    'Partly scanned: src/a.ts. Not scanned for lack of space: lines 1-60, 240-300.',
  ]);
  assert.deepEqual(partialLines({}), []);
});

test('Scan again is offered on a finished scan, not while running and not on an overridden gate', () => {
  assert.equal(canScanAgain({ securityScanStatus: 'done', securityGate: 'approved', securityScan: { gateDecision: 'approved' } }), true);
  assert.equal(canScanAgain({ securityScanStatus: 'done', securityGate: 'blocked', securityScan: { gateDecision: 'blocked' } }), true);
  assert.equal(canScanAgain({ securityScanStatus: 'done', securityGate: 'approved', securityScan: { gateDecision: 'blocked' } }), false);
  assert.equal(canScanAgain({ securityScanStatus: 'running', securityGate: 'pending', securityScan: null }), false);
  assert.equal(canScanAgain({ securityScanStatus: null }), false);
});
