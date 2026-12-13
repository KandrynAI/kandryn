import { asObject, EntryCollector, failed, finish, isPlainVersion, parseJsonObject, runtime } from "./common.js";
import type { ParseResult, RuntimeHint } from "./types.js";

/**
 * PyPI: requirements.txt and Pipfile.lock, plus the runtime files a Python
 * project states its version in. Pipfile and pyproject.toml are TOML, which
 * this PR has no parser for: they are recorded as unsupported, except that a
 * single `requires-python` line is read for the runtime.
 */

/** PEP 503: lowercase, runs of - _ . become one -. */
export function normalizePypiName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, "-");
}

const REQUIREMENT = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(\[[^\]]*\])?\s*(.*)$/;

/** requirements.txt: `==` is exact, anything else is a range, no spec is "*". */
export function parseRequirements(text: string): ParseResult {
  const c = new EntryCollector();
  let unresolved = 0;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    let line = lines[i];
    // Continuation lines join onto the requirement they started on.
    while (line.endsWith("\\") && i + 1 < lines.length) line = line.slice(0, -1) + " " + lines[++i];
    line = line.replace(/(^|\s)#.*$/, "").trim();
    if (line === "" || line.startsWith("-")) continue; // -r, -c, -e, --index-url and the like
    line = line.replace(/\s--\S.*$/, "").split(";")[0].trim(); // per-line options, environment markers
    if (line === "") continue;
    // A URL, a path or a direct reference has no registry version.
    if (/:\/\//.test(line) || /^[./~]/.test(line) || /\s@\s/.test(line) || /^[^\s=<>!~]+@/.test(line)) continue;
    const m = REQUIREMENT.exec(line);
    if (!m) {
      unresolved++;
      continue;
    }
    const name = normalizePypiName(m[1]);
    const spec = m[3].replace(/\s+/g, "");
    if (spec === "") {
      c.add({ ecosystem: "PyPI", name, version: "*", exact: false, line: lineNo, direct: true });
      continue;
    }
    if (!/^(===?|~=|!=|<=?|>=?)/.test(spec)) {
      unresolved++;
      continue;
    }
    const pin = /^===?([^,*]+)$/.exec(spec);
    if (pin && isPlainVersion(pin[1])) {
      c.add({ ecosystem: "PyPI", name, version: pin[1], exact: true, line: lineNo, direct: true });
    } else {
      c.add({ ecosystem: "PyPI", name, version: spec, exact: false, line: lineNo, direct: true });
    }
  }
  return finish(c, { unresolved });
}

/** Pipfile.lock: every locked package, exact. Which are direct lives in Pipfile (TOML), so it is null. */
export function parsePipfileLock(text: string, path: string): ParseResult {
  const obj = parseJsonObject(text);
  if (!obj || (!asObject(obj.default) && !asObject(obj.develop))) return failed();
  const c = new EntryCollector();
  for (const section of ["default", "develop"]) {
    for (const [name, raw] of Object.entries(asObject(obj[section]) ?? {})) {
      const v = asObject(raw)?.version;
      if (typeof v !== "string") continue; // git, path or editable entries
      const m = /^===?(.+)$/.exec(v.trim());
      if (!m || !isPlainVersion(m[1])) continue;
      c.add({ ecosystem: "PyPI", name: normalizePypiName(name), version: m[1], exact: true, direct: null });
    }
  }
  const requires = asObject(asObject(obj._meta)?.requires);
  const full = runtime("python", requires?.python_full_version, true, path);
  const short = runtime("python", requires?.python_version, false, path);
  return finish(c, { runtimes: full ? [full] : short ? [short] : [] });
}

/** `requires-python` from a pyproject.toml [project] table, read as a line, never as TOML. */
export function requiresPython(text: string, path: string): RuntimeHint | null {
  let table = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      table = header[1].trim();
      continue;
    }
    if (table !== "project") continue;
    const m = /^requires-python\s*=\s*(["'])([^"']+)\1/.exec(line);
    if (m) return runtime("python", m[2], false, path);
  }
  return null;
}
