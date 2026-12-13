// The first load of Kandryn's local vulnerability data (SD-1a).
//
//   pnpm --filter @workspace/api-server exec tsx scripts/security-data/seed.ts [source]
//
// source: all (default), npm, NuGet, Maven, PyPI, Go, kev, eol or epss.
// Needs DATABASE_URL. Runs OUTSIDE a Vercel function: npm's bulk export is
// 224 MB and must never be downloaded inside one. The daily refresh
// (dispatcher step 11) takes over from where this leaves each source.
//
// Safe to run again and resumable: an advisory already stored with the same
// or a newer modified date is skipped, so a run that died part-way continues
// by re-reading the export and writing only what is missing. It takes the
// same per-source claim as step 11, so the two never load one source at once.
//
// It downloads only public files from the hosts in
// src/services/securityData/sources.ts and sends nothing from any customer.
// It never prints the connection string.
import { ALL_SOURCES, ECOSYSTEMS, isEcosystem, type SecurityDataSource } from "../../src/services/securityData/sources.js";

/** Small ecosystems first, so a problem shows in seconds rather than after npm. Scores last: they keep only known CVE ids. */
const ALL_ORDER: SecurityDataSource[] = ["osv:NuGet", "osv:Maven", "osv:Go", "osv:PyPI", "osv:npm", "kev", "eol", "epss"];

function parseArg(arg: string): SecurityDataSource[] | null {
  if (arg === "all") return ALL_ORDER;
  if (isEcosystem(arg)) return [`osv:${arg}`];
  if ((ALL_SOURCES as readonly string[]).includes(arg)) return [arg as SecurityDataSource];
  return null;
}

// Checked before the database module is loaded: it throws on import without
// DATABASE_URL, which would hide the message below.
const arg = process.argv[2] ?? "all";
const sources = parseArg(arg);
if (!sources) {
  console.error(`Unknown source "${arg}". Use one of: all, ${ECOSYSTEMS.join(", ")}, kev, eol, epss.`);
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. See docs/security-data-first-load.md.");
  process.exit(2);
}
const { runSeed } = await import("./seedRun.js");
await runSeed(sources);
