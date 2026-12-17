/**
 * Find the routines a work item is about (M-2a, M-2c). Pure: work item text
 * in, ranked packages and routines out, each with the reasons it was picked.
 * No model call, no database, no network.
 *
 * M-2c ranks PACKAGES FIRST, then routines inside the leading packages:
 *   1. names written in the text (`LABEL^ROUTINE`, `^ROUTINE`, a routine's
 *      name in capitals) always lead, whatever package they are in;
 *   2. packages are ranked by: their name written in the text, one of their
 *      prefixes written in capitals, a FileMan file number they own (through
 *      the package list), the strongest routine matches inside them, and the
 *      combined text of their routines, scored so that a large package does
 *      not win by being large (term counts saturate, and are divided by the
 *      package's size relative to the average);
 *   3. routines are scored by text search over the description, the header
 *      comment and each label's comment (BM25, so a long comment does not
 *      win by being long), labels that read as the text's words cut short,
 *      globals and FileMan file numbers written in the text;
 *   4. one step outward from the best matches: what they call and what calls
 *      them, and, when a LABEL matched, every routine that calls that label
 *      (a change to a label's contract touches its callers), each with why.
 * Routines in the three leading packages come before every other routine
 * found by text alone.
 *
 * Owned packages (a project setting, M-2c): when set, only routines in an
 * owned package or under an owned prefix are scored, packages are ranked
 * among the owned ones, and the finder steps outside them only through a
 * call: a routine an owned match calls, or a routine that calls a matched
 * owned label. Each such routine says which call brought it in.
 *
 * Do-not-modify, compiled and test routines are flagged, never dropped.
 */

export interface FinderUnit {
  name: string;
  path: string;
  package: string | null;
  description: string | null;
  /** Header comment lines, newline-joined (M-2c). Comment text only. */
  headerComment?: string | null;
  /** `[label, comment]` for each label's line (M-2c). Comment text only. */
  labelComments?: [string, string][];
  /** Entry point labels. */
  labels: string[];
  /** Each label's formal list, parallel to `labels`; null when it has none. */
  params?: (string[] | null)[];
  /** Names of the routines it calls. */
  callees: string[];
  /** The entry points it calls, `LABEL^ROUTINE` (M-2c). */
  calledEntries?: string[];
  /** Global names it references (M-2c). */
  globals?: string[];
  /** FileMan file numbers it names (M-2c). */
  fileNumbers?: string[];
  doNotModify: boolean;
  compiled: boolean;
  testUnit: boolean;
}

export interface FinderPackage {
  name: string;
  prefixes: string[];
  /** FileMan file numbers the package list says the package owns (M-2c). */
  fileNumbers?: string[];
}

/** The packages and prefixes a project's team owns (M-2c). */
export interface OwnedScope {
  packages: string[];
  prefixes: string[];
}

export type FindReason =
  | { kind: "named"; written: string }
  | { kind: "leading_package"; package: string; rank: number }
  | { kind: "description"; words: string[] }
  | { kind: "comment"; words: string[] }
  | { kind: "label"; label: string; words: string[] }
  | { kind: "label_comment"; label: string; words: string[] }
  | { kind: "global"; global: string }
  | { kind: "file_number"; file: string }
  | { kind: "calls"; routine: string }
  | { kind: "called_by"; routine: string }
  /** It calls `label^routine`, a label that matched the text. */
  | { kind: "calls_label"; label: string; routine: string };

export type PackageReason =
  | { kind: "named"; written: string }
  | { kind: "prefix"; prefix: string }
  | { kind: "file_number"; file: string }
  | { kind: "words"; words: string[] }
  | { kind: "routines"; routines: string[] };

export interface RankedPackage {
  name: string;
  score: number;
  reasons: PackageReason[];
  owned: boolean;
}

export interface FoundRoutine {
  name: string;
  path: string;
  package: string | null;
  score: number;
  reasons: FindReason[];
  doNotModify: boolean;
  compiled: boolean;
  testUnit: boolean;
  /** Outside the owned packages, brought in by a call (owned packages set only). */
  outsideOwned?: boolean;
}

export interface FinderResult {
  routines: FoundRoutine[];
  /** Packages, best first; the first `LEADING_PACKAGES` are the leading ones. */
  packages: RankedPackage[];
  /** Every scored routine's index into `index.units` and score, best first. For the catalog. */
  scored: { i: number; score: number }[];
}

