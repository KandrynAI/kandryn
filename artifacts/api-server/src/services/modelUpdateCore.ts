/**
 * The model update job's decisions, with nothing to read or write (0055).
 *
 * What a family is, what counts as newer, which purposes a check reaches
 * first, what a failover and an update choose, and the alert text. The job
 * (`modelUpdate.ts`) supplies the provider's model list and a smoke test and
 * applies what this returns. Kept pure so every rule is tested without a
 * database or a provider.
 *
 * Contains no model id: the parser reads the SHAPE of an id.
 */

/** A Claude id read by shape: `claude-<line>-<major>[-<minor>][-<YYYYMMDD>]`. */
export interface ParsedClaudeId {
  line: string;
  major: number;
  minor: number;
  dated: boolean;
}

/**
 * The lines a purpose may stay inside. A line is the tier: an update never
 * leaves it. Anything else (the older shape with the version before the line,
 * a `-preview`, `-beta` or `-latest` id, an unknown line) does not parse and
 * so can never be a candidate.
 */
const CLAUDE_ID = /^claude-(sonnet|opus|haiku|fable|mythos)-(\d{1,2})(?:-(\d{1,2}))?(?:-(\d{8}))?$/;

export function parseClaudeId(id: string): ParsedClaudeId | null {
  const m = CLAUDE_ID.exec(id);
  if (!m) return null;
  return { line: m[1], major: Number(m[2]), minor: m[3] != null ? Number(m[3]) : 0, dated: m[4] != null };
}

/** An OpenAI dated snapshot: `<alias>-YYYY-MM-DD`. */
const OPENAI_DATED = /-\d{4}-\d{2}-\d{2}$/;

/**
 * The family a purpose stays in, derived from its id when the row is seeded.
 *
 * Claude: the line (`sonnet`, `opus`, ...). OpenAI: the undated alias itself.
 * OpenAI names a new model with a new name, not a new version of an old one,
 * and its list carries no tier, so there is no rule that would tell a newer
 * model of the same tier from a different product. Its update rule therefore
 * never finds a candidate; failover is its only automatic route.
 */
export function familyOf(provider: "anthropic" | "openai", id: string): string {
  if (provider === "anthropic") return parseClaudeId(id)?.line ?? id;
  return id.replace(OPENAI_DATED, "");
}

function versionAbove(a: ParsedClaudeId, b: ParsedClaudeId): boolean {
  return a.major > b.major || (a.major === b.major && a.minor > b.minor);
}

/**
 * The ids an update may move to, newest first.
 *
 * A candidate is: listed by the provider for the platform key (so it exists and
 * is callable), a Claude id in the purpose's own family, an undated alias (a
 * dated id is a snapshot, and `-preview`/`-beta`/`-latest` ids do not parse at
 * all), and strictly newer than the current id by version. Release dates are
 * not used: the list's `created_at` may be an epoch placeholder.
 */
export function updateCandidates(
  current: { provider: "anthropic" | "openai"; modelId: string; family: string },
  listed: Iterable<string>,
): string[] {
  if (current.provider !== "anthropic") return [];
  const now = parseClaudeId(current.modelId);
  if (!now || now.line !== current.family) return [];
  const out: Array<{ id: string; p: ParsedClaudeId }> = [];
  for (const id of new Set(listed)) {
    const p = parseClaudeId(id);
    if (!p || p.dated || p.line !== current.family || !versionAbove(p, now)) continue;
    out.push({ id, p });
  }
  return out.sort((x, y) => (versionAbove(x.p, y.p) ? -1 : versionAbove(y.p, x.p) ? 1 : 0)).map((c) => c.id);
}

/** After a change: the previous id first, then the old list without either id. */
export function nextFallbacks(previous: string, next: string, fallbacks: readonly string[]): string[] {
  return [previous, ...fallbacks.filter((f) => f !== previous && f !== next)];
}

export type SettingStatus = "ok" | "missing" | "failing" | "unchecked";

/** The parts of a `model_settings` row a check reads. */
export interface SettingRow {
  purpose: string;
  provider: "anthropic" | "openai";
  modelId: string;
  fallbackIds: string[];
  family: string;
  autoUpdate: boolean;
  status: SettingStatus;
  lastCheckedAt: Date | null;
}

export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a purpose is due: never checked, flagged by a call that found its
 * model missing (which clears `last_checked_at`), or checked over a day ago.
 */
export function isDue(row: Pick<SettingRow, "lastCheckedAt">, now: Date): boolean {
  return row.lastCheckedAt == null || now.getTime() - row.lastCheckedAt.getTime() >= CHECK_INTERVAL_MS;
}

/**
 * The due purposes in the order a check reaches them. A model the provider no
 * longer lists comes first, then one a call flagged as failing, then the rest
 * oldest-checked first, so when the time budget runs out it is routine update
 * checks that carry to the next tick.
 */
export function orderForCheck<T extends SettingRow>(rows: readonly T[], listed: ReadonlySet<string>, now: Date): T[] {
  const rank = (r: T): number => (!listed.has(r.modelId) ? 0 : r.status === "failing" ? 1 : 2);
  return rows
    .filter((r) => isDue(r, now))
    .sort((a, b) => rank(a) - rank(b) || (a.lastCheckedAt?.getTime() ?? 0) - (b.lastCheckedAt?.getTime() ?? 0));
}

