/**
 * Measurement script for the M routine reader. Not a test and not part of
 * the test run (its name does not end in .test.ts).
 *
 *   npx tsx src/services/mIndex/measure.ts <folder outside the repository>
 *
 * Reads every `.m` file under the folder and prints totals only: never a
 * routine name, a line or any code, so its output can be pasted anywhere.
 * The reader itself never touches the file system; only this script does.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { readRoutine } from "./readRoutine.js";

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
  const t = {
    files: 0,
    routinesRead: 0,
    notM: 0,
    notMReasons: {} as Record<string, number>,
    lines: 0,
    labels: 0,
    labelsWithFormalList: 0,
    calls: 0,
    routineCalls: 0,
    localCalls: 0,
    extrinsicCalls: 0,
    globalRefs: 0,
    globalRefsSet: 0,
    globalRefsKill: 0,
    globalRefsRead: 0,
    globalRefsLock: 0,
    globalRefsUnclear: 0,
    fileManCalls: 0,
    fileManCallsWithFileNumber: 0,
    unresolvedLines: 0,
    indirectionLines: 0,
    xecuteLines: 0,
    nakedReferenceLines: 0,
    stoppedLines: 0,
    doNotModify: 0,
    compiled: 0,
    testRoutines: 0,
    nameMatchesFile: 0,
    withHeader: 0,
  };
  for (const path of routineFiles(dir)) {
    t.files++;
    const r = readRoutine(readFileSync(path, "latin1"), path);
    if (r.status === "not_m_routine") {
      t.notM++;
      t.notMReasons[r.reason] = (t.notMReasons[r.reason] ?? 0) + 1;
      continue;
    }
    t.routinesRead++;
    t.lines += r.lines.length;
    t.labels += r.entryPoints.length;
    t.labelsWithFormalList += r.entryPoints.filter((e) => e.params !== null).length;
    t.calls += r.callEdges.length;
    t.routineCalls += r.callEdges.filter((e) => !e.local).length;
    t.localCalls += r.callEdges.filter((e) => e.local).length;
    t.extrinsicCalls += r.callEdges.filter((e) => e.kind === "extrinsic").length;
    for (const d of r.dataRefs) {
      if (d.kind !== "global") continue;
      t.globalRefs++;
      if (d.access === "set") t.globalRefsSet++;
      else if (d.access === "kill") t.globalRefsKill++;
      else if (d.access === "read") t.globalRefsRead++;
      else if (d.access === "lock") t.globalRefsLock++;
      else t.globalRefsUnclear++;
    }
    t.fileManCalls += r.m.fileManCalls.length;
    t.fileManCallsWithFileNumber += r.m.fileManCalls.filter((f) => f.fileNumber !== null).length;
    t.unresolvedLines += new Set(r.unresolved.map((u) => u.line)).size;
    t.indirectionLines += r.unresolved.filter((u) => u.reason === "indirection").length;
    t.xecuteLines += r.unresolved.filter((u) => u.reason === "xecute").length;
    t.nakedReferenceLines += r.m.nakedReferenceLines.length;
    t.stoppedLines += r.m.stoppedLines.length;
    if (r.m.doNotModify) t.doNotModify++;
    if (r.m.compiled) t.compiled++;
    if (r.m.testRoutine) t.testRoutines++;
    if (r.file.matches) t.nameMatchesFile++;
    if (r.m.header !== null) t.withHeader++;
  }
  const pct = (n: number) => (t.lines === 0 ? "0" : ((100 * n) / t.lines).toFixed(2));
  process.stdout.write(
    JSON.stringify(
      { ...t, indirectionLinePercent: pct(t.indirectionLines), unresolvedLinePercent: pct(t.unresolvedLines) },
      null,
      2,
    ) + "\n",
  );
}

main();
