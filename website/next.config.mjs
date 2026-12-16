import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PHASE_PRODUCTION_BUILD } from 'next/constants.js';

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Fully static site — no server runtime. See spec §3.
  output: 'export',
  images: { unoptimized: true },
  trailingSlash: true,
  reactStrictMode: true,
};

/**
 * The marketing copy check runs as part of every production build, so a
 * banned claim, a model vendor name outside the allowlist or a new em dash in
 * lib/site.ts fails the build. It lives here rather than in the `build` script
 * because the Vercel project's buildCommand is `next build`, which bypasses
 * package.json scripts; next.config is loaded by every `next build`, however
 * it is started. A non-zero exit throws, and the throw stops the build.
 */
export default function config(phase) {
  if (phase === PHASE_PRODUCTION_BUILD) {
    execFileSync(process.execPath, [fileURLToPath(new URL('./scripts/check-copy.mjs', import.meta.url))], {
      stdio: 'inherit',
    });
  }
  return nextConfig;
}
