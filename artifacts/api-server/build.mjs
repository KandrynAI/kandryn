import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";
import esbuildPluginPino from "esbuild-plugin-pino";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";

// Plugins (e.g. 'esbuild-plugin-pino') may use `require` to resolve dependencies
globalThis.require = createRequire(import.meta.url);

const artifactDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * The security rule packs (SD-2) are data files read from disk under tsx. The
 * function ships no source tree, so the bundle replaces the one module that
 * reads them with one that embeds every pack file found at build time. A new
 * pack file therefore reaches the bundle with no code change.
 */
const PACKS_DIR = path.resolve(artifactDir, "src/services/rulePacks/packs");
function rulePacksPlugin() {
  return {
    name: "kandryn-rule-packs",
    setup(build) {
      build.onLoad({ filter: /[\\/]services[\\/]rulePacks[\\/]packSource\.ts$/ }, () => {
        const files = [];
        const walk = (dir, prefix, depth) => {
          for (const n of readdirSync(dir).sort()) {
            const p = path.join(dir, n);
            if (statSync(p).isDirectory()) {
              if (depth < 1) walk(p, `${prefix}${n}/`, depth + 1);
            } else if (n.endsWith(".json")) {
              const text = readFileSync(p, "utf8");
              JSON.parse(text); // a malformed pack fails the build here
              files.push({ name: `${prefix}${n}`, text });
            }
          }
        };
        walk(PACKS_DIR, "", 0);
        const contents =
          `export const PACKS_DIR = "(embedded)";\n` +
          `const FILES = ${JSON.stringify(files)};\n` +
          `export function readPackFiles() { return FILES.map((f) => ({ ...f })); }\n`;
        return { contents, loader: "js", watchFiles: files.map((f) => path.join(PACKS_DIR, f.name)) };
      });
    },
  };
}

async function buildAll() {
  const distDir = path.resolve(artifactDir, "dist");
  await rm(distDir, { recursive: true, force: true });

  await esbuild({
    entryPoints: [
      // Local-dev/standalone server entry (validateEnv + app.listen)
      path.resolve(artifactDir, "src/index.ts"),
      // Vercel serverless entry: exports the Express app, no listen. Bundled to
      // self-contained JS here so @vercel/node ships built JS (the api/index.js
      // shim re-exports dist/serverless.mjs) instead of re-typechecking the TS
      // source under its own stricter compiler pass.
      path.resolve(artifactDir, "src/serverless.ts"),
    ],
    platform: "node",
    bundle: true,
    format: "esm",
    outdir: distDir,
    outExtension: { ".js": ".mjs" },
    logLevel: "info",
    // Some packages may not be bundleable, so we externalize them, we can add more here as needed.
    // Some of the packages below may not be imported or installed, but we're adding them in case they are in the future.
    // Examples of unbundleable packages:
    // - uses native modules and loads them dynamically (e.g. sharp)
    // - use path traversal to read files (e.g. @google-cloud/secret-manager loads sibling .proto files)
    external: [
      "*.node",
      "sharp",
      "better-sqlite3",
      "sqlite3",
      "canvas",
      "bcrypt",
      "argon2",
      "fsevents",
      "re2",
      "farmhash",
      "xxhash-addon",
      "bufferutil",
      "utf-8-validate",
      "ssh2",
      "cpu-features",
      "dtrace-provider",
      "isolated-vm",
      "lightningcss",
      "pg-native",
      "oracledb",
      "mongodb-client-encryption",
      "nodemailer",
      "handlebars",
      "knex",
      "typeorm",
      "protobufjs",
      "onnxruntime-node",
      "@tensorflow/*",
      "@prisma/client",
      "@mikro-orm/*",
      "@grpc/*",
      "@swc/*",
      "@aws-sdk/*",
      "@azure/*",
      "@opentelemetry/*",
      "@google-cloud/*",
      "@google/*",
      "googleapis",
      "firebase-admin",
      "@parcel/watcher",
      "@sentry/profiling-node",
      "@tree-sitter/*",
      "aws-sdk",
      "classic-level",
      "dd-trace",
      "ffi-napi",
      "grpc",
      "hiredis",
      "kerberos",
      "leveldown",
      "miniflare",
      "mysql2",
      "newrelic",
      "odbc",
      "piscina",
      "realm",
      "ref-napi",
      "rocksdb",
      "sass-embedded",
      "sequelize",
      "serialport",
      "snappy",
      "tinypool",
      "usb",
      "workerd",
      "wrangler",
      "zeromq",
      "zeromq-prebuilt",
      "playwright",
      "puppeteer",
      "puppeteer-core",
      "electron",
    ],
    sourcemap: "linked",
    plugins: [
      rulePacksPlugin(),
      // pino relies on workers to handle logging, instead of externalizing it we use a plugin to handle it
      esbuildPluginPino({ transports: ["pino-pretty"] })
    ],
    // Make sure packages that are cjs only (e.g. express) but are bundled continue to work in our esm output file
    banner: {
      js: `import { createRequire as __bannerCrReq } from 'node:module';
import __bannerPath from 'node:path';
import __bannerUrl from 'node:url';

globalThis.require = __bannerCrReq(import.meta.url);
globalThis.__filename = __bannerUrl.fileURLToPath(import.meta.url);
globalThis.__dirname = __bannerPath.dirname(globalThis.__filename);
    `,
    },
  });
}

buildAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
