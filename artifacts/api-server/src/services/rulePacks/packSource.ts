/**
 * Where the rule packs come from (SD-2).
 *
 * Under tsx (tests, scripts, local dev) this reads every *.json file in
 * ./packs and ./packs/languages from disk. The esbuild bundle replaces this
 * module with one that embeds the same files at build time (build.mjs,
 * `rulePacksPlugin`), because the serverless function ships no source tree.
 * Either way, a new pack file reaches the reader with no code change.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface PackFile {
  /** Path relative to the packs directory, for messages only. */
  name: string;
  text: string;
}

export const PACKS_DIR = fileURLToPath(new URL("./packs", import.meta.url));

/** Every *.json file under `dir`, one level of sub-folders deep, in a stable order. */
export function readPackFiles(dir: string = PACKS_DIR): PackFile[] {
  const out: PackFile[] = [];
  const walk = (d: string, prefix: string, depth: number) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) {
        if (depth < 1) walk(p, `${prefix}${n}/`, depth + 1);
      } else if (n.endsWith(".json")) {
        out.push({ name: `${prefix}${n}`, text: readFileSync(p, "utf8") });
      }
    }
  };
  walk(dir, "", 0);
  return out;
}
