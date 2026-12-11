/**
 * The claim that lets exactly one request prepare one on-request preview
 * (the screen mockup, the behavior table), with no new column.
 *
 * A preview step that a reviewer asks for lives inside one kind's `detail` in
 * `suggestions.preview`, under its own key (`ui` → `mockup`, `behavior` →
 * `table`). The kind sits at a different index in `kinds` from one suggestion
 * to the next, so the array is rebuilt with that kind's `detail[key]`
 * replaced. The WHERE clause is what makes it a claim: Postgres re-checks it
 * against the committed row when two requests race on the same suggestion
 * (READ COMMITTED re-evaluation), so exactly one of them updates a row.
 *
 * Timestamps are ISO strings written only by the services that use this, so
 * comparing them as text orders them correctly and a hand-edited value cannot
 * make a cast fail.
 */

import { sql, type SQL } from "drizzle-orm";

/** The preview with `kinds[kind].detail[key]` replaced by `value`. Other kinds and keys are untouched. */
export function withKindDetail(kind: string, key: string, value: unknown): SQL {
  return sql`jsonb_set(s.preview, '{kinds}', (
    SELECT jsonb_agg(
      CASE WHEN e.k->>'kind' = ${kind}
        THEN jsonb_set(e.k, '{detail}',
          COALESCE(NULLIF(e.k->'detail', 'null'::jsonb), '{}'::jsonb)
            || jsonb_build_object(${key}::text, ${JSON.stringify(value)}::jsonb))
        ELSE e.k END
      ORDER BY e.ord)
    FROM jsonb_array_elements(s.preview->'kinds') WITH ORDINALITY AS e(k, ord)))`;
}

export interface DetailClaim {
  suggestionId: number;
  kind: string;
  key: string;
  /** The in-progress status, e.g. "drawing" or "preparing". */
  busy: string;
  /** The record written by the claim: its status is `busy` and its `requestedAt` is the claim's. */
  record: { requestedAt?: string };
  /** Without it, a `ready` record also refuses the claim. */
  redo: boolean;
  /** A `busy` record requested before this may be taken. */
  staleBefore: string;
}

/**
 * Claim the step. Succeeds only when the suggestion has the kind and no fresh
 * claim is in progress; without `redo`, a ready record also refuses.
 */
export function claimDetailSql(c: DetailClaim): SQL {
  const path = (field: string) => sql`ARRAY['detail', ${c.key}::text, ${field}::text]`;
  return sql`UPDATE suggestions s SET preview = ${withKindDetail(c.kind, c.key, c.record)}
    WHERE s.id = ${c.suggestionId}
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.preview->'kinds') u WHERE u->>'kind' = ${c.kind})
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(s.preview->'kinds') u
        WHERE u->>'kind' = ${c.kind} AND (
          (u#>>${path("status")} = ${c.busy}
             AND COALESCE(u#>>${path("requestedAt")}, '') >= ${c.staleBefore})
          OR (${c.redo}::boolean IS FALSE AND u#>>${path("status")} = 'ready')))
    RETURNING s.id`;
}

/** Store the finished record, but only over OUR claim: a stale claim someone else took is left alone. */
export function completeDetailSql(c: {
  suggestionId: number;
  kind: string;
  key: string;
  busy: string;
  requestedAt: string;
  record: unknown;
}): SQL {
  const path = (field: string) => sql`ARRAY['detail', ${c.key}::text, ${field}::text]`;
  return sql`UPDATE suggestions s SET preview = ${withKindDetail(c.kind, c.key, c.record)}
    WHERE s.id = ${c.suggestionId}
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(s.preview->'kinds') u
        WHERE u->>'kind' = ${c.kind}
          AND u#>>${path("status")} = ${c.busy}
          AND u#>>${path("requestedAt")} = ${c.requestedAt})
    RETURNING s.id`;
}

/** Rows a raw `db.execute` returned, whichever shape the driver used. */
export function rowCount(res: unknown): number {
  const rows = Array.isArray(res) ? res : ((res as { rows?: unknown[] })?.rows ?? []);
  return rows.length;
}
