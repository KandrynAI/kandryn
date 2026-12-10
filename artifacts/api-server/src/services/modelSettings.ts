/**
 * Which model a purpose uses right now (0055).
 *
 * `getModel(purpose)` is the one way a call site learns its model id. Order:
 *
 *   1. `MODEL_<PURPOSE>` in the environment, an operator's override;
 *   2. the purpose's `model_settings` row, kept current by the scheduled job;
 *   3. the default in `modelIds.ts`.
 *
 * Never throws. The rows are read in one query and cached per function
 * instance for 60 s; a database error returns the defaults and is logged once
 * until a read succeeds again. Nothing here switches a model: this module only
 * READS `model_id`. The scheduled job in `modelUpdate.ts` is its only writer,
 * and `modelSettings.guard.test.ts` fails the build if that changes.
 *
 * `@workspace/db` is imported lazily, inside the loader, so the many db-free
 * services that call getModel (aiService, veria, narratia, aegis) stay
 * importable without a DATABASE_URL, as their tests require. Without one, the
 * import throws, the throw is caught, and the defaults are used.
 */
import { logger } from "../lib/logger.js";
import {
  MODEL_DEFAULTS,
  MODEL_PURPOSES,
  replaceRetiredModel,
  type ModelPurpose,
} from "./modelIds.js";
import { classifyAgentFailure } from "./failureCopy.js";

export const MODEL_CACHE_MS = 60_000;

export interface StoredModelRow {
  purpose: string;
  modelId: string;
}

export interface ModelResolverDeps {
  /** Every settings row. May throw; the resolver catches. */
  loadRows: () => Promise<StoredModelRow[]>;
  /** The model ids each provider listed at the last check, or null when never checked. May throw. */
  loadListed: (provider: "anthropic" | "openai") => Promise<string[] | null>;
  env: () => NodeJS.ProcessEnv;
  now: () => number;
}

export function envKey(purpose: ModelPurpose): string {
  return `MODEL_${purpose.toUpperCase()}`;
}

function isPurpose(p: string): p is ModelPurpose {
  return (MODEL_PURPOSES as readonly string[]).includes(p);
}

export function createModelResolver(deps: ModelResolverDeps) {
  let rows: { at: number; byPurpose: Map<string, string> } | null = null;
  const listed = new Map<string, { at: number; ids: Set<string> | null }>();
  let dbErrorLogged = false;

  async function stored(): Promise<Map<string, string>> {
    const t = deps.now();
    if (rows && t - rows.at < MODEL_CACHE_MS) return rows.byPurpose;
    let byPurpose = new Map<string, string>();
    try {
      for (const r of await deps.loadRows()) {
        if (isPurpose(r.purpose) && typeof r.modelId === "string" && r.modelId.trim()) {
          byPurpose.set(r.purpose, r.modelId.trim());
        }
      }
      dbErrorLogged = false;
    } catch (err) {
      if (!dbErrorLogged) {
        logger.warn({ err }, "Model settings could not be read; using the defaults in code");
        dbErrorLogged = true;
      }
      byPurpose = new Map();
    }
    rows = { at: t, byPurpose };
    return byPurpose;
  }

  async function getModel(purpose: ModelPurpose): Promise<string> {
    const fromEnv = deps.env()[envKey(purpose)]?.trim();
    if (fromEnv) return fromEnv;
    return (await stored()).get(purpose) ?? MODEL_DEFAULTS[purpose].modelId;
  }

  async function listedIds(provider: "anthropic" | "openai"): Promise<Set<string> | null> {
    const t = deps.now();
    const hit = listed.get(provider);
    if (hit && t - hit.at < MODEL_CACHE_MS) return hit.ids;
    let ids: Set<string> | null = null;
    try {
      const list = await deps.loadListed(provider);
      ids = list && list.length > 0 ? new Set(list) : null;
    } catch {
      ids = null;
    }
    listed.set(provider, { at: t, ids });
    return ids;
  }

  /**
   * The model for a purpose that a project may pin (0030).
   *
   * A pin naming a retired id maps to its replacement, as before. A pin the
   * provider no longer lists, by the last scheduled check, resolves to the
   * purpose's current model and is logged. The pin itself is never rewritten:
   * it is the customer's setting, not ours. With no list yet (never checked,
   * or no platform key) a pin is trusted as it is.
   */
  async function resolvePinned(purpose: ModelPurpose, pin: string | null | undefined): Promise<string> {
    const raw = pin?.trim();
    if (!raw) return getModel(purpose);
    const mapped = replaceRetiredModel(raw);
    if (mapped.retired) {
      logger.warn({ purpose, pinned: raw, using: mapped.model }, "Pinned model is retired; using its replacement");
      return mapped.model;
    }
    const ids = await listedIds(MODEL_DEFAULTS[purpose].provider);
    if (ids && !ids.has(raw)) {
      const using = await getModel(purpose);
      logger.warn({ purpose, pinned: raw, using }, "Pinned model is no longer listed by the provider; using the purpose's current model");
      return using;
    }
    return raw;
  }

  function invalidate(): void {
    rows = null;
    listed.clear();
  }

  return { getModel, resolvePinned, invalidate };
}

