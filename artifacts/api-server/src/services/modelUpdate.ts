/**
 * The scheduled model check (0055): dispatcher step 10.
 *
 * Keeps each purpose's `model_settings` row pointing at a model that works.
 * For each provider with a platform key it lists the models that key can call,
 * fails a purpose over when its model is gone, moves it to a newer model in
 * the same family when the row allows it, and emails the platform operator
 * whenever it changed anything or found a problem.
 *
 * THE ONLY WRITER OF `model_settings.model_id`. Seeding and changes both live
 * here, and `modelSettings.guard.test.ts` fails the build if another file
 * writes that column. A model is never switched inside a user's request: calls
 * only flag a purpose (`noteModelFailure`), and this job, on the next tick,
 * decides.
 *
 * Real work at most once a day per purpose, plus at once for a purpose a call
 * flagged. Two ticks cannot both check a provider: `claimProvider` is one
 * conditional UPDATE. With no platform key for a provider it logs once and
 * changes nothing.
 */
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  db,
  modelChangeLogTable,
  modelProviderStateTable,
  modelSettingsTable,
} from "@workspace/db";
import { logger } from "../lib/logger.js";
import { MODEL_DEFAULTS, MODEL_PURPOSES, NEVER_AUTO_UPDATE, type ModelPurpose } from "./modelIds.js";
import {
  alertText,
  checkPurpose,
  familyOf,
  needsAlert,
  orderForCheck,
  type PurposeOutcome,
  type SettingRow,
  type SettingStatus,
} from "./modelUpdateCore.js";
import { platformModelKey } from "./modelKey.js";
import { smokeTest } from "./modelSmoke.js";
import { invalidateModelCache } from "./modelSettings.js";
import { sendPlatformAlert } from "./emailService.js";

export type Provider = "anthropic" | "openai";
const PROVIDERS: Provider[] = ["anthropic", "openai"];

/**
 * How long a claim holds. Shorter than the five-minute tick, so a check whose
 * function died is picked up by the next tick, and longer than any check runs.
 */
export const CLAIM_STALE_MINUTES = 4;
/** The check's own time budget. Missing purposes go first; what is left carries to the next tick. */
export const CHECK_BUDGET_MS = 90_000;
const LIST_TIMEOUT_MS = 20_000;

export interface SeedRow {
  purpose: ModelPurpose;
  provider: Provider;
  modelId: string;
  fallbackIds: string[];
  family: string;
  autoUpdate: boolean;
}

/** The seed rows for one provider, from the defaults in code. */
export function seedRows(provider: Provider): SeedRow[] {
  return MODEL_PURPOSES.filter((p) => MODEL_DEFAULTS[p].provider === provider).map((p) => {
    const d = MODEL_DEFAULTS[p];
    return {
      purpose: p,
      provider,
      modelId: d.modelId,
      fallbackIds: [...d.fallbackIds],
      family: familyOf(provider, d.modelId),
      autoUpdate: d.autoUpdate,
    };
  });
}

export interface ModelStore {
  /** Insert any missing settings rows and the provider's state row. Never overwrites. */
  seed(provider: Provider, rows: SeedRow[]): Promise<void>;
  /** The conditional claim. True for exactly one caller while a purpose is due. */
  claim(provider: Provider): Promise<boolean>;
  rows(provider: Provider): Promise<SettingRow[]>;
  saveListed(provider: Provider, ids: string[]): Promise<void>;
  markChecked(purpose: string, status: SettingStatus): Promise<void>;
  /** Write the change and its log row together. False when the row no longer names `from`. */
  applyChange(provider: Provider, o: PurposeOutcome): Promise<boolean>;
}

export interface ModelJobDeps {
  platformKey: (provider: Provider) => string | undefined;
  listModels: (provider: Provider, key: string) => Promise<string[]>;
  smoke: (purpose: ModelPurpose, modelId: string, key: string) => Promise<boolean>;
  store: ModelStore;
  sendAlert: (subject: string, text: string) => Promise<unknown>;
  invalidate: () => void;
  now: () => Date;
}

export interface ModelCheckSummary {
  skipped: Provider[];
  checked: Provider[];
  changes: number;
  problems: number;
  carried: number;
  alerted: boolean;
}

const skipLogged = new Set<Provider>();

