/**
 * Which package a routine belongs to (M-2a). Pure.
 *
 * A VistA repository may carry a package list (`Packages.csv`): one package
 * per row with its folder, its namespace prefixes and its FileMan file
 * numbers, continued on following rows whose first column is empty. A prefix
 * written `!ABC` says routines starting ABC belong to another package.
 *
 * The package is taken, in this order:
 *   packages_csv  the list names the routine's folder, or (no folder match)
 *                 the longest of its prefixes the routine name starts with;
 *   folder        no list, or the list does not place it: the routine's
 *                 folder (the one above a `Routines` folder, else its own);
 *   prefix        a routine at the repository root with no list entry: the
 *                 first two characters of its name, the shortest namespace.
 */
import type { PackageSource } from "@workspace/db";

export interface PackageEntry {
  name: string;
  folder: string | null;
  prefixes: string[];
  excludedPrefixes: string[];
  fileNumbers: string[];
}

/** The package list file a repository may carry, wherever it sits; case-insensitive. */
export function isPackageListPath(path: string): boolean {
  return /(^|\/)packages\.csv$/i.test(path);
}

/** One CSV line into fields; quoted fields may hold commas and doubled quotes. */
function csvFields(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQuotes) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') inQuotes = false;
      else cur += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

const PREFIX = /^!?[%A-Za-z][A-Za-z0-9]{0,15}$/;
const FILE_NUMBER = /^[0-9]+(\.[0-9]+)?$/;

/**
 * Read a package list. Never throws; a file without the expected header
 * gives an empty list, and a malformed value is dropped, never guessed.
 */
export function parsePackageList(text: string): PackageEntry[] {
  if (typeof text !== "string") return [];
  const lines = text.split(/\r\n|\n|\r/);
  const header = csvFields(lines[0] ?? "").map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const iName = col("package name");
  const iFolder = col("directory name");
  const iPrefix = col("prefixes");
  const iFiles = col("file numbers");
  if (iName === -1 || iPrefix === -1) return [];
  const out: PackageEntry[] = [];
  let current: PackageEntry | null = null;
  for (const line of lines.slice(1)) {
    if (line.trim() === "") continue;
    const f = csvFields(line);
    const name = (f[iName] ?? "").trim();
    if (name) {
      const folder = iFolder === -1 ? "" : (f[iFolder] ?? "").trim();
      current = { name: name.slice(0, 120), folder: folder ? folder.slice(0, 200) : null, prefixes: [], excludedPrefixes: [], fileNumbers: [] };
      out.push(current);
    }
    if (!current) continue;
    const prefix = (f[iPrefix] ?? "").trim();
    if (PREFIX.test(prefix)) {
      if (prefix.startsWith("!")) current.excludedPrefixes.push(prefix.slice(1));
      else current.prefixes.push(prefix);
    }
    const file = iFiles === -1 ? "" : (f[iFiles] ?? "").trim();
    if (FILE_NUMBER.test(file) && !current.fileNumbers.includes(file)) current.fileNumbers.push(file);
  }
  return out;
}

/** The folder a routine sits in: the one above `Routines`, else its own; null at the root. */
export function routineFolder(path: string): string | null {
  const parts = path.split("/").slice(0, -1);
  if (parts.length === 0) return null;
  const last = parts[parts.length - 1];
  if (/^routines$/i.test(last)) return parts.length >= 2 ? parts[parts.length - 2] : null;
  return last;
}

/** The longest listed prefix the name starts with, unless that package excludes a longer one. */
function byPrefix(name: string, packages: PackageEntry[]): PackageEntry | null {
  let best: PackageEntry | null = null;
  let bestLen = 0;
  for (const p of packages) {
    for (const prefix of p.prefixes) {
      if (prefix.length > bestLen && name.startsWith(prefix)) {
        const excluded = p.excludedPrefixes.some((x) => x.length > prefix.length && name.startsWith(x));
        if (!excluded) {
          best = p;
          bestLen = prefix.length;
        }
      }
    }
  }
  return best;
}

export function packageFor(
  path: string,
  routineName: string,
  packages: PackageEntry[],
): { name: string | null; source: PackageSource | null } {
  const folder = routineFolder(path);
  if (packages.length > 0) {
    if (folder) {
      const byFolder = packages.find((p) => p.folder !== null && p.folder.toLowerCase() === folder.toLowerCase());
      if (byFolder) return { name: byFolder.name, source: "packages_csv" };
    }
    const prefixed = byPrefix(routineName, packages);
    if (prefixed) return { name: prefixed.name, source: "packages_csv" };
  }
  if (folder) return { name: folder.slice(0, 120), source: "folder" };
  const prefix = routineName.replace(/^%/, "").slice(0, 2);
  return prefix ? { name: prefix, source: "prefix" } : { name: null, source: null };
}
