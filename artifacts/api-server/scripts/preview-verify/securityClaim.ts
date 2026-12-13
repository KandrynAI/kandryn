// The security scan's "running" claim (SEC-1), against a real Postgres.
// Needs DATABASE_URL and truncates runs, tasks and projects; see
// ../sequence-verify/README.md for the throwaway-database recipe.
//
// The route used to read security_scan_status, then write "running"
// unconditionally, so two clicks inside that gap both scanned, and a finished
// scan could never be run again. Check 2c plants that regression and expects
// BOTH racers to win, so a pass on 2a means the condition is doing the work.
// Section 4 (the SEC-1 follow-up): a gate a critical or high finding blocks is
// never scanned again; 4e plants the claim without that clause and expects it
// to take the row, so a pass on 4a means the clause is what refuses it.
import { db, pool, projectsTable, tasksTable, runsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { claimSecuritySql } from "../../src/services/postCommitClaim.js";

const dialect = new PgDialect();

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${detail}`); }
};

const U = "u_security_1";
const iso = (ms: number) => new Date(Date.UTC(2026, 11, 11, 10, 0, 0) + ms).toISOString();
const STALE_BEFORE = (now: number) => iso(now - 5 * 60_000);

/** A blocked gate: a high finding, which is never scanned again. */
const BLOCKED_SCAN = {
  summary: "s",
  findings: [{ id: "aegis-001", severity: "high", owasp: "A03:Injection", filePath: "a.ts", title: "t", detail: "", remediation: "", plmTicketKey: "PAY-9" }],
  criticalCount: 0,
  highCount: 1,
  mediumCount: 0,
  lowCount: 0,
  gateDecision: "blocked",
  gateReason: "Blocked: 1 new high finding.",
  generatedAt: iso(0),
};
/** An approved scan with a ticketed medium finding: the one Scan again replaces. */
const DONE_SCAN = {
  ...BLOCKED_SCAN,
  findings: [{ ...BLOCKED_SCAN.findings[0], severity: "medium" }],
  highCount: 0,
  mediumCount: 1,
  gateDecision: "approved",
  gateReason: "Approved: 1 new finding, none critical or high.",
};

async function reset() {
  await db.delete(runsTable);
  await db.delete(tasksTable);
  await db.delete(projectsTable);
}

async function seed(over: Partial<typeof runsTable.$inferInsert> = {}) {
  const [proj] = await db.insert(projectsTable)
    .values({ userId: U, name: "P", plmProvider: "jira", plmProjectKey: `K${Math.floor(Math.random() * 1e6)}` }).returning();
  const [task] = await db.insert(tasksTable)
    .values({ userId: U, projectId: proj.id, externalId: "PAY-1", source: "jira", type: "task", title: "T" }).returning();
  const [run] = await db.insert(runsTable)
    .values({ userId: U, projectId: proj.id, workItemId: task.id, status: "succeeded", trigger: "manual", committedSuggestionId: 1, ...over })
    .returning();
  return run.id;
}

const rowsOf = (r: unknown) => (Array.isArray(r) ? r : ((r as { rows?: unknown[] }).rows ?? [])) as Array<Record<string, unknown>>;
const claim = async (id: number, at: number, again = false, user = U) =>
  rowsOf(await db.execute(claimSecuritySql(id, user, again, iso(at), STALE_BEFORE(at)))).length === 1;
const read = async (id: number) => (await db.select().from(runsTable).where(eq(runsTable.id, id)))[0];

async function race(over: Partial<typeof runsTable.$inferInsert>, sqlFor: (id: number, at: number) => ReturnType<typeof sql>) {
  const id = await seed(over);
  const a = await pool.connect();
  const b = await pool.connect();
  try {
    await a.query("BEGIN");
    const qa = dialect.sqlToQuery(sqlFor(id, 0));
    const ra = await a.query(qa.sql, qa.params as unknown[]);
    const qb = dialect.sqlToQuery(sqlFor(id, 1000));
    const pb = b.query(qb.sql, qb.params as unknown[]);
    await new Promise((r) => setTimeout(r, 300)); // B is now blocked on A's row lock
    await a.query("COMMIT");
    const rb = await pb;
    return [ra.rowCount, rb.rowCount];
  } finally {
    a.release();
    b.release();
  }
}

async function main() {
  await reset();

  // 1. A first scan: the claim wins once, sets the gate pending, keeps its time.
  {
    const id = await seed();
    check("1a first claim succeeds", await claim(id, 0));
    const r = await read(id);
    check(
      "1b status running, gate pending, claim time kept in security_scan",
      r.securityScanStatus === "running" && r.securityGate === "pending" && (r.securityScan as { claimedAt?: string } | null)?.claimedAt === iso(0),
      JSON.stringify([r.securityScanStatus, r.securityGate, r.securityScan]),
    );
    check("1c a fresh claim refuses a second", !(await claim(id, 60_000)));
    check("1d a fresh claim refuses a scan again too", !(await claim(id, 60_000, true)));
    check("1e a stale claim (over 5 minutes) is taken", await claim(id, 5 * 60_000 + 1));
    const other = await seed();
    check("1f another user cannot claim", !(await claim(other, 0, false, "someone_else")));
    const uncommitted = await seed({ committedSuggestionId: null });
    check("1g an uncommitted run cannot be claimed", !(await claim(uncommitted, 0)));
  }

  // 2. The race, and the planted regression.
  {
    const [ra, rb] = await race({}, (id, at) => claimSecuritySql(id, U, false, iso(at), STALE_BEFORE(at)));
    check("2a racing first scans: exactly one wins", ra === 1 && rb === 0, `got [${ra},${rb}]`);
    const [aa, ab] = await race(
      { securityScanStatus: "done", securityScan: DONE_SCAN as never, securityGate: "approved" },
      (id, at) => claimSecuritySql(id, U, true, iso(at), STALE_BEFORE(at)),
    );
    check("2b racing scans again: exactly one wins", aa === 1 && ab === 0, `got [${aa},${ab}]`);
    const unguarded = (id: number, at: number) =>
      sql`UPDATE runs SET security_scan_status = 'running', security_scan = jsonb_build_object('claimedAt', ${iso(at)}::text)
          WHERE id = ${id} AND user_id = ${U} RETURNING id`;
    const [ua, ub] = await race({}, unguarded);
    check("2c without the condition both win (the race can fail)", ua === 1 && ub === 1, `got [${ua},${ub}]`);
  }

  // 3. A finished scan: refused unless asked again; the previous result survives the claim.
  {
    const done = await seed({ securityScanStatus: "done", securityScan: DONE_SCAN as never, securityGate: "approved" });
    check("3a a done scan refuses a plain claim", !(await claim(done, 0)));
    const returned = rowsOf(await db.execute(claimSecuritySql(done, U, true, iso(0), STALE_BEFORE(0))));
    check("3b a scan again takes a done scan", returned.length === 1);
    const prev = returned[0]?.securityScan as { gateDecision?: string; claimedAt?: string; findings?: Array<{ plmTicketKey?: string }> } | undefined;
    check(
      "3c the claim returns the previous result with its tickets, plus the claim time",
      prev?.gateDecision === "approved" && prev?.claimedAt === iso(0) && prev?.findings?.[0]?.plmTicketKey === "PAY-9",
      JSON.stringify(prev),
    );
    const r = await read(done);
    check("3d the previous gate stands while the new scan runs", r.securityGate === "approved", String(r.securityGate));

    const overridden = await seed({ securityScanStatus: "done", securityScan: BLOCKED_SCAN as never, securityGate: "approved" });
    check("3e an overridden gate is never scanned again", !(await claim(overridden, 0, true)));

    const failed = await seed({ securityScanStatus: "failed" });
    check("3f a failed scan may be retried", await claim(failed, 0));
    const stuck = await seed({ securityScanStatus: "running" });
    check("3g a running row with no claim time (from before) is reclaimable", await claim(stuck, 0));
  }

  // 4. A blocked result is cleared only by the override, never by scanning again.
  {
    const blocked = await seed({ securityScanStatus: "done", securityScan: BLOCKED_SCAN as never, securityGate: "blocked" });
    check("4a a gate a high finding blocks is never scanned again", !(await claim(blocked, 0, true)));
    const r = await read(blocked);
    check("4b the refused row is untouched", r.securityScanStatus === "done" && r.securityGate === "blocked" && !(r.securityScan as { claimedAt?: string }).claimedAt);
    const critical = await seed({
      securityScanStatus: "done",
      securityGate: "blocked",
      securityScan: { ...BLOCKED_SCAN, findings: [{ ...BLOCKED_SCAN.findings[0], severity: "critical", origin: "existing" }] } as never,
    });
    check("4c a critical finding already in the file blocks a scan again too", !(await claim(critical, 0, true)));
    const coverage = await seed({
      securityScanStatus: "done",
      securityGate: "blocked",
      securityScan: { ...DONE_SCAN, gateDecision: "blocked", gateReason: "Blocked: 1 file could not be scanned.", unscannedFiles: ["b.ts"] } as never,
    });
    check("4d a gate blocked only because a file could not be scanned may be scanned again", await claim(coverage, 0, true));
    // The planted regression: the same claim with the finding clause removed takes the blocked row.
    const planted = await seed({ securityScanStatus: "done", securityScan: BLOCKED_SCAN as never, securityGate: "blocked" });
    const q = dialect.sqlToQuery(claimSecuritySql(planted, U, true, iso(0), STALE_BEFORE(0)));
    const unguarded = q.sql.replace(/OR jsonb_path_exists\([\s\S]*?\)\)\)/, "OR false))");
    check("4e the regression is planted (the clause was found and removed)", unguarded !== q.sql);
    const c = await pool.connect();
    try {
      const res = await c.query(unguarded, q.params as unknown[]);
      check("4f without the clause the blocked gate is taken (the check can fail)", res.rowCount === 1, String(res.rowCount));
    } finally {
      c.release();
    }
    const malformed = await seed({
      securityScanStatus: "done",
      securityGate: "blocked",
      securityScan: { ...BLOCKED_SCAN, findings: "not a list", unscannedFiles: ["b.ts"] } as never,
    });
    check("4g a stored scan whose findings are not a list does not raise", await claim(malformed, 0, true));
  }

  await reset();
  console.log(`\n${pass} passed, ${fail} failed`);
  await pool.end();
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await pool.end();
  process.exit(1);
});
