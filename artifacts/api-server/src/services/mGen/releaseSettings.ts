/**
 * How M changes in a project are released (M-3a): `projects.vista_release`.
 * Typed and validated here; written only by a workspace admin through
 * `PUT /projects/:id/vista-settings`, read by M generation. None of it is a
 * credential.
 */
import { PATCH_ID } from "./routineRules.js";

export type TestNaming = "namespaced" | "zz";

export interface ReleaseSettings {
  /** The package's current version, as line 2 writes it (`1.0`, `5.3`). */
  packageVersion: string | null;
  /** The patch this work ships under (`ZZS*1.0*12`), or null while it is to be assigned. */
  patchId: string | null;
  /** The site and programmer text for line 1 of a new routine (`ISF/AB`). */
  siteProgrammer: string | null;
  /** Whether test routines take the package namespace or the ZZ form. */
  testNaming: TestNaming;
}

export const DEFAULT_RELEASE: ReleaseSettings = { packageVersion: null, patchId: null, siteProgrammer: null, testNaming: "namespaced" };

const VERSION = /^[0-9]{1,4}(\.[0-9]{1,4}){0,3}$/;
/** Upper-case site and programmer text: letters, digits, spaces and `/ . _ -`, 60 at most. */
const SITE = /^[A-Z0-9][A-Z0-9 /._-]{0,59}$/;

/** Validate what a client sent. Anything malformed refuses the whole value. Blank strings read as not set. */
export function parseReleaseSettings(input: unknown): { ok: true; value: ReleaseSettings | null } | { ok: false } {
  if (input === null) return { ok: true, value: null };
  if (typeof input !== "object" || Array.isArray(input)) return { ok: false };
  const o = input as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["packageVersion", "patchId", "siteProgrammer", "testNaming"].includes(k)) return { ok: false };
  const str = (v: unknown): string | null | false => {
    if (v === undefined || v === null) return null;
    if (typeof v !== "string") return false;
    const t = v.trim();
    return t === "" ? null : t;
  };
  const packageVersion = str(o.packageVersion);
  const patchId = str(o.patchId);
  const siteRaw = str(o.siteProgrammer);
  if (packageVersion === false || patchId === false || siteRaw === false) return { ok: false };
  if (packageVersion !== null && !VERSION.test(packageVersion)) return { ok: false };
  const patch = patchId === null ? null : patchId.toUpperCase();
  if (patch !== null && !PATCH_ID.test(patch)) return { ok: false };
  // A patch ships a version of the package: when both are set they must agree.
  if (patch !== null && packageVersion !== null && patch.split("*")[1] !== packageVersion) return { ok: false };
  const site = siteRaw === null ? null : siteRaw.replace(/\s+/g, " ");
  if (site !== null && !SITE.test(site)) return { ok: false };
  const testNaming = o.testNaming === undefined || o.testNaming === null ? "namespaced" : o.testNaming;
  if (testNaming !== "namespaced" && testNaming !== "zz") return { ok: false };
  const value: ReleaseSettings = { packageVersion, patchId: patch, siteProgrammer: site, testNaming };
  if (!packageVersion && !patch && !site && testNaming === "namespaced") return { ok: true, value: null };
  return { ok: true, value };
}

/** A stored value read back; anything unexpected reads as not set. */
export function storedReleaseSettings(raw: unknown): ReleaseSettings | null {
  const parsed = parseReleaseSettings(raw ?? null);
  return parsed.ok ? parsed.value : null;
}