/** Never throws: each provider's failure is logged and the other still runs. */
export async function runModelCheck(
  deps: ModelJobDeps = defaultModelJobDeps,
  budgetMs: number = CHECK_BUDGET_MS,
): Promise<ModelCheckSummary> {
  const started = Date.now();
  const summary: ModelCheckSummary = { skipped: [], checked: [], changes: 0, problems: 0, carried: 0, alerted: false };
  const outcomes: Array<{ provider: Provider; outcome: PurposeOutcome }> = [];
  const previous = new Map<string, SettingStatus>();

  for (const provider of PROVIDERS) {
    const key = deps.platformKey(provider);
    if (!key) {
      summary.skipped.push(provider);
      if (!skipLogged.has(provider)) {
        logger.info({ provider }, "Model check skipped: no platform key for this provider");
        skipLogged.add(provider);
      }
      continue;
    }
    try {
      await deps.store.seed(provider, seedRows(provider));
      if (!(await deps.store.claim(provider))) continue;

      let listed: string[];
      try {
        listed = await deps.listModels(provider, key);
      } catch (err) {
        logger.warn({ provider, err }, "Model check: the provider's model list could not be read; nothing changed");
        continue;
      }
      // An empty list is a broken answer, never "every model is gone": reading
      // it as the latter would fail every purpose over at once.
      if (listed.length === 0) {
        logger.warn({ provider }, "Model check: the provider listed no models; nothing changed");
        continue;
      }
      await deps.store.saveListed(provider, listed);
      summary.checked.push(provider);

      const listedSet = new Set(listed);
      const rows = await deps.store.rows(provider);
      // A row a call flagged (last_checked_at cleared) counts as news even
      // though its status already reads failing: nobody has been told yet.
      for (const r of rows) previous.set(r.purpose, r.lastCheckedAt == null ? "unchecked" : r.status);
      const due = orderForCheck(rows, listedSet, deps.now());

      for (let i = 0; i < due.length; i++) {
        if (Date.now() - started > budgetMs) {
          summary.carried += due.length - i;
          logger.info({ provider, carried: due.length - i }, "Model check: time budget used; the rest carry to the next tick");
          break;
        }
        const row = due[i];
        const purpose = row.purpose as ModelPurpose;
        const outcome = await checkPurpose(row, listedSet, (id) => deps.smoke(purpose, id, key), {
          neverAutoUpdate: NEVER_AUTO_UPDATE.has(purpose),
        });
        if (outcome.to != null) {
          if (await deps.store.applyChange(provider, outcome)) {
            summary.changes++;
            logger.warn(
              { purpose, from: outcome.from, to: outcome.to, reason: outcome.reason, tried: outcome.tried },
              "Model changed by the scheduled check",
            );
            outcomes.push({ provider, outcome });
          } else {
            // Someone changed the row by hand during the check. Theirs stands.
            logger.warn({ purpose, from: outcome.from }, "Model check: row changed during the check; left as it is");
          }
        } else {
          await deps.store.markChecked(purpose, outcome.status);
          if (outcome.problem) {
            summary.problems++;
            logger.warn({ purpose, model: outcome.from, status: outcome.status, tried: outcome.tried }, outcome.problem);
          }
          outcomes.push({ provider, outcome });
        }
      }
    } catch (err) {
      logger.warn({ provider, err }, "Model check failed for this provider");
    }
  }

  if (summary.changes > 0) deps.invalidate();

  const all = outcomes.map((o) => o.outcome);
  if (needsAlert(all, previous)) {
    const providers = [...new Set(outcomes.filter((o) => o.outcome.to != null || o.outcome.problem).map((o) => o.provider))];
    const { subject, text } = alertText(
      all.filter((o) => o.to != null || (o.problem != null && previous.get(o.purpose) !== o.status)),
      providers.join(", "),
    );
    try {
      await deps.sendAlert(subject, text);
      summary.alerted = true;
    } catch (err) {
      logger.warn({ err }, "Model check alert could not be sent");
    }
  }
  return summary;
}

// ---------------------------------------------------------------------------
// The real store, provider lists and the internal report
// ---------------------------------------------------------------------------

function toRow(r: typeof modelSettingsTable.$inferSelect): SettingRow {
  return {
    purpose: r.purpose,
    provider: r.provider as Provider,
    modelId: r.modelId,
    fallbackIds: Array.isArray(r.fallbackIds) ? r.fallbackIds.filter((f): f is string => typeof f === "string") : [],
    family: r.family,
    autoUpdate: r.autoUpdate,
    status: r.status as SettingStatus,
    lastCheckedAt: r.lastCheckedAt,
  };
}

/**
 * The claim, exported so it can be raced directly: through two whole checks it
 * would pass with the condition deleted, because the calls serialize on the
 * pool (the lesson 0047 and 0052 paid for).
 */
