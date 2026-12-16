import type { Request } from "express";
import { and, desc, eq, gte, isNull, lt, sql, type SQL } from "drizzle-orm";
import { db, auditLogTable, teamsTable } from "@workspace/db";
import type { AuditAction } from "../../../../shared/types/auditLog.js";
import { AUDIT_RETENTION_DAYS } from "../../../../shared/types/auditLog.js";
import { logger } from "../lib/logger.js";
import { idsInMetadata, scrubMetadata } from "./reportPeopleCore.js";

interface LogParams {
  userId: string;
  teamId?: number | null;
  action: AuditAction;
  entityType?: string;
  entityId?: number;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
}

// ── Core logging function ─────────────────────────────────────────
// ALWAYS call this fire-and-forget. Never await at the call site.
//   Wrong:  await audit.log({...})
//   Right:  audit.log({...})   // no await
export function log(params: LogParams): void {
  // Insert async but never block or fail the caller.
  db.insert(auditLogTable)
    .values({
      teamId: params.teamId ?? null,
      userId: params.userId,
      action: params.action,
      entityType: params.entityType ?? null,
      entityId: params.entityId ?? null,
      metadata: params.metadata ?? null,
      ipAddress: params.ipAddress ?? null,
      userAgent: params.userAgent ?? null,
    })
    .catch((err) => {
      // Audit failures must never crash or slow requests.
      logger.warn({ err, action: params.action }, "Audit log insert failed");
    });
}

// ── Extract the client IP from an Express request ─────────────────
/**
 * Who acted on an outbound action (TA-3): the person whose request spent the
 * project's connection, recorded in the PROJECT's workspace (never the
 * actor's active one). Fire-and-forget like `log`.
 */
export function outbound(
  req: Request & { userId: string },
  project: { teamId: number | null },
  action: AuditAction,
  entity: { type: string; id: number },
  metadata?: Record<string, unknown>,
): void {
  log({
    userId: req.userId,
    teamId: project.teamId,
    action,
    entityType: entity.type,
    entityId: entity.id,
    metadata,
    ipAddress: getIp(req),
    userAgent: req.headers["user-agent"],
  });
}

export function getIp(req: Request): string | undefined {
  const xff = req.headers["x-forwarded-for"];
  const first = Array.isArray(xff) ? xff[0] : xff?.split(",")[0];
  return first?.trim() || req.socket?.remoteAddress || undefined;
}

// ── Query audit log (admin only) ──────────────────────────────────
/**
 * The project an audit row is about (TA-8), or null: the entity itself when it
 * is a project, the metadata's projectId, or the project of the run, work
 * item, repository, document or plan the row names. A row whose entity has
 * since been deleted, and a row about no project, give null and fall under the
 * workspace rule.
 */
const AUDIT_PROJECT = sql`COALESCE(
  CASE WHEN ${auditLogTable.entityType} = 'project' THEN ${auditLogTable.entityId} END,
  CASE WHEN (${auditLogTable.metadata}->>'projectId') ~ '^[0-9]{1,9}$' THEN (${auditLogTable.metadata}->>'projectId')::int END,
  CASE WHEN ${auditLogTable.entityType} = 'run' THEN (SELECT r.project_id FROM runs r WHERE r.id = ${auditLogTable.entityId}) END,
  CASE WHEN ${auditLogTable.entityType} = 'work_item' THEN (SELECT t.project_id FROM tasks t WHERE t.id = ${auditLogTable.entityId}) END,
  CASE WHEN ${auditLogTable.entityType} = 'repository' THEN (SELECT rp.project_id FROM repositories rp WHERE rp.id = ${auditLogTable.entityId}) END,
  CASE WHEN ${auditLogTable.entityType} = 'knowledge_source' THEN (SELECT k.project_id FROM knowledge_sources k WHERE k.id = ${auditLogTable.entityId}) END,
  CASE WHEN ${auditLogTable.entityType} = 'change_plan' THEN (SELECT r2.project_id FROM change_plans cp JOIN runs r2 ON r2.id = cp.run_id WHERE cp.id = ${auditLogTable.entityId}) END
)`;

/** The creator of the personal (not shared) project the row is about, or null. */
const PERSONAL_CREATOR = sql`(SELECT p.user_id FROM projects p
  WHERE p.id = ${AUDIT_PROJECT} AND NOT (p.visibility = 'team' AND p.team_id IS NOT NULL))`;

/**
 * Who sees which audit rows (TA-8):
 *   - an admin of the workspace sees its rows, except rows about someone
 *     else's personal project;
 *   - anyone sees the rows about their own personal projects, whichever
 *     workspace id the row carries.
 * The chain check is not filtered: it verifies every row of the workspace.
 */
export function auditVisibleCondition(viewer: { userId: string; teamId: number | null; isAdmin: boolean }): SQL {
  const own = sql`${PERSONAL_CREATOR} = ${viewer.userId}`;
  if (!viewer.isAdmin || viewer.teamId == null) return own;
  return sql`((${auditLogTable.teamId} = ${viewer.teamId} AND (${PERSONAL_CREATOR} IS NULL OR ${PERSONAL_CREATOR} = ${viewer.userId})) OR ${own})`;
}

interface QueryParams {
  /** Which rows the reader may see (auditVisibleCondition). */
  visible: SQL;
  days?: number; // default 30
  action?: string;
  userId?: string; // filter to one member
  before?: Date; // cursor for pagination
  limit?: number; // default 50, max 200
}

