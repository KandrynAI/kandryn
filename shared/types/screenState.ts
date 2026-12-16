/**
 * Which screens a change touches, and the state of each: new, changed or
 * removed. Shared by the server, which draws the screen mockup, and the run
 * page, which labels it, so the two can never disagree.
 *
 * The state comes from the FILE OPERATION Kandryn stored for each file, never
 * from the model: every file of a screen created is a new screen, every file
 * deleted is a removed one, anything else is a changed one. A rename or move
 * has no operation of its own (a change set holds create, edit and delete), so
 * it is read from the pair a rename leaves behind: one deleted and one created
 * screen file with the same file name, or failing that, in the same folder
 * with the same extension. Only an unambiguous pair counts; two candidates for
 * one file leave both as they are.
 *
 * Pure. No imports beyond the types, so both sides can load it.
 */

export type ScreenState = "new" | "changed" | "removed";

/** A Screens-area file, as the preview lists it. */
export interface ScreenFileRef {
  path: string;
  op: string;
  rule?: string;
}

export interface ScreenGroup {
  /** The label: the screen file, an Angular component's `.component.ts`, or for a rename the new path. */
  path: string;
  state: ScreenState;
  /** A renamed or moved screen's old path. Its earlier version is read from there. */
  fromPath?: string;
  /** The screen's own files in the change, with their operations. */
  members: Array<{ path: string; op: string }>;
  /** A Razor `.cshtml` page: listed, never drawn. */
  razor?: boolean;
}

const ANGULAR = /^(.*\.component)\.(ts|html|scss|css)$/i;
const STYLE_RULES = new Set(["ui.styles", "ui.style_config"]);

export function normScreenPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.?\//, "");
}

/** The state of a screen from its files' operations. */
export function stateOfOps(ops: string[]): ScreenState {
  if (ops.length > 0 && ops.every((o) => o === "create")) return "new";
  if (ops.length > 0 && ops.every((o) => o === "delete")) return "removed";
  return "changed";
}

function baseName(p: string): string {
  return p.slice(p.lastIndexOf("/") + 1);
}
function dirName(p: string): string {
  return p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
}
function extName(p: string): string {
  const b = baseName(p);
  return b.includes(".") ? b.slice(b.lastIndexOf(".")).toLowerCase() : "";
}

/**
 * The change's screens in the order the Screens area lists its files.
 * Stylesheets are not screens (an Angular component's own stylesheet is part
 * of its screen); an Angular component's files make one screen.
 */
export function groupScreens(files: ScreenFileRef[] | null | undefined): ScreenGroup[] {
  const groups = new Map<string, ScreenGroup>();
  const order: string[] = [];
  for (const f of Array.isArray(files) ? files : []) {
    if (!f || typeof f.path !== "string") continue;
    const path = normScreenPath(f.path);
    const angular = path.match(ANGULAR);
    if (f.rule && STYLE_RULES.has(f.rule) && !angular) continue;
    const key = angular ? `${angular[1]}.ts` : path;
    let g = groups.get(key);
    if (!g) {
      g = { path: key, state: "changed", members: [], ...(/\.cshtml$/i.test(path) ? { razor: true } : {}) };
      groups.set(key, g);
      order.push(key);
    }
    if (!g.members.some((m) => m.path === path)) g.members.push({ path, op: String(f.op) });
  }
  const list = order.map((k) => groups.get(k)!);
  for (const g of list) g.state = stateOfOps(g.members.map((m) => m.op));
  return pairRenames(list);
}

/** Single-file, non-Angular, non-Razor screens that a rename could have produced. */
function renameCandidate(g: ScreenGroup, state: ScreenState): boolean {
  return g.state === state && g.members.length === 1 && !g.razor && !ANGULAR.test(g.path);
}

function pairRenames(list: ScreenGroup[]): ScreenGroup[] {
  const paired = new Map<ScreenGroup, ScreenGroup>(); // created -> deleted
  const used = new Set<ScreenGroup>();
  const pass = (keyOf: (p: string) => string) => {
    const deletes = list.filter((g) => renameCandidate(g, "removed") && !used.has(g));
    const creates = list.filter((g) => renameCandidate(g, "new") && !used.has(g));
    const keys = new Set(deletes.map((g) => keyOf(g.path)));
    for (const k of keys) {
      const d = deletes.filter((g) => keyOf(g.path) === k);
      const c = creates.filter((g) => keyOf(g.path) === k);
      if (d.length !== 1 || c.length !== 1) continue;
      paired.set(c[0], d[0]);
      used.add(c[0]);
      used.add(d[0]);
    }
  };
  // A move keeps the file name; a rename keeps the folder and the extension.
  pass((p) => baseName(p).toLowerCase());
  pass((p) => `${dirName(p)}\u0000${extName(p)}`);
  if (paired.size === 0) return list;

  const out: ScreenGroup[] = [];
  for (const g of list) {
    const from = paired.get(g);
    if (from) {
      out.push({ path: g.path, state: "changed", fromPath: from.path, members: [...g.members, ...from.members] });
    } else if (!used.has(g)) out.push(g);
  }
  return out;
}

/** The state as the reviewer reads it beside a screen. */
export const SCREEN_STATE_LABELS: Record<ScreenState, string> = {
  new: "New screen",
  changed: "Changed",
  removed: "Removed",
};

/**
 * The Screens line of the areas a change touches: "Screen (new)",
 * "Screens (changed)", "Screens (1 new, 2 changed)". Null when the area holds
 * no screen (only stylesheets), so the plain area name stands.
 */
export function screensAreaLabel(groups: ScreenGroup[]): string | null {
  if (groups.length === 0) return null;
  const noun = groups.length === 1 ? "Screen" : "Screens";
  const counts: Array<[ScreenState, number]> = (["new", "changed", "removed"] as const).map((s) => [
    s,
    groups.filter((g) => g.state === s).length,
  ]);
  const present = counts.filter(([, n]) => n > 0);
  if (present.length === 1) return `${noun} (${present[0][0]})`;
  return `${noun} (${present.map(([s, n]) => `${n} ${s}`).join(", ")})`;
}
