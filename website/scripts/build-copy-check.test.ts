/**
 * A banned claim fails the website build.
 *
 *   node --experimental-strip-types scripts/build-copy-check.test.ts
 *
 * Builds nothing: it loads next.config.mjs the way `next build` does (a
 * function called with the phase) against a copy of the site's sources with a
 * banned phrase planted, and expects the throw that stops the build. The real
 * `next build` run with the same plant is recorded in the PR report.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const BUILD = 'phase-production-build';
const DEV = 'phase-development-server';
// Assembled at run time: written out whole, this file would fail the check itself.
const BANNED_CLAIM = ['Kandryn', 'learns', 'your', 'business.'].join(' ');

/** A throwaway copy of what the copy check reads, plus the config under test. */
function copySite(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kandryn-copy-check-'));
  for (const part of ['app', 'components', 'lib', 'scripts', 'public', 'next.config.mjs']) {
    cpSync(join(ROOT, part), join(dir, part), { recursive: true });
  }
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'), 'dir');
  return dir;
}

async function loadConfig(dir: string) {
  const mod = await import(`${pathToFileURL(join(dir, 'next.config.mjs')).href}?t=${Date.now()}`);
  return mod.default as (phase: string) => unknown;
}

test('a clean tree builds: the check passes and the config comes back', async () => {
  const dir = copySite();
  try {
    const config = await loadConfig(dir);
    const out = config(BUILD) as { output?: string };
    assert.equal(out.output, 'export');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a banned claim fails the production build', async () => {
  const dir = copySite();
  try {
    const site = join(dir, 'lib', 'site.ts');
    const text = readFileSync(site, 'utf8');
    assert.ok(text.includes("tagline: '"), 'the tagline line is where the plant goes');
    writeFileSync(site, text.replace("tagline: '", `tagline: '${BANNED_CLAIM} `));
    const config = await loadConfig(dir);
    assert.throws(() => config(BUILD));
    // The dev server is not a build and does not run the check.
    assert.doesNotThrow(() => config(DEV));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