export interface FinderIndex {
  units: FinderUnit[];
  byName: Map<string, number>;
  callers: Map<string, number[]>;
  /** `LABEL^ROUTINE` to the routines that call it. */
  entryCallers: Map<string, number[]>;
  /** Per unit: stem to weighted count over description (x2) and comments. */
  docTf: Map<string, number>[];
  docLen: number[];
  avgDocLen: number;
  /** Per unit: stemmed description words. */
  docWords: Set<string>[];
  /** Per unit: stemmed comment words (header and labels). */
  commentWords: Set<string>[];
  /** Per unit: each label comment's stems. */
  labelCommentWords: { label: string; stems: Set<string> }[][];
  idf: Map<string, number>;
  defaultIdf: number;
  globalUsers: Map<string, number[]>;
  fileUsers: Map<string, number[]>;
  packages: FinderPackage[];
  /** File number to the package that owns it. */
  fileOwner: Map<string, string>;
  /** Per package: stem to how many of its routines use it. */
  packageWords: Map<string, Map<string, number>>;
  packageIdf: Map<string, number>;
  packageSize: Map<string, number>;
  avgPackageSize: number;
  routinesByPackage: Map<string, number[]>;
}

/** How many packages lead. */
export const LEADING_PACKAGES = 3;

const STOP = new Set(
  (
    "the and for with that this from when what which into onto have has not are was were will would should " +
    "can could does doesn did its it's they them their there then than but out off also only each every any " +
    "all one two three new old use used uses using make makes made get gets set sets let lets add show shows " +
    "still too more most less very just same other another about after before over under while where who how " +
    "why ask asks say says need needs must instead way ways time times day days"
  ).split(" "),
);

/** Light stemming, the same on both sides. */
export function stem(word: string): string {
  let w = word.toLowerCase();
  for (const suf of ["ations", "ation", "ings", "ing", "ies", "ed", "es", "s", "ly"]) {
    if (w.length - suf.length >= 3 && w.endsWith(suf)) {
      w = suf === "ies" ? w.slice(0, -3) + "y" : w.slice(0, -suf.length);
      break;
    }
  }
  return w;
}

function words(text: string): string[] {
  const found: string[] = text.toLowerCase().match(/[a-z][a-z0-9]*/g) ?? [];
  return found.filter((w) => w.length >= 3 && !STOP.has(w));
}

const norm = (s: string) => s.trim().toUpperCase();

export function buildFinderIndex(units: FinderUnit[], packages: FinderPackage[] = []): FinderIndex {
  const byName = new Map<string, number>();
  const callers = new Map<string, number[]>();
  const entryCallers = new Map<string, number[]>();
  const docTf: Map<string, number>[] = [];
  const docLen: number[] = [];
  const docWords: Set<string>[] = [];
  const commentWords: Set<string>[] = [];
  const labelCommentWords: { label: string; stems: Set<string> }[][] = [];
  const df = new Map<string, number>();
  const globalUsers = new Map<string, number[]>();
  const fileUsers = new Map<string, number[]>();
  const packageWords = new Map<string, Map<string, number>>();
  const packageSize = new Map<string, number>();
  const routinesByPackage = new Map<string, number[]>();
  const push = <K>(m: Map<K, number[]>, k: K, i: number) => {
    const l = m.get(k);
    if (l) l.push(i);
    else m.set(k, [i]);
  };
  units.forEach((u, i) => {
    byName.set(u.name, i);
    for (const c of new Set(u.callees)) push(callers, c, i);
    for (const e of new Set(u.calledEntries ?? [])) push(entryCallers, e, i);
    for (const g of new Set(u.globals ?? [])) push(globalUsers, g, i);
    for (const f of new Set(u.fileNumbers ?? [])) push(fileUsers, f, i);
    const desc = words(u.description ?? "").map(stem);
    const lc = (u.labelComments ?? []).map(([label, text]) => ({ label, stems: new Set(words(text).map(stem)) }));
    const comment = [...words(u.headerComment ?? "").map(stem), ...lc.flatMap((c) => [...c.stems])];
    const tf = new Map<string, number>();
    for (const w of desc) tf.set(w, (tf.get(w) ?? 0) + 2);
    for (const w of comment) tf.set(w, (tf.get(w) ?? 0) + 1);
    docTf.push(tf);
    docLen.push(desc.length * 2 + comment.length);
    docWords.push(new Set(desc));
    commentWords.push(new Set(comment));
    labelCommentWords.push(lc);
    for (const w of tf.keys()) df.set(w, (df.get(w) ?? 0) + 1);
    if (u.package) {
      packageSize.set(u.package, (packageSize.get(u.package) ?? 0) + 1);
      push(routinesByPackage, u.package, i);
      const pw = packageWords.get(u.package) ?? new Map<string, number>();
      for (const w of tf.keys()) pw.set(w, (pw.get(w) ?? 0) + 1);
      packageWords.set(u.package, pw);
    }
  });
  const n = Math.max(units.length, 1);
  const idf = new Map<string, number>();
  for (const [w, c] of df) idf.set(w, Math.log(1 + (n - c + 0.5) / (c + 0.5)));
  const np = Math.max(packageWords.size, 1);
  const pdf = new Map<string, number>();
  for (const pw of packageWords.values()) for (const w of pw.keys()) pdf.set(w, (pdf.get(w) ?? 0) + 1);
  const packageIdf = new Map<string, number>();
  for (const [w, c] of pdf) packageIdf.set(w, Math.log(1 + (np - c + 0.5) / (c + 0.5)));
  const fileOwner = new Map<string, string>();
  for (const p of packages) for (const f of p.fileNumbers ?? []) if (!fileOwner.has(f)) fileOwner.set(f, p.name);
  const sizes = [...packageSize.values()];
  return {
    units,
    byName,
    callers,
    entryCallers,
    docTf,
    docLen,
    avgDocLen: docLen.reduce((a, b) => a + b, 0) / n || 1,
    docWords,
    commentWords,
    labelCommentWords,
    idf,
    defaultIdf: Math.log(1 + n),
    globalUsers,
    fileUsers,
    packages,
    fileOwner,
    packageWords,
    packageIdf,
    packageSize,
    avgPackageSize: sizes.length ? sizes.reduce((a, b) => a + b, 0) / sizes.length : 1,
    routinesByPackage,
  };
}