async function loadDb() {
  return import("@workspace/db");
}

const resolver = createModelResolver({
  loadRows: async () => {
    const { db, modelSettingsTable } = await loadDb();
    return db.select({ purpose: modelSettingsTable.purpose, modelId: modelSettingsTable.modelId }).from(modelSettingsTable);
  },
  loadListed: async (provider) => {
    const { db, modelProviderStateTable } = await loadDb();
    const { eq } = await import("drizzle-orm");
    const [row] = await db
      .select({ ids: modelProviderStateTable.listedIds })
      .from(modelProviderStateTable)
      .where(eq(modelProviderStateTable.provider, provider));
    return Array.isArray(row?.ids) ? row.ids : null;
  },
  env: () => process.env,
  now: () => Date.now(),
});

/** The model id this purpose should be called with now. Never throws. */
export const getModel = resolver.getModel;
/** The model id for a purpose a project may pin. Never throws. */
export const resolvePinnedModel = resolver.resolvePinned;
/** Drop this instance's cache, after the job changed a row. */
export const invalidateModelCache = resolver.invalidate;

/** Every purpose's current id, for the health log. */
export async function modelsInUse(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const p of MODEL_PURPOSES) out[p] = await getModel(p);
  return out;
}

// ---------------------------------------------------------------------------
// Reacting between checks
// ---------------------------------------------------------------------------

export const MARK_INTERVAL_MS = 60_000;
const lastMarked = new Map<string, number>();

/**
 * A call found its model missing: flag every purpose on that model as failing
 * so the next dispatcher tick checks it straight away.
 *
 * Nothing is switched here, and the request that failed is not retried with
 * another model: switching happens only in the scheduled job. One cheap write,
 * at most once a minute per model per instance, and only when the row still
 * names this exact model, so a project pin or an environment override that
 * fails never flags the purpose's own setting. Clearing `last_checked_at` is
 * what makes the purpose due. Never throws.
 */
export async function noteModelFailure(model: string, err: unknown): Promise<void> {
  try {
    if (classifyAgentFailure(err) !== "model_unavailable") return;
    const t = Date.now();
    const prev = lastMarked.get(model);
    if (prev != null && t - prev < MARK_INTERVAL_MS) return;
    lastMarked.set(model, t);
    const { db, modelSettingsTable } = await loadDb();
    const { and, eq, or, ne, isNotNull } = await import("drizzle-orm");
    const flagged = await db
      .update(modelSettingsTable)
      .set({ status: "failing", lastCheckedAt: null })
      .where(
        and(
          eq(modelSettingsTable.modelId, model),
          or(ne(modelSettingsTable.status, "failing"), isNotNull(modelSettingsTable.lastCheckedAt)),
        ),
      )
      .returning({ purpose: modelSettingsTable.purpose });
    if (flagged.length > 0) {
      logger.warn({ model, purposes: flagged.map((f) => f.purpose) }, "Model not found on a call; flagged for the next model check");
    }
  } catch (e) {
    logger.warn({ err: e, model }, "Could not flag a missing model for the next check");
  }
}

/**
 * For a provider call's `.catch`: flag the model when it was not found, then
 * rethrow the original error unchanged, so the caller's own handling is
 * exactly what it was.
 */
export function onModelError(model: string): (err: unknown) => Promise<never> {
  return async (err: unknown): Promise<never> => {
    await noteModelFailure(model, err);
    throw err;
  };
}
