/**
 * Find the routines a work item is about (M-2a). Pure: work item text in,
 * ranked routines out, each with the reasons it was picked. No model call,
 * no database, no network.
 *
 * Evidence is taken in this order, each weaker than the one before:
 *   1. names written in the text: `LABEL^ROUTINE`, `^ROUTINE`, and a word in
 *      capitals that is a routine's name;
 *   2. packages: a package whose name is in the text, or a capital word that
 *      is one of its prefixes, lifts that package's routines that matched
 *      something else (a package alone names hundreds of routines);
 *   3. text search over each routine's description and entry point labels.
 *      A label matches when it reads as the text's words cut short and run
 *      together (`ACTLOC` for "active location"), the way M labels are made;
 *   4. one step outward: what the best matches call, and what calls them.
 * Do-not-modify, compiled and test routines are flagged, never dropped: the
 * reader decides what to do with a flagged routine, the finder only says so.
 */

export interface FinderUnit {
  name: string;
  path: string;
  package: string | null;
  description: string | null;
  /** Entry point labels. */
  labels: string[];
  /** Names of the routines it calls. */
  callees: string[];
  doNotModify: boolean;
  compiled: boolean;
  testUnit: boolean;
}

export interface FinderPackage {
  name: string;
  prefixes: string[];
}

export type FindReason =
  | { kind: "named"; written: string }
  | { kind: "package"; package: string }
  | { kind: "package_words"; package: string; words: string[] }
  | { kind: "description"; words: string[] }
  | { kind: "label"; label: string; words: string[] }
  | { kind: "calls"; routine: string }
  | { kind: "called_by"; routine: string };

export interface FoundRoutine {
  name: string;
  path: string;
  package: string | null;
  score: number;
  reasons: FindReason[];
  doNotModify: boolean;
  compiled: boolean;
  testUnit: boolean;
}

export interface FinderIndex {
  units: FinderUnit[];
  byName: Map<string, number>;
  callers: Map<string, number[]>;
  /** Per unit: stemmed description words. */
  docWords: Set<string>[];
  idf: Map<string, number>;
  defaultIdf: number;
  packages: FinderPackage[];
  /** Per package: its routines' descriptions' words, each description weighted by its length. */
  packageWords: Map<string, Map<string, number>>;
  packageSize: Map<string, number>;
}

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

export function buildFinderIndex(units: FinderUnit[], packages: FinderPackage[] = []): FinderIndex {
  const byName = new Map<string, number>();
  const callers = new Map<string, number[]>();
  const docWords: Set<string>[] = [];
  const df = new Map<string, number>();
  const packageWords = new Map<string, Map<string, number>>();
  const packageSize = new Map<string, number>();
  units.forEach((u, i) => {
    byName.set(u.name, i);
    for (const c of new Set(u.callees)) {
      const list = callers.get(c);
      if (list) list.push(i);
      else callers.set(c, [i]);
    }
    const ws = new Set(words(u.description ?? "").map(stem));
    docWords.push(ws);
    for (const w of ws) df.set(w, (df.get(w) ?? 0) + 1);
    if (u.package) {
      packageSize.set(u.package, (packageSize.get(u.package) ?? 0) + 1);
      const pw = packageWords.get(u.package) ?? new Map<string, number>();
      // A long description says many things; each of its words counts for less.
      const weight = ws.size > 0 ? 1 / Math.sqrt(ws.size) : 0;
      for (const w of ws) pw.set(w, (pw.get(w) ?? 0) + weight);
      packageWords.set(u.package, pw);
    }
  });
  const n = Math.max(units.length, 1);
  const idf = new Map<string, number>();
  for (const [w, c] of df) idf.set(w, Math.log(1 + n / c));
  return { units, byName, callers, docWords, idf, defaultIdf: Math.log(1 + n), packages, packageWords, packageSize };
}

const NAMED_REF = /(?:\b([%A-Z][A-Z0-9]{0,15}))?\^([%A-Z][A-Z0-9]{0,15})\b/g;
const CAPITAL_WORD = /(?<![A-Za-z0-9%^])(%?[A-Z][A-Z0-9]{1,15})(?![A-Za-z0-9^])/g;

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

/** How many packages the text's words may lift. */
const PACKAGES_BY_WORDS = 2;
/** A label is written for one entry point, so a label match counts double a description word. */
const LABEL_WEIGHT = 2;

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

interface Scored {
  score: number;
  reasons: FindReason[];
}

