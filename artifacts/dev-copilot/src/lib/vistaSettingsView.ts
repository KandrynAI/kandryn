/**
 * The VistA section of project settings (M-2c): the packages and routine name
 * prefixes the team owns. The server decides whether the section applies (the
 * project's workspace has M support) and whether this viewer may change it;
 * this holds the wording and the list edits. In `lib/` because a `.tsx` cannot
 * be tested here.
 */
import type { OwnedPackages, VistaSettings } from '@/services/api';

export const AMBER = 'var(--c-amber)';
export const OWNED_MAX = 50;
const PREFIX = /^%?[A-Z][A-Z0-9]{0,7}$/;

/** Show the VistA tab only where the server says the section applies. */
export function showsVistaTab(view: VistaSettings | null | undefined): boolean {
  return Boolean(view && typeof view === 'object' && view.applicable === true);
}

export const INTRO =
  'List the packages or routine name prefixes your team owns. When set, Kandryn looks for routines in them first, and only reaches outside them through a call from one of your routines.';

export function statusLine(owned: OwnedPackages | null): string {
  if (!owned || (owned.packages.length === 0 && owned.prefixes.length === 0)) {
    return 'Not set. Kandryn looks across every package.';
  }
  const parts: string[] = [];
  if (owned.packages.length) parts.push(`${owned.packages.length} ${owned.packages.length === 1 ? 'package' : 'packages'}`);
  if (owned.prefixes.length) parts.push(`${owned.prefixes.length} ${owned.prefixes.length === 1 ? 'prefix' : 'prefixes'}`);
  return `Set: ${parts.join(' and ')}.`;
}

export const READ_ONLY_NOTE = 'Only a workspace admin can change this.';

/** Add a package name; trimmed, compared without regard to case. Returns the list unchanged when it is a repeat, blank or full. */
export function addPackage(list: string[], name: string): string[] {
  const t = name.trim().replace(/\s+/g, ' ');
  if (!t || t.length > 120 || list.length >= OWNED_MAX) return list;
  if (list.some((p) => p.toUpperCase() === t.toUpperCase())) return list;
  return [...list, t];
}

/** Is this a prefix the server will accept? 1 to 8 letters or digits, starting with a letter, `%` allowed first. */
export function validPrefix(x: string): boolean {
  return PREFIX.test(x.trim().toUpperCase());
}

export function addPrefix(list: string[], x: string): string[] {
  const t = x.trim().toUpperCase();
  if (!PREFIX.test(t) || list.length >= OWNED_MAX || list.includes(t)) return list;
  return [...list, t];
}

export const remove = (list: string[], item: string): string[] => list.filter((x) => x !== item);

/** What to send: null when both lists are empty, which clears the setting. */
export function toPayload(packages: string[], prefixes: string[]): OwnedPackages | null {
  return packages.length === 0 && prefixes.length === 0 ? null : { packages, prefixes };
}

/** Has anything changed from what is saved? */
export function isDirty(saved: OwnedPackages | null, packages: string[], prefixes: string[]): boolean {
  const a = saved ?? { packages: [], prefixes: [] };
  return a.packages.join('\n') !== packages.join('\n') || a.prefixes.join('\n') !== prefixes.join('\n');
}

/** Known packages not yet chosen, for the suggestion list. */
export function suggestions(known: string[] | undefined, chosen: string[]): string[] {
  const taken = new Set(chosen.map((c) => c.toUpperCase()));
  return (known ?? []).filter((k) => !taken.has(k.toUpperCase()));
}