/** One real call with the purpose's request shape; true only if it succeeded AND the reply parsed. */
export type SmokeTest = (modelId: string) => Promise<boolean>;

export interface PurposeOutcome {
  purpose: string;
  from: string;
  /** The new id, or null when nothing changed. */
  to: string | null;
  reason: "failover" | "update" | null;
  status: SettingStatus;
  fallbackIds: string[];
  /** Every smoke test this check ran, in order. */
  tried: Array<{ id: string; passed: boolean }>;
  /** Set when the check found something a person should hear about. */
  problem: string | null;
}

/**
 * Check one purpose. At most ONE change per check: a failover is not followed
 * by an update in the same pass, so a person reading the alert sees one cause
 * per line, and the next daily check takes it from there.
 *
 *   1. Missing from the list: fail over to the first listed fallback that
 *      passes. None: status `failing`, nothing changes.
 *   2. Listed but flagged failing by a call: smoke the current model. A pass
 *      means the model is fine for Kandryn's key (the call that flagged it was
 *      most likely a customer key without access), so status goes back to ok
 *      with no change. A failure fails over as in 1.
 *   3. Update, when the row allows it and the purpose is not one that never
 *      updates: the newest same-family candidate that passes. This also runs
 *      when 1 or 2 found no fallback, as the last way out.
 */
export async function checkPurpose(
  row: SettingRow,
  listed: ReadonlySet<string>,
  smoke: SmokeTest,
  opts: { neverAutoUpdate: boolean },
): Promise<PurposeOutcome> {
  const tried: PurposeOutcome["tried"] = [];
  const run = async (id: string): Promise<boolean> => {
    let passed = false;
    try {
      passed = await smoke(id);
    } catch {
      passed = false;
    }
    tried.push({ id, passed });
    return passed;
  };
  const changeTo = (to: string, reason: "failover" | "update"): PurposeOutcome => ({
    purpose: row.purpose,
    from: row.modelId,
    to,
    reason,
    status: "ok",
    fallbackIds: nextFallbacks(row.modelId, to, row.fallbackIds),
    tried,
    problem: null,
  });
  const failover = async (): Promise<string | null> => {
    for (const id of row.fallbackIds) {
      if (id === row.modelId || !listed.has(id)) continue;
      if (await run(id)) return id;
    }
    return null;
  };

  let status: SettingStatus = "ok";
  let problem: string | null = null;

  if (!listed.has(row.modelId)) {
    const to = await failover();
    if (to) return changeTo(to, "failover");
    status = "failing";
    problem = "The provider no longer lists this model, and no fallback is listed and passes its smoke test.";
  } else if (row.status === "failing") {
    if (!(await run(row.modelId))) {
      const to = await failover();
      if (to) return changeTo(to, "failover");
      status = "failing";
      problem = "This model failed its smoke test, and no fallback is listed and passes its smoke test.";
    }
  }

  if (row.autoUpdate && !opts.neverAutoUpdate) {
    for (const id of updateCandidates(row, listed)) {
      if (await run(id)) return changeTo(id, "update");
    }
  }

  return { purpose: row.purpose, from: row.modelId, to: null, reason: null, status, fallbackIds: row.fallbackIds, tried, problem };
}

/** Whether a check's outcomes deserve the alert email: a change, or a problem that is new. */
export function needsAlert(outcomes: readonly PurposeOutcome[], previous: ReadonlyMap<string, SettingStatus>): boolean {
  return outcomes.some((o) => o.to != null || (o.problem != null && previous.get(o.purpose) !== o.status));
}

/** The internal alert. Ids appear here on purpose: it goes to the platform operator, never a customer. */
export function alertText(outcomes: readonly PurposeOutcome[], provider: string): { subject: string; text: string } {
  const changed = outcomes.filter((o) => o.to != null);
  const problems = outcomes.filter((o) => o.to == null && o.problem != null);
  const lines: string[] = [`Kandryn model check (${provider}).`, ""];
  if (changed.length > 0) {
    lines.push("Changed:");
    for (const o of changed) {
      const smoke = o.tried.find((t) => t.id === o.to)?.passed ? "passed" : "not run";
      lines.push(`- ${o.purpose}: ${o.from} -> ${o.to} (reason: ${o.reason}; smoke test ${smoke})`);
    }
    lines.push("");
  }
  if (problems.length > 0) {
    lines.push("Needs attention (nothing was changed):");
    for (const o of problems) {
      const tried = o.tried.length > 0 ? o.tried.map((t) => `${t.id} ${t.passed ? "passed" : "failed"}`).join(", ") : "no candidate";
      lines.push(`- ${o.purpose}: ${o.from}, status ${o.status}. ${o.problem} Tried: ${tried}.`);
    }
    lines.push("");
  }
  lines.push("Settings and the change log: GET /api/internal/model-settings with the CRON_SECRET bearer.");
  const subject =
    changed.length > 0
      ? `Kandryn models: ${changed.length} changed${problems.length > 0 ? `, ${problems.length} need attention` : ""}`
      : `Kandryn models: ${problems.length} need attention`;
  return { subject, text: lines.join("\n") };
}