export function findRoutines(text: string, index: FinderIndex, limit = 20): FoundRoutine[] {
  const input = typeof text === "string" ? text.slice(0, 20_000) : "";
  const scored = new Map<number, Scored>();
  const add = (i: number, score: number, reason: FindReason) => {
    const s = scored.get(i) ?? { score: 0, reasons: [] };
    s.score += score;
    s.reasons.push(reason);
    scored.set(i, s);
  };

  // 1. Names written in the text.
  const named = new Set<number>();
  for (const m of input.matchAll(NAMED_REF)) {
    const i = index.byName.get(m[2]);
    if (i !== undefined && !named.has(i)) {
      named.add(i);
      add(i, 100, { kind: "named", written: m[0] });
    }
  }
  const capitals = new Set<string>();
  for (const m of input.matchAll(CAPITAL_WORD)) {
    capitals.add(m[1]);
    const i = index.byName.get(m[1]);
    if (i !== undefined && !named.has(i)) {
      named.add(i);
      add(i, 80, { kind: "named", written: m[1] });
    }
  }

  // 2. Packages named in the text, or by a prefix written in capitals.
  const textStems = new Set(words(input).map(stem));
  const mentioned = new Set<string>();
  for (const p of index.packages) {
    const nameWords = words(p.name).map(stem);
    if (nameWords.length > 0 && nameWords.every((w) => textStems.has(w))) mentioned.add(p.name);
    if (p.prefixes.some((x) => capitals.has(x) && !index.byName.has(x))) mentioned.add(p.name);
  }

  // 2b. The packages whose routines' descriptions use the text's words most.
  const queryStemList = [...textStems];
  const packageFit: { name: string; score: number; words: string[] }[] = [];
  for (const [name, pw] of index.packageWords) {
    const size = index.packageSize.get(name) ?? 1;
    let score = 0;
    const used: string[] = [];
    for (const w of queryStemList) {
      const c = pw.get(w);
      if (!c) continue;
      const idf = index.idf.get(w) ?? index.defaultIdf;
      score += idf * idf * Math.sqrt(c / size);
      used.push(w);
    }
    if (used.length >= 2) packageFit.push({ name, score, words: used });
  }
  packageFit.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const fitting = new Map(packageFit.slice(0, PACKAGES_BY_WORDS).map((p) => [p.name, p.words]));

  // 3. Text search over descriptions and labels.
  const rawWords = [...new Set(words(input))];
  const queryStems = [...textStems];
  index.units.forEach((u, i) => {
    const hits = queryStems.filter((w) => index.docWords[i].has(w));
    let textScore = 0;
    if (hits.length > 0) {
      textScore += hits.reduce((sum, w) => sum + (index.idf.get(w) ?? index.defaultIdf), 0);
    }
    let bestLabel: { label: string; words: string[] } | null = null;
    for (const label of [...u.labels, ...nameReadings(u.name)]) {
      const reading = labelReading(label, rawWords);
      if (reading && (!bestLabel || reading.length > bestLabel.words.length)) bestLabel = { label, words: reading };
    }
    let labelScore = 0;
    if (bestLabel)
      labelScore = LABEL_WEIGHT * bestLabel.words.reduce((sum, w) => sum + (index.idf.get(stem(w)) ?? index.defaultIdf), 0);
    if (textScore === 0 && labelScore === 0) return;
    let total = textScore + labelScore;
    const inPackage = u.package !== null && mentioned.has(u.package);
    if (inPackage) total *= 1.5;
    if (hits.length > 0) add(i, textScore, { kind: "description", words: hits });
    if (bestLabel) add(i, labelScore, { kind: "label", label: bestLabel.label, words: bestLabel.words });
    if (inPackage) add(i, total - textScore - labelScore, { kind: "package", package: u.package! });
    const fit = u.package !== null ? fitting.get(u.package) : undefined;
    if (fit) add(i, total * 0.5, { kind: "package_words", package: u.package!, words: fit });
  });

  // 4. One step outward from the best matches.
  const seeds = [...scored.entries()].sort((a, b) => b[1].score - a[1].score || a[0] - b[0]).slice(0, 5);
  const NEIGHBOURS = 30;
  for (const [si, s] of seeds) {
    const seed = index.units[si];
    const callees = seed.callees.map((c) => index.byName.get(c)).filter((x): x is number => x !== undefined && x !== si);
    const callers = (index.callers.get(seed.name) ?? []).filter((x) => x !== si);
    const prefer = (list: number[]) =>
      [...new Set(list)]
        .sort(
          (a, b) =>
            (scored.get(b)?.score ?? 0) - (scored.get(a)?.score ?? 0) ||
            Number(index.units[b].package === seed.package) - Number(index.units[a].package === seed.package) ||
            a - b,
        )
        .slice(0, NEIGHBOURS);
    const bonus = s.score * 0.25;
    for (const c of prefer(callees)) add(c, bonus, { kind: "called_by", routine: seed.name });
    for (const c of prefer(callers)) add(c, bonus, { kind: "calls", routine: seed.name });
  }

  return [...scored.entries()]
    .sort((a, b) => b[1].score - a[1].score || index.units[a[0]].name.localeCompare(index.units[b[0]].name))
    .slice(0, Math.max(0, limit))
    .map(([i, s]) => {
      const u = index.units[i];
      return {
        name: u.name,
        path: u.path,
        package: u.package,
        score: Math.round(s.score * 100) / 100,
        reasons: s.reasons,
        doNotModify: u.doNotModify,
        compiled: u.compiled,
        testUnit: u.testUnit,
      };
    });
}
