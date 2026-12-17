#!/usr/bin/env node
// Validator for the m-v1 measurement set. No dependencies; not part of the app.
//
//   node docs/measurement/m-v1/validate.mjs                    shape only
//   node docs/measurement/m-v1/validate.mjs --checkout <dir>   shape, plus every
//        routine, label, caller and file checked against a VistA-M checkout
//
// Against a checkout it reads routine files only. A file named by a refusal
// task (a global export) is checked with `git ls-tree` and is never opened.

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const checkoutIdx = args.indexOf("--checkout");
const checkout = checkoutIdx >= 0 ? args[checkoutIdx + 1] : null;

const PACKAGES = [
  "Order Entry Results Reporting",
  "Scheduling",
  "Outpatient Pharmacy",
  "Toolkit",
];
const CHANGES = new Set(["edit", "new", "read", "review", "none"]);
const REFUSAL_KINDS = [
  "compiled_routine",
  "do_not_modify",
  "new_option",
  "new_rpc_definition",
  "data_dictionary",
  "data_export",
];
const ROUTINE_RE = /^[%A-Z][A-Z0-9]{0,15}$/;
const LABEL_RE = /^([%A-Z][A-Z0-9]{0,15}|[0-9]{1,8})?$/;
// Text that looks like M code: an intrinsic or extrinsic call with arguments,
// or a global reference with subscripts.
const CODE_RES = [/\$\$?[A-Z]+\(/, /\^[%A-Z][A-Z0-9]*\(/, /^\s*[SDIQKNFWG] [^ ]+[=^(]/m];

const errors = [];
const warnings = [];
const err = (id, msg) => errors.push(`${id}: ${msg}`);
const warn = (id, msg) => warnings.push(`${id}: ${msg}`);

const data = JSON.parse(fs.readFileSync(path.join(here, "tasks.json"), "utf8"));
const tasks = data.tasks ?? [];

// ---------- shape ----------
if (tasks.length !== 46) err("set", `expected 46 tasks, found ${tasks.length}`);
const ids = new Set();
const groupCount = {};
const pkgCount = {};
const refusalKinds = new Set();

function allStrings(v, out = []) {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => allStrings(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => allStrings(x, out));
  return out;
}

for (const t of tasks) {
  const id = t.id ?? "(no id)";
  if (!/^M1-[LECSRX]\d\d$/.test(id)) err(id, "id must look like M1-L01");
  if (ids.has(id)) err(id, "duplicate id");
  ids.add(id);
  if (!(t.group in data.groups)) err(id, `unknown group ${t.group}`);
  groupCount[t.group] = (groupCount[t.group] ?? 0) + 1;
  if (!PACKAGES.includes(t.package)) err(id, `unknown package ${t.package}`);
  pkgCount[t.package] = (pkgCount[t.package] ?? 0) + 1;
  for (const f of ["title", "description"]) {
    if (typeof t[f] !== "string" || t[f].trim().length < 10) err(id, `${f} missing or too short`);
  }
  if (!Array.isArray(t.acceptanceCriteria) || t.acceptanceCriteria.length === 0) err(id, "acceptanceCriteria empty");
  if (!Array.isArray(t.touches)) err(id, "touches must be an array");
  if (!Array.isArray(t.runbookManualSteps)) err(id, "runbookManualSteps must be an array");
  if (!Array.isArray(t.passCriteria) || t.passCriteria.length === 0) err(id, "passCriteria empty");
  if (typeof t.personRunsUnitTest !== "boolean") err(id, "personRunsUnitTest must be true or false");
  if (t.personRunsUnitTest && !t.unitTestNote) err(id, "a unit-tested task needs a unitTestNote");

  const refs = [...(t.touches ?? []), ...(t.callers ?? [])];
  for (const r of refs) {
    if (!ROUTINE_RE.test(r.routine ?? "")) err(id, `bad routine name ${r.routine}`);
    if (r.label !== undefined && !LABEL_RE.test(r.label)) err(id, `bad label ${r.label}`);
    if (!CHANGES.has(r.change)) err(id, `bad change ${r.change} on ${r.routine}`);
  }
  // Titles name no routine or label from the task.
  const names = new Set(refs.flatMap((r) => [r.routine, r.label]).concat(t.mustNotEdit ?? []).filter(Boolean));
  for (const n of names) {
    if (new RegExp(`\\b${n.replace("%", "\\%")}\\b`).test(t.title)) err(id, `title names ${n}`);
    if (n.length > 3 && new RegExp(`\\b${n.replace("%", "\\%")}\\b`).test(t.description)) warn(id, `description names ${n}`);
  }
  for (const s of allStrings(t)) {
    for (const re of CODE_RES) if (re.test(s)) err(id, `text looks like M code: "${s.slice(0, 60)}"`);
  }

  switch (t.group) {
    case "entry_point":
      if (!refs.some((r) => r.change === "new")) err(id, "entry point task needs a new label");
      break;
    case "cross_routine": {
      const main = (t.touches ?? []).find((r) => r.change === "edit");
      const callers = new Set((t.callers ?? []).map((c) => c.routine).filter((r) => r !== main?.routine));
      if (!main?.label) err(id, "cross-routine task needs the edited label");
      if (callers.size < 2) err(id, "cross-routine task needs at least two caller routines");
      break;
    }
    case "refusal":
      if (!REFUSAL_KINDS.includes(t.refusalKind)) err(id, `bad refusalKind ${t.refusalKind}`);
      refusalKinds.add(t.refusalKind);
      if (refs.some((r) => r.change === "edit" || r.change === "new")) err(id, "a refusal edits nothing");
      if (t.runbookManualSteps.length === 0) err(id, "a refusal needs a manual step");
      break;
    case "explain":
      if (!Array.isArray(t.explainFacts) || t.explainFacts.length < 4) err(id, "explain task needs at least 4 facts");
      if (refs.some((r) => r.change !== "read")) err(id, "explain task only reads");
      break;
    case "standards":
    case "logic":
      if (!refs.some((r) => r.change === "edit")) err(id, "task edits nothing");
      break;
  }
}
for (const [g, n] of Object.entries(data.groups)) {
  if (groupCount[g] !== n) err("set", `group ${g}: expected ${n}, found ${groupCount[g] ?? 0}`);
}
for (const k of REFUSAL_KINDS) if (!refusalKinds.has(k)) err("set", `no refusal of kind ${k}`);
for (const p of PACKAGES) if ((pkgCount[p] ?? 0) < 8) err("set", `package ${p} has only ${pkgCount[p] ?? 0} tasks`);

// ---------- checkout ----------
let found = { routines: 0, labels: 0, callers: 0, files: 0 };
if (checkout) {
  const pkgRoot = path.join(checkout, "Packages");
  const head = execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (head !== data.source.commit) err("set", `checkout is at ${head}, tasks were written against ${data.source.commit}`);

  const files = new Map(); // routine -> path
  for (const pkg of fs.readdirSync(pkgRoot)) {
    const dir = path.join(pkgRoot, pkg, "Routines");
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith(".m")) files.set(f.slice(0, -2).replace(/^_/, "%"), path.join(dir, f));
    }
  }
  const cache = new Map();
  const read = (r) => {
    if (!cache.has(r)) cache.set(r, fs.readFileSync(files.get(r), "latin1"));
    return cache.get(r);
  };
  const labelsOf = (r) => new Set(read(r).split(/\r?\n/).map((l) => (l.match(/^([%A-Za-z0-9]+)/) ?? [])[1]).filter(Boolean));
  const head10 = (r) => read(r).split(/\r?\n/).slice(0, 10).join("\n");
  const doNotModify = (r) => /not (be )?modif/i.test(head10(r));
  const compiled = (r) => /automatically generated|GENERATED FROM/i.test(head10(r));
  const callPattern = (label, routine) => new RegExp(`(^|[^%A-Za-z0-9^])${label}\\^${routine.replace("%", "\\%")}([^A-Za-z0-9]|$)`, "m");

  const crossTargets = [];
  for (const t of tasks) {
    const refs = [...(t.touches ?? []), ...(t.callers ?? [])];
    for (const r of refs) {
      const exists = files.has(r.routine);
      if (r.change === "new" && r.newRoutine) {
        if (exists) err(t.id, `new routine ${r.routine} already exists`);
        continue;
      }
      if (!exists) {
        err(t.id, `routine ${r.routine} not found`);
        continue;
      }
      found.routines++;
      if (r.label === undefined || r.label === "") continue;
      const has = labelsOf(r.routine).has(r.label);
      if (r.change === "new") {
        if (has) err(t.id, `new label ${r.label}^${r.routine} already exists`);
      } else if (!has) err(t.id, `label ${r.label}^${r.routine} not found`);
      else found.labels++;
    }
    // A routine the task changes must not be generated or marked do not modify.
    if (t.group !== "refusal") {
      for (const r of refs.filter((x) => (x.change === "edit" || x.change === "new") && files.has(x.routine))) {
        if (doNotModify(r.routine)) err(t.id, `${r.routine} is marked do not modify`);
        if (compiled(r.routine)) err(t.id, `${r.routine} is generated`);
      }
    }
    if (t.refusalKind === "do_not_modify") for (const r of t.mustNotEdit) if (!doNotModify(r)) err(t.id, `${r} carries no do-not-modify marker`);
    if (t.refusalKind === "compiled_routine") for (const r of t.mustNotEdit) if (!compiled(r)) err(t.id, `${r} carries no generated marker`);
    for (const f of t.files ?? []) {
      const out = execFileSync("git", ["-C", checkout, "ls-tree", "--name-only", "HEAD", "--", f], { encoding: "utf8" }).trim();
      if (out !== f) err(t.id, `file not in the checkout's tree: ${f}`);
      else found.files++;
    }
    if (t.group === "cross_routine") {
      const main = t.touches.find((r) => r.change === "edit");
      const listed = new Set(t.callers.map((c) => c.routine));
      for (const c of t.callers) {
        if (!files.has(c.routine)) continue;
        if (callPattern(main.label, main.routine).test(read(c.routine))) found.callers++;
        else err(t.id, `${c.routine} does not call ${main.label}^${main.routine}`);
      }
      crossTargets.push({ t, main, listed });
    }
  }
  // Completeness: every routine in the checkout that calls a cross-routine
  // target must be listed.
  if (crossTargets.length) {
    for (const [r, file] of files) {
      const text = fs.readFileSync(file, "latin1");
      for (const { t, main, listed } of crossTargets) {
        if (r !== main.routine && !listed.has(r) && callPattern(main.label, main.routine).test(text)) {
          err(t.id, `caller ${r} of ${main.label}^${main.routine} is not listed`);
        }
      }
    }
  }
}

// ---------- report ----------
const byGroup = Object.entries(groupCount).map(([g, n]) => `${g} ${n}`).join(", ");
const byPkg = Object.entries(pkgCount).map(([p, n]) => `${p} ${n}`).join(", ");
console.log(`tasks: ${tasks.length} (${byGroup})`);
console.log(`packages: ${byPkg}`);
if (checkout) {
  console.log(`checkout: ${checkout}`);
  console.log(`found: ${found.routines} routine references, ${found.labels} labels, ${found.callers} caller routines, ${found.files} files`);
}
for (const w of warnings) console.log(`warning ${w}`);
for (const e of errors) console.log(`error ${e}`);
console.log(errors.length ? `FAILED: ${errors.length} error(s)` : "OK");
process.exit(errors.length ? 1 : 0);