export async function claimProvider(provider: Provider): Promise<boolean> {
  const claimed = await db.execute(
    sql`UPDATE model_provider_state SET claimed_at = now()
        WHERE provider = ${provider}
          AND (claimed_at IS NULL OR claimed_at < now() - interval '${sql.raw(String(CLAIM_STALE_MINUTES))} minutes')
          AND EXISTS (
            SELECT 1 FROM model_settings s
            WHERE s.provider = ${provider}
              AND (s.last_checked_at IS NULL OR s.last_checked_at < now() - interval '24 hours')
          )
        RETURNING provider`,
  );
  return claimed.rows.length > 0;
}

export const dbModelStore: ModelStore = {
  async seed(provider, rows) {
    if (rows.length > 0) {
      await db
        .insert(modelSettingsTable)
        .values(rows.map((r) => ({ ...r, status: "unchecked", updatedBy: "seed" })))
        .onConflictDoNothing({ target: modelSettingsTable.purpose });
    }
    await db.insert(modelProviderStateTable).values({ provider }).onConflictDoNothing({ target: modelProviderStateTable.provider });
  },
  claim: claimProvider,
  async rows(provider) {
    const rows = await db.select().from(modelSettingsTable).where(eq(modelSettingsTable.provider, provider));
    return rows.map(toRow);
  },
  async saveListed(provider, ids) {
    await db
      .update(modelProviderStateTable)
      .set({ listedIds: ids, listedAt: new Date() })
      .where(eq(modelProviderStateTable.provider, provider));
  },
  async markChecked(purpose, status) {
    await db
      .update(modelSettingsTable)
      .set({ status, lastCheckedAt: new Date() })
      .where(eq(modelSettingsTable.purpose, purpose));
  },
  async applyChange(provider, o) {
    if (o.to == null || o.reason == null) return false;
    const to = o.to;
    const reason = o.reason;
    return db.transaction(async (tx) => {
      const now = new Date();
      const updated = await tx
        .update(modelSettingsTable)
        .set({
          modelId: to,
          fallbackIds: o.fallbackIds,
          status: "ok",
          lastCheckedAt: now,
          updatedAt: now,
          updatedBy: "system",
        })
        .where(and(eq(modelSettingsTable.purpose, o.purpose), eq(modelSettingsTable.modelId, o.from)))
        .returning({ purpose: modelSettingsTable.purpose });
      if (updated.length === 0) return false;
      await tx.insert(modelChangeLogTable).values({
        purpose: o.purpose,
        fromModel: o.from,
        toModel: to,
        reason,
        actor: "system",
        detail: { provider, tried: o.tried, smokePassed: o.tried.some((t) => t.id === to && t.passed) },
      });
      return true;
    });
  },
};

/** Every model id the platform key can call, across all pages. */
export async function listProviderModels(provider: Provider, key: string): Promise<string[]> {
  const ids: string[] = [];
  if (provider === "anthropic") {
    const client = new Anthropic({ apiKey: key, timeout: LIST_TIMEOUT_MS, maxRetries: 1 });
    for await (const m of client.models.list({ limit: 1000 })) ids.push(m.id);
  } else {
    const client = new OpenAI({ apiKey: key, timeout: LIST_TIMEOUT_MS, maxRetries: 1 });
    for await (const m of client.models.list()) ids.push(m.id);
  }
  return ids;
}

export const defaultModelJobDeps: ModelJobDeps = {
  platformKey: platformModelKey,
  listModels: listProviderModels,
  smoke: smokeTest,
  store: dbModelStore,
  sendAlert: sendPlatformAlert,
  invalidate: invalidateModelCache,
  now: () => new Date(),
};

/** For the CRON_SECRET-guarded internal GET: every settings row and the last 50 changes. No listed ids. */
export async function readModelReport(): Promise<{
  settings: Array<typeof modelSettingsTable.$inferSelect>;
  providers: Array<{ provider: string; listedAt: Date | null; listedCount: number; claimedAt: Date | null }>;
  changes: Array<typeof modelChangeLogTable.$inferSelect>;
}> {
  const [settings, providers, changes] = await Promise.all([
    db.select().from(modelSettingsTable).orderBy(modelSettingsTable.purpose),
    db.select().from(modelProviderStateTable),
    db.select().from(modelChangeLogTable).orderBy(desc(modelChangeLogTable.at), desc(modelChangeLogTable.id)).limit(50),
  ]);
  return {
    settings,
    providers: providers.map((p) => ({
      provider: p.provider,
      listedAt: p.listedAt,
      listedCount: Array.isArray(p.listedIds) ? p.listedIds.length : 0,
      claimedAt: p.claimedAt,
    })),
    changes,
  };
}
