/**
 * "Checks only a person can do for this M change" (M-3a): derived from the
 * change itself, never boilerplate. Pure. Each item is a fixed sentence of
 * ours with names filled in; nothing here says the change is compliant,
 * correct or safe.
 */
import type { MNeededItem, SuggestionFile } from "../../../../../shared/types/codeSuggestion.js";
import { neededLine } from "./needed.js";
import { routineNameFromPath } from "./routineRules.js";
import type { ReleaseSettings } from "./releaseSettings.js";
import { mStandardsView, type MStandardsView } from "./standardsChecks.js";

export const M_CHECKS_HEADING = "Checks only a person can do for this M change";
export const M_NEEDED_HEADING = "Needed, not made by Kandryn";
export const M_EARLY_ACCESS = "M generation is in early access. Results are not yet measured.";

/** Packages whose changes need a clinical reviewer: orders, pharmacy, allergies. */
const CLINICAL_PACKAGE = /\b(ORDER|PHARMACY|ALLERG|INPATIENT MEDICATIONS|OUTPATIENT|CONTROLLED SUBSTANCES|PSO|PSJ)\b/i;
/** Routine namespaces of the same areas, for a routine the index has no package for. */
const CLINICAL_PREFIX = /^(OR|PS|GMRA)/;

export interface MChangeView {
  /** One heading line, then the items, in order. */
  checks: string[];
  /** What the change needs that Kandryn did not make, one line each. */
  needed: string[];
  /** Amber notes about routines changed under the owned-package rule. */
  notes: string[];
  earlyAccess: string;
  /** Kandryn's text checks on the candidate's routines (M-4), from what was stored. */
  standards: MStandardsView;
}

/** The checks, the needed list and the notes for one M suggestion. */
export function mChangeView(input: {
  files: Pick<SuggestionFile, "op" | "filePath" | "applyStatus" | "applyDetail">[];
  needed: MNeededItem[];
  release: ReleaseSettings | null;
}): MChangeView {
  const applied = input.files.filter((f) => f.applyStatus === "applied" && /\.m$/i.test(f.filePath));
  const routines = applied.map((f) => routineNameFromPath(f.filePath) ?? f.filePath);
  const changed = applied.filter((f) => f.op !== "delete");
  const checks: string[] = [];

  // The patch number and line 2: always.
  const patch = input.release?.patchId ?? null;
  const full = applied.filter((f) => f.applyDetail?.mLine2 === "patch_list_full").map((f) => routineNameFromPath(f.filePath) ?? f.filePath);
  if (changed.length > 0) {
    checks.push(
      patch
        ? `Check that ${patch} is the patch this change ships under, and that line 2 of each changed routine lists its number.`
        : "No patch id is set for this project, so line 2 of each changed routine was left as it was. Add the patch number when it is assigned.",
    );
  }
  if (full.length) checks.push(`The patch list on line 2 of ${full.join(", ")} is full, so the patch number was not added. Add it by hand.`);

  // The needed items are shown once, in their own list, never repeated here (M-3e).
  const needed = input.needed.map(neededLine);

  const calls = new Map<string, string | null>();
  for (const f of applied) for (const c of f.applyDetail?.mOtherPackageCalls ?? []) calls.set(c.call, c.package);
  for (const [call, pkg] of calls) {
    checks.push(`This change calls ${call}${pkg ? ` in ${pkg}` : " in another package"}. Check that your package has the agreement to call it.`);
  }

  if (applied.length > 0) {
    checks.push(`Run the unit tests for ${routines.join(", ")} in your own account, and read the results.`);
    checks.push(`Run the VA's XINDEX checker on ${routines.join(", ")} in your own account.`);
  }

  // M-3c: a new direct write to a global the standards checks found.
  const writes = applied
    .filter((f) => f.applyDetail?.mCheck?.findings?.some((x) => x.ruleId === "global_direct_write" && x.origin === "new"))
    .map((f) => routineNameFromPath(f.filePath) ?? f.filePath);
  if (writes.length > 0) {
    checks.push(
      `This change writes directly to a global in ${writes.join(", ")}. Check that your package owns that global and that no FileMan or documented call should be used instead.`,
    );
  }

  const clinical = applied.some(
    (f) =>
      (f.applyDetail?.mPackage && CLINICAL_PACKAGE.test(f.applyDetail.mPackage)) ||
      CLINICAL_PREFIX.test(routineNameFromPath(f.filePath) ?? ""),
  );
  if (clinical) checks.push("This change touches orders, pharmacy or allergies. Ask a clinical reviewer to look at it, not only a developer.");

  const notes = applied
    .filter((f) => f.applyDetail?.mRoutine === "do_not_modify_owned")
    .map(
      (f) =>
        `${routineNameFromPath(f.filePath) ?? f.filePath} says it should not be modified. It was changed because its package is one this project owns.`,
    );

  return { checks, needed, notes, earlyAccess: M_EARLY_ACCESS, standards: mStandardsView(input.files) };
}