const NAMED_REF = /(?:\b([%A-Z][A-Z0-9]{0,15}))?\^([%A-Z][A-Z0-9]{0,15})\b/g;
const CAPITAL_WORD = /(?<![A-Za-z0-9%^])(%?[A-Z][A-Z0-9]{1,15})(?![A-Za-z0-9^])/g;
const FILE_NUMBER = /(?:\bfile\s*(?:#|no\.?|number)?\s*|#\s*)([0-9]{1,7}(?:\.[0-9]{1,6})?)\b/gi;
const GLOBAL_WORD = /(?<![A-Za-z0-9%^])(%?[A-Z][A-Z0-9]{0,15})\s+global\b/g;

/**
 * Can `label` be read as cut-short words of the text run together? Returns the
 * words used, or null. Each piece is the start of one word, 3 letters or more;
 * a label of one piece must be a whole word of 5 or more.
 */
export function labelReading(label: string, textWords: string[]): string[] | null {
  const l = label.toLowerCase();
  if (!/^[a-z]+$/.test(l) || l.length < 4) return null;
  const memo = new Map<number, string[] | null>();
  const walk = (pos: number): string[] | null => {
    if (pos === l.length) return [];
    if (memo.has(pos)) return memo.get(pos)!;
    let best: string[] | null = null;
    for (const w of textWords) {
      let k = 0;
      while (k < w.length && pos + k < l.length && w[k] === l[pos + k]) k++;
      for (let len = k; len >= 3; len--) {
        const rest = walk(pos + len);
        if (rest && (!best || rest.length + 1 < best.length)) best = [w, ...rest];
        if (best) break;
      }
    }
    memo.set(pos, best);
    return best;
  };
  const found = walk(0);
  if (!found) return null;
  if (found.length === 1 && !(found[0] === l && l.length >= 5)) return null;
  if (new Set(found).size !== found.length) return null;
  return found;
}

/** A label is written for one entry point, so a label match counts double a description word. */
const LABEL_WEIGHT = 2;
const BM25_K1 = 1.2;
const BM25_B = 0.75;
/** Callers brought in per matched label. */
const LABEL_CALLERS = 30;
/** Neighbours brought in per seed. */
const NEIGHBOURS = 30;

/**
 * A routine's name read the way a label is: its namespace (the first 1 to 4
 * characters) and any trailing digits removed, so `XPARLIST` offers `PARLIST`.
 */
function nameReadings(name: string): string[] {
  const letters = name.replace(/^%/, "").replace(/[0-9]+$/, "");
  const out: string[] = [];
  for (let k = 1; k <= 4 && letters.length - k >= 4; k++) out.push(letters.slice(k));
  return out;
}

/** Is a routine inside the owned scope? */
export function inOwnedScope(u: { name: string; package: string | null }, owned: OwnedScope | null | undefined): boolean {
  if (!owned) return true;
  const pkg = u.package === null ? null : norm(u.package);
  if (pkg !== null && owned.packages.some((p) => norm(p) === pkg)) return true;
  return owned.prefixes.some((x) => u.name.startsWith(norm(x)));
}

function hasOwned(owned: OwnedScope | null | undefined): owned is OwnedScope {
  return Boolean(owned && (owned.packages.length > 0 || owned.prefixes.length > 0));
}

interface Scored {
  /** Evidence from the routine itself: names, text, labels, data. */
  score: number;
  /** The largest bonus a neighbour gave it (callers, callees, label callers): the largest, never a sum. */
  neighbour: number;
  reasons: FindReason[];
  /** Labels that matched the text: by reading, or by their comment. */
  labels: Set<string>;
  named: boolean;
  outsideOwned: boolean;
}

export interface FindOptions {
  owned?: OwnedScope | null;
  /**
   * Package-first ranking (M-2c), on unless set false. Off only for the
   * measurement script, which reports the step without it.
   */
  packageFirst?: boolean;
}

export function find(text: string, index: FinderIndex, limit = 20, options: FindOptions = {}): FinderResult {
  const input = typeof text === "string" ? text.slice(0, 20_000) : "";
  const owned = hasOwned(options.owned) ? options.owned : null;
  const allowed = (i: number) => inOwnedScope(index.units[i], owned);
  const scored = new Map<number, Scored>();
  const entry = (i: number): Scored => {
    let s = scored.get(i);
    if (!s) {
      s = { score: 0, neighbour: 0, reasons: [], labels: new Set(), named: false, outsideOwned: !allowed(i) };
      scored.set(i, s);
    }
    return s;
  };
  const add = (i: number, score: number, reason: FindReason) => {
    const s = entry(i);
    s.score += score;
    s.reasons.push(reason);
  };
  // A routine next to many matches (a large dispatcher calls everything) is
  // lifted once, by its best neighbour, not once per neighbour.
  const near = (i: number, bonus: number, reason: FindReason) => {
    const s = entry(i);
    s.neighbour = Math.max(s.neighbour, bonus);
    if (s.reasons.length < 12) s.reasons.push(reason);
  };
  const total = (s: Scored) => s.score + s.neighbour;
  if (!input.trim() || index.units.length === 0) return { routines: [], packages: [], scored: [] };

  // 1. Names written in the text.
  const capitals = new Set<string>();
  const globalsWritten = new Set<string>();
  for (const m of input.matchAll(NAMED_REF)) {
    const i = index.byName.get(m[2]);
    if (i !== undefined && allowed(i)) {
      const s = entry(i);
      if (!s.named) {
        s.named = true;
        add(i, 100, { kind: "named", written: m[0] });
      }
      if (m[1]) s.labels.add(m[1]);
    } else if (i === undefined && !m[1] && index.globalUsers.has(m[2])) {
      globalsWritten.add(m[2]);
    }
  }
  for (const m of input.matchAll(CAPITAL_WORD)) {
    capitals.add(m[1]);
    const i = index.byName.get(m[1]);
    if (i !== undefined && allowed(i) && !entry(i).named) {
      entry(i).named = true;
      add(i, 80, { kind: "named", written: m[1] });
    }
  }
  for (const m of input.matchAll(GLOBAL_WORD)) if (index.globalUsers.has(m[1])) globalsWritten.add(m[1]);
  const filesWritten = new Set<string>();
  for (const m of input.matchAll(FILE_NUMBER)) filesWritten.add(m[1]);

  // 2. Text search over each routine: description, comments, labels.
  const rawWords = [...new Set(words(input))];
  const queryStems = [...new Set(rawWords.map(stem))];
  const idfOf = (w: string) => index.idf.get(w) ?? index.defaultIdf;
  const textScore = new Map<number, number>();
  index.units.forEach((u, i) => {
    if (!allowed(i)) return;
    const tf = index.docTf[i];
    const lenNorm = 1 - BM25_B + (BM25_B * index.docLen[i]) / index.avgDocLen;
    let bm = 0;
    const descHits: string[] = [];
    const commentHits: string[] = [];
    for (const w of queryStems) {
      const f = tf.get(w);
      if (!f) continue;
      bm += (idfOf(w) * (f * (BM25_K1 + 1))) / (f + BM25_K1 * lenNorm);
      if (index.docWords[i].has(w)) descHits.push(w);
      else commentHits.push(w);
    }
    let bestLabel: { label: string; words: string[] } | null = null;
    for (const label of [...u.labels, ...nameReadings(u.name)]) {
      const reading = labelReading(label, rawWords);
      if (reading && (!bestLabel || reading.length > bestLabel.words.length)) bestLabel = { label, words: reading };
    }
    let labelScore = 0;
    if (bestLabel) labelScore = LABEL_WEIGHT * bestLabel.words.reduce((sum, w) => sum + idfOf(stem(w)), 0);
    let bestComment: { label: string; words: string[]; score: number } | null = null;
    for (const c of index.labelCommentWords[i]) {
      const hits = queryStems.filter((w) => c.stems.has(w));
      if (hits.length < 2) continue;
      const sc = hits.reduce((sum, w) => sum + idfOf(w), 0);
      if (!bestComment || sc > bestComment.score) bestComment = { label: c.label, words: hits, score: sc };
    }
    let dataScore = 0;
    const dataReasons: FindReason[] = [];
    for (const g of globalsWritten) {
      if (u.globals?.includes(g)) {
        const users = index.globalUsers.get(g)?.length ?? 1;
        dataScore += 6 * Math.log(1 + index.units.length / users);
        dataReasons.push({ kind: "global", global: g });
      }
    }
    for (const f of filesWritten) {
      if (u.fileNumbers?.includes(f)) {
        const users = index.fileUsers.get(f)?.length ?? 1;
        dataScore += 6 * Math.log(1 + index.units.length / users);
        dataReasons.push({ kind: "file_number", file: f });
      }
    }
    const total = bm + labelScore + (bestComment ? bestComment.score * 0.5 : 0) + dataScore;
    if (total === 0) return;
    textScore.set(i, total);
    const s = entry(i);
    if (descHits.length > 0 || commentHits.length > 0) {
      // Split the BM25 share between the two kinds of hit by their idf, for the reasons only.
      const d = descHits.reduce((a, w) => a + idfOf(w), 0);
      const c = commentHits.reduce((a, w) => a + idfOf(w), 0);
      if (descHits.length > 0) add(i, (bm * d) / (d + c), { kind: "description", words: descHits });
      if (commentHits.length > 0) add(i, (bm * c) / (d + c), { kind: "comment", words: commentHits });
    }
    if (bestLabel) {
      add(i, labelScore, { kind: "label", label: bestLabel.label, words: bestLabel.words });
      s.labels.add(bestLabel.label);
    }
    if (bestComment) {
      add(i, bestComment.score * 0.5, { kind: "label_comment", label: bestComment.label, words: bestComment.words });
      s.labels.add(bestComment.label);
    }
    for (const r of dataReasons) add(i, dataScore / dataReasons.length, r);
  });

  // 3. Packages first.
  const textStems = new Set(queryStems);
  const ranked: RankedPackage[] = [];
  const pkgByName = new Map(index.packages.map((p) => [p.name, p]));
  const names = new Set<string>([...index.packageSize.keys(), ...index.packages.map((p) => p.name)]);
  for (const name of names) {
    const members = index.routinesByPackage.get(name) ?? [];
    if (owned && !members.some(allowed) && !owned.packages.some((p) => norm(p) === norm(name))) continue;
    const reasons: PackageReason[] = [];
    let score = 0;
    const p = pkgByName.get(name);
    const nameWords = words(name).map(stem);
    if (nameWords.length > 0 && nameWords.every((w) => textStems.has(w))) {
      score += 8;
      reasons.push({ kind: "named", written: name });
    }
    const prefix = p?.prefixes.find((x) => capitals.has(x) && !index.byName.has(x));
    if (prefix) {
      score += 6;
      reasons.push({ kind: "prefix", prefix });
    }
    const file = [...filesWritten].find((f) => index.fileOwner.get(f) === name);
    if (file) {
      score += 6;
      reasons.push({ kind: "file_number", file });
    }
    // Combined text of the package: how many of its routines use each word,
    // saturating, and divided by its size against the average package, so a
    // package of 2,000 routines does not win on raw counts.
    const pw = index.packageWords.get(name);
    if (pw) {
      const size = index.packageSize.get(name) ?? 1;
      const lenNorm = 1 - BM25_B + (BM25_B * size) / index.avgPackageSize;
      let fit = 0;
      const used: string[] = [];
      for (const w of queryStems) {
        const c = pw.get(w);
        if (!c) continue;
        fit += ((index.packageIdf.get(w) ?? 0) * (c * (BM25_K1 + 1))) / (c + BM25_K1 * lenNorm);
        used.push(w);
      }
      if (used.length >= 2) {
        score += fit;
        reasons.push({ kind: "words", words: used });
      }
    }
    // The strongest routine matches inside it.
    const best = members
      .map((i) => ({ i, s: textScore.get(i) ?? 0 }))
      .filter((x) => x.s > 0 && allowed(x.i))
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .slice(0, 3);
    if (best.length > 0) {
      // Weighed equally with the package's combined text.
      score += best.reduce((a, x) => a + x.s, 0) / 3;
      reasons.push({ kind: "routines", routines: best.map((x) => index.units[x.i].name) });
    }
    if (score > 0) ranked.push({ name, score: Math.round(score * 100) / 100, reasons, owned: owned !== null });
  }
  ranked.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const packageFirst = options.packageFirst !== false;
  const leading = new Map(packageFirst ? ranked.slice(0, LEADING_PACKAGES).map((p, k) => [p.name, k]) : []);
  const LEAD_BOOST = [0.6, 0.35, 0.2];
  for (const [i, s] of scored) {
    const pkg = index.units[i].package;
    const k = pkg === null ? undefined : leading.get(pkg);
    if (k !== undefined && textScore.has(i)) {
      const lift = (textScore.get(i) ?? 0) * LEAD_BOOST[k];
      s.score += lift;
      s.reasons.push({ kind: "leading_package", package: pkg!, rank: k + 1 });
    }
  }

  // 4. One step outward from the best matches.
  const order = () =>
    [...scored.entries()].sort(
      (a, b) => Number(b[1].named) - Number(a[1].named) || total(b[1]) - total(a[1]) || a[0] - b[0],
    );
  const seeds = order()
    .filter(([i]) => allowed(i))
    .slice(0, 10);
  const prefer = (list: number[], seed: FinderUnit, cap: number) =>
    [...new Set(list)]
      .sort(
        (a, b) =>
          (scored.get(b)?.score ?? 0) - (scored.get(a)?.score ?? 0) ||
          Number(index.units[b].package === seed.package) - Number(index.units[a].package === seed.package) ||
          a - b,
      )
      .slice(0, cap);
  seeds.forEach(([si, s], rank) => {
    const seed = index.units[si];
    const bonus = s.score * 0.25;
    if (rank < 5) {
      const callees = seed.callees.map((c) => index.byName.get(c)).filter((x): x is number => x !== undefined && x !== si);
      // A routine an owned match calls may sit outside the owned packages.
      for (const c of prefer(callees, seed, NEIGHBOURS)) near(c, bonus, { kind: "called_by", routine: seed.name });
      const callers = (index.callers.get(seed.name) ?? []).filter((x) => x !== si && allowed(x));
      for (const c of prefer(callers, seed, NEIGHBOURS)) near(c, bonus, { kind: "calls", routine: seed.name });
    }
    // A matched label: every routine calling it, wherever it is.
    for (const label of s.labels) {
      const key = `${label}^${seed.name}`;
      const list = (index.entryCallers.get(key) ?? []).filter((x) => x !== si);
      for (const c of prefer(list, seed, LABEL_CALLERS)) near(c, s.score * 0.5, { kind: "calls_label", label, routine: seed.name });
    }
  });

  const all = order();
  return {
    routines: all.slice(0, Math.max(0, limit)).map(([i, s]) => {
      const u = index.units[i];
      const out: FoundRoutine = {
        name: u.name,
        path: u.path,
        package: u.package,
        score: Math.round(total(s) * 100) / 100,
        reasons: s.reasons,
        doNotModify: u.doNotModify,
        compiled: u.compiled,
        testUnit: u.testUnit,
      };
      if (owned && s.outsideOwned) out.outsideOwned = true;
      return out;
    }),
    packages: ranked,
    scored: all.map(([i, s]) => ({ i, score: total(s) })),
  };
}

export function findRoutines(text: string, index: FinderIndex, limit = 20, options: FindOptions = {}): FoundRoutine[] {
  return find(text, index, limit, options).routines;
}
