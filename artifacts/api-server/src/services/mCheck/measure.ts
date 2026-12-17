/**
 * Measurement script for the M standards checker. Not a test and not part
 * of the test run (its name does not end in .test.ts).
 *
 *   npx tsx src/services/mCheck/measure.ts <folder outside the repository>
 *
 * Checks every `.m` file under the folder and prints totals by rule only:
 * never a routine name, a line or any code, so its output can be pasted
 * anywhere. The checker itself never touches the file system; only this
 * script does.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { checkRoutine } from "./checkRoutine.js";
import { M_RULES } from "./rules.js";

function routineFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    if (name === ".git") continue;
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) routineFiles(path, out);
    else if (/\.m$/i.test(name)) out.push(path);
  }
  return out;
}

function main(): void {
  const dir = process.argv[2];
  if (!dir) {
    process.stderr.write("usage: measure.ts <folder>\n");
    process.exit(2);
  }
  const findings: Record<string, number> = {};
  const routines: Record<string, number> = {};
  for (const r of M_RULES) {
    findings[r.id] = 0;
    routines[r.id] = 0;
  }
  let files = 0;
  let notChecked = 0;
  let clean = 0;
  const started = Date.now();
  for (const path of routineFiles(dir)) {
    files++;
    const result = checkRoutine({ text: readFileSync(path, "latin1"), fileName: path });
    if (result.status !== "checked") {
      notChecked++;
      continue;
    }
    if (result.findings.length === 0) clean++;
    const hit = new Set<string>();
    for (const f of result.findings) {
      findings[f.ruleId]++;
      hit.add(f.ruleId);
    }
    for (const id of hit) routines[id]++;
  }
  const byRule = M_RULES.map((r) => ({ rule: r.id, findings: findings[r.id], routines: routines[r.id] }));
  process.stdout.write(
    JSON.stringify({ files, notChecked, routinesWithNoFindings: clean, elapsedMs: Date.now() - started, byRule }, null, 2) + "\n",
  );
}

main();
