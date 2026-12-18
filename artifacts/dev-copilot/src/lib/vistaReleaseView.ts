/**
 * The release settings on the VistA tab (M-3a): the package version, the patch
 * id this work ships under, the site and programmer text for line 1 of a new
 * routine, and how test routines are named. The server validates and decides
 * who may change them; this holds the form, the hints and the wording. In
 * `lib/` because a `.tsx` cannot be tested here.
 */
import type { VistaRelease } from '@/services/api';

export const TO_BE_ASSIGNED = 'To be assigned';

export const RELEASE_INTRO =
  'Used when Kandryn writes a change to an M routine. With a patch id set, its number is added to line 2 of each changed routine; without one, line 2 is left as it was.';

export interface ReleaseForm {
  packageVersion: string;
  patchId: string;
  siteProgrammer: string;
  testNaming: 'namespaced' | 'zz';
}

const VERSION = /^[0-9]{1,4}(\.[0-9]{1,4}){0,3}$/;
const PATCH_ID = /^%?[A-Z][A-Z0-9]{0,7}\*[0-9]+(\.[0-9]+)*\*[0-9]{1,6}$/;
const SITE = /^[A-Z0-9][A-Z0-9 /._-]{0,59}$/;

export function formFrom(release: VistaRelease | null | undefined): ReleaseForm {
  return {
    packageVersion: release?.packageVersion ?? '',
    patchId: release?.patchId ?? '',
    siteProgrammer: release?.siteProgrammer ?? '',
    testNaming: release?.testNaming ?? 'namespaced',
  };
}

/** The patch id as shown: the saved id, or "To be assigned". */
export function patchLabel(release: VistaRelease | null | undefined): string {
  return release?.patchId ?? TO_BE_ASSIGNED;
}

/** One hint per field the server would refuse, in the order the fields are shown. Empty when it can be saved. */
export function releaseProblems(form: ReleaseForm): string[] {
  const out: string[] = [];
  const version = form.packageVersion.trim();
  const patch = form.patchId.trim().toUpperCase();
  const site = form.siteProgrammer.trim().replace(/\s+/g, ' ').toUpperCase();
  if (version && !VERSION.test(version)) out.push('A package version is digits separated by dots, for example 5.3.');
  if (patch && !PATCH_ID.test(patch)) out.push('A patch id is the namespace, the version and the number, for example ZZS*1.0*12.');
  if (patch && version && PATCH_ID.test(patch) && patch.split('*')[1] !== version) {
    out.push('The version in the patch id must match the package version.');
  }
  if (site && !SITE.test(site)) out.push('Site and programmer text is up to 60 letters, digits, spaces or / . _ -');
  return out;
}

/** What to send: trimmed and upper-cased, or null when nothing is set. */
export function toReleasePayload(form: ReleaseForm): VistaRelease | null {
  const v: VistaRelease = {
    packageVersion: form.packageVersion.trim() || null,
    patchId: form.patchId.trim().toUpperCase() || null,
    siteProgrammer: form.siteProgrammer.trim().replace(/\s+/g, ' ').toUpperCase() || null,
    testNaming: form.testNaming,
  };
  return !v.packageVersion && !v.patchId && !v.siteProgrammer && v.testNaming === 'namespaced' ? null : v;
}

export function releaseDirty(saved: VistaRelease | null | undefined, form: ReleaseForm): boolean {
  return JSON.stringify(toReleasePayload(formFrom(saved))) !== JSON.stringify(toReleasePayload(form));
}

export const TEST_NAMING_LABELS: Record<ReleaseForm['testNaming'], string> = {
  namespaced: 'In the package namespace',
  zz: 'The ZZ form',
};
