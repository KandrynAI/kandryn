import { EntryCollector, failed, finish, runtime } from "./common.js";
import type { ParseResult } from "./types.js";

/**
 * go.mod. From Go 1.17 a module's go.mod lists every module it builds with,
 * direct and indirect (`// indirect`), at the selected version, so each
 * require line is exact. A `replace` is applied: to another module version it
 * moves the entry, to a local directory it removes it (there is no registry
 * version to match).
 */
export function parseGoMod(text: string, path: string): ParseResult {
  if (!/^\s*module\s+\S/m.test(text)) return failed();
  const requires: Array<{ mod: string; version: string; line: number; indirect: boolean }> = [];
  const replaces = new Map<string, { mod: string; version: string | null }>();
  let block: string | null = null;
  let goVersion: string | null = null;

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const indirect = /\/\/\s*indirect\b/.test(raw);
    const line = raw.replace(/\/\/.*$/, "").trim();
    if (line === "") continue;
    if (block) {
      if (line === ")") {
        block = null;
        continue;
      }
      handle(block, line, i + 1, indirect);
      continue;
    }
    const m = /^(require|replace|exclude|retract)\s*\(\s*$/.exec(line);
    if (m) {
      block = m[1];
      continue;
    }
    const d = /^(go|toolchain|require|replace|exclude|retract|module|godebug)\s+(.*)$/.exec(line);
    if (!d) continue;
    if (d[1] === "go") goVersion = d[2].trim();
    else handle(d[1], d[2].trim(), i + 1, indirect);
  }

  function handle(directive: string, rest: string, lineNo: number, indirect: boolean): void {
    const parts = rest.split(/\s+/).map((p) => p.replace(/^"(.*)"$/, "$1"));
    if (directive === "require" && parts.length >= 2) {
      requires.push({ mod: parts[0], version: parts[1], line: lineNo, indirect });
    } else if (directive === "replace") {
      const arrow = parts.indexOf("=>");
      if (arrow < 1) return;
      const from = arrow === 2 ? `${parts[0]}@${parts[1]}` : parts[0];
      const to = parts[arrow + 1];
      const toVersion = parts[arrow + 2] ?? null;
      if (to) replaces.set(from, { mod: to, version: toVersion });
    }
  }

  const c = new EntryCollector();
  for (const r of requires) {
    const rep = replaces.get(`${r.mod}@${r.version}`) ?? replaces.get(r.mod);
    if (rep && rep.version == null) continue; // replaced by a local directory
    const mod = rep ? rep.mod : r.mod;
    const version = rep?.version ?? r.version;
    if (!/^v\d/.test(version)) continue;
    c.add({ ecosystem: "Go", name: mod, version, exact: true, line: r.line, direct: !r.indirect });
  }
  // The go directive is a minimum toolchain from Go 1.21, so it is not exact.
  const go = goVersion ? runtime("go", goVersion, false, path) : null;
  return finish(c, { runtimes: go ? [go] : [] });
}
