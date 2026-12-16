import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canScanAgain, findingsHeader, observationsTitle, orderFindings, partialLines, ruleTagLine } from './securityScanView.ts';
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

test('Scan again is offered after an approved, a partly scanned or a coverage-blocked scan; never on a gate a finding blocks or an override cleared', () => {
  const done = (gate: string, gateDecision: 'approved' | 'blocked', findings: AegisFinding[] = [], extra = {}) =>
    canScanAgain({ securityScanStatus: 'done', securityGate: gate, securityScan: { gateDecision, findings, ...extra } });
  // Offered: an approved scan, a partly scanned one, and one blocked only because a file could not be scanned.
  assert.equal(done('approved', 'approved', [f('medium', 'introduced')]), true);
  assert.equal(done('approved', 'approved', [], { partialFiles: [{ filePath: 'a.ts', unsentRanges: [[10, 20]] }] }), true);
  assert.equal(done('blocked', 'blocked', [f('medium', 'introduced')], { unscannedFiles: ['b.ts'] }), true);
  // Refused: a gate a critical or high finding blocks, new or already in the file, and an overridden gate.
  assert.equal(done('blocked', 'blocked', [f('high', 'introduced')]), false);
  assert.equal(done('blocked', 'blocked', [f('critical', 'existing')]), false);
  assert.equal(done('blocked', 'blocked', [f('high')], { unscannedFiles: ['b.ts'] }), false);
  assert.equal(done('approved', 'blocked', [f('high', 'introduced')]), false);
  // Not while a scan runs, and not before one finished (a failed first scan shows the plain Scan button).
  assert.equal(canScanAgain({ securityScanStatus: 'running', securityGate: 'pending', securityScan: null }), false);
  assert.equal(canScanAgain({ securityScanStatus: 'failed', securityGate: null, securityScan: null }), false);
  assert.equal(canScanAgain({ securityScanStatus: null }), false);
});

test('a finding shows its rule id and 2025 category when it has them, and nothing new when it does not', () => {
  assert.equal(ruleTagLine({ ruleId: 'CORE-01', owasp2025: 'A05:2025 - Injection' }), 'CORE-01 · A05:2025 - Injection');
  assert.equal(ruleTagLine({ owasp2025: 'A04:2025 - Cryptographic Failures' }), 'A04:2025 - Cryptographic Failures');
  assert.equal(ruleTagLine({ ruleId: 'CORE-03', owasp2025: null }), 'CORE-03');
  assert.equal(ruleTagLine({}), null);
  assert.equal(ruleTagLine({ ruleId: null, owasp2025: '' }), null);
});