export async function queryLog(params: QueryParams): Promise<AuditLogRecordRow[]> {
  const { visible, days = 30, action, userId, before, limit = 50 } = params;

  const since = new Date(Date.now() - days * 24 * 3600 * 1000);
  const cap = Math.min(limit, 200);

  const conditions = [visible, gte(auditLogTable.createdAt, since)];
  if (action) conditions.push(eq(auditLogTable.action, action));
  if (userId) conditions.push(eq(auditLogTable.userId, userId));
  if (before) conditions.push(lt(auditLogTable.createdAt, before));

  return db
    .select()
    .from(auditLogTable)
    .where(and(...conditions))
    .orderBy(desc(auditLogTable.createdAt))
    .limit(cap + 1); // fetch one extra to detect hasMore
}

type AuditLogRecordRow = typeof auditLogTable.$inferSelect;

// ── As a report shows it (TA-6) ───────────────────────────────────
type NameLookup = (ids: Iterable<string>) => Promise<Map<string, string>>;

/**
 * Audit rows as the audit screen and its export show them: the actor's display
 * name in place of the user id, and the metadata with any address, raw error
 * text or user id removed or named (reportPeople.scrubMetadata). The stored
 * rows, and the hash chain over them, are unchanged.
 */
export async function presentRows(rows: AuditLogRecordRow[], namesFor: NameLookup) {
  const ids = new Set<string>(rows.map((r) => r.userId));
  for (const r of rows) idsInMetadata(r.metadata, ids);
  const names = await namesFor(ids);
  return rows.map(({ userId, metadata, ...r }) => ({
    ...r,
    actor: names.get(userId) ?? "Another member",
    metadata: scrubMetadata(metadata, names) as Record<string, unknown> | null,
  }));
}

// ── CSV export ────────────────────────────────────────────────────
export async function exportCsv(visible: SQL, days: number, namesFor: NameLookup): Promise<string> {
  const since = new Date(Date.now() - days * 24 * 3600 * 1000);

  // The same rule as the screen (TA-8).
  const rows = await db
    .select()
    .from(auditLogTable)
    .where(and(visible, gte(auditLogTable.createdAt, since)))
    .orderBy(desc(auditLogTable.createdAt))
    .limit(10000);

  // The same rows the screen shows, named the same way (TA-6).
  const presented = await presentRows(rows, namesFor);
  const headers = ["timestamp", "person", "action", "entity_type", "entity_id", "ip_address", "metadata"];

  const lines = [
    headers.join(","),
    ...presented.map((r) =>
      [
        r.createdAt.toISOString(),
        csvEscape(r.actor),
        csvEscape(r.action),
        csvEscape(r.entityType ?? ""),
        r.entityId ?? "",
        csvEscape(r.ipAddress ?? ""),
        csvEscape(r.metadata ? JSON.stringify(r.metadata) : ""),
      ].join(","),
    ),
  ];

  return lines.join("\n");
}

function csvEscape(value: string): string {
  if (value.includes(",") || value.includes('"') || value.includes("\n")) {
    return '"' + value.replace(/"/g, '""') + '"';
  }
  return value;
}

// ── Hash-chain verification (governance item 7) ───────────────────
export interface ChainVerification {
  ok: boolean;
  firstBrokenId: number | null;
  rowsChecked: number;
}

/** Verify a team's audit hash chain via the DB verifier (0033). Reports the
 *  first tampered/deleted row, or ok across all hash-bearing rows. */
export async function verifyChain(teamId: number): Promise<ChainVerification> {
  const res = await db.execute(
    sql`SELECT ok, first_broken_id, rows_checked FROM audit_log_verify(${teamId})`,
  );
  const rows = (res as unknown as { rows?: Array<{ ok: boolean; first_broken_id: number | null; rows_checked: string | number }> }).rows ?? [];
  const r = rows[0];
  return {
    ok: Boolean(r?.ok),
    firstBrokenId: r?.first_broken_id != null ? Number(r.first_broken_id) : null,
    rowsChecked: r?.rows_checked != null ? Number(r.rows_checked) : 0,
  };
}

/** Verify every team's chain (for the nightly monitoring pass). Returns the
 *  teams whose chain is broken, empty when all verify clean. */
export async function verifyAllChains(): Promise<Array<{ teamId: number; firstBrokenId: number | null }>> {
  const teams = await db.select({ id: teamsTable.id }).from(teamsTable);
  const broken: Array<{ teamId: number; firstBrokenId: number | null }> = [];
  for (const t of teams) {
    const r = await verifyChain(t.id);
    if (!r.ok) broken.push({ teamId: t.id, firstBrokenId: r.firstBrokenId });
  }
  return broken;
}

// ── Retention cleanup (called by the nightly cron) ────────────────
export async function runRetentionCleanup(): Promise<{ deleted: number }> {
  // For each team, delete rows older than its retention window: the per-team
  // override (0031) when set, else the plan default.
  const allTeams = await db
    .select({ id: teamsTable.id, plan: teamsTable.plan, auditRetentionDays: teamsTable.auditRetentionDays })
    .from(teamsTable);

  let totalDeleted = 0;

  for (const team of allTeams) {
    const retentionDays = team.auditRetentionDays ?? AUDIT_RETENTION_DAYS[team.plan] ?? 30;
    const cutoff = new Date(Date.now() - retentionDays * 24 * 3600 * 1000);

    const result = await db
      .delete(auditLogTable)
      .where(and(eq(auditLogTable.teamId, team.id), lt(auditLogTable.createdAt, cutoff)))
      .returning({ id: auditLogTable.id });
    totalDeleted += result.length;
  }

  // Also clean up orphan rows (no team, older than 30 days).
  const orphanCutoff = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  const orphans = await db
    .delete(auditLogTable)
    .where(and(isNull(auditLogTable.teamId), lt(auditLogTable.createdAt, orphanCutoff)))
    .returning({ id: auditLogTable.id });
  totalDeleted += orphans.length;

  return { deleted: totalDeleted };
}
