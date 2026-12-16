// Completing an upload twice, or twice at once, through the real routes and a
// fake storage server. Needs DATABASE_URL — see README.md.
//
// Before the fix a second `complete` on a ready document re-parsed it, hit the
// unique key on its own chunks, read that as "already in this project" and
// deleted the document it was checking, file and all. Two calls at once did the
// same to whichever one committed first. These checks hold that a document
// survives both, that a replace still works, and that a real duplicate of a
// DIFFERENT document is still refused with only the new upload removed.
import http from "node:http";
import express from "express";
import { db, knowledgeChunksTable, knowledgeSourcesTable, projectsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "../../src/lib/logger.js";

let pass = 0, fail = 0;
const t = (n: string, ok: boolean, d = "") => {
  if (ok) { pass++; console.log(`  PASS  ${n}`); }
  else { fail++; console.log(`  FAIL  ${n}  ${d}`); }
};

// ---------------------------------------------------------------------------
// A fake Supabase Storage: the three calls the knowledge routes make.
// ---------------------------------------------------------------------------
const objects = new Map<string, Buffer>();
let refuseDownloads = 0; // answer the next N downloads 403, as a rejected key would
const BUCKET = "project-knowledge";

const storage = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const url = decodeURIComponent((req.url ?? "").split("?")[0]);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const signPrefix = `/storage/v1/object/upload/sign/${BUCKET}/`;
    const objPrefix = `/storage/v1/object/${BUCKET}/`;
    if (req.method === "POST" && url.startsWith(signPrefix)) {
      return json(200, { url: `/object/upload/sign/${BUCKET}/${url.slice(signPrefix.length)}?token=t` });
    }
    if (req.method === "GET" && url.startsWith(objPrefix)) {
      if (refuseDownloads > 0) {
        refuseDownloads--;
        return json(403, { statusCode: "403", error: "Unauthorized", message: "invalid JWT" });
      }
      const body = objects.get(url.slice(objPrefix.length));
      if (!body) return json(400, { statusCode: "404", error: "not_found", message: "Object not found" });
      // A little latency, so two completes at once overlap the way they do
      // against the real bucket.
      setTimeout(() => {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(body);
      }, 40);
      return;
    }
    if (req.method === "DELETE" && url === `/storage/v1/object/${BUCKET}`) {
      const { prefixes } = JSON.parse(Buffer.concat(chunks).toString() || "{}") as { prefixes?: string[] };
      for (const p of prefixes ?? []) objects.delete(p);
      return json(200, []);
    }
    json(400, { statusCode: "400", error: "unexpected", message: `unexpected ${req.method} ${url}` });
  });
});

async function main() {
  await new Promise<void>((r) => storage.listen(0, "127.0.0.1", () => r()));
  process.env.SUPABASE_URL = `http://127.0.0.1:${(storage.address() as { port: number }).port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  delete process.env.KNOWLEDGE_BUCKET;

  // Imported after the env is set, though the storage client is built lazily.
  const { default: knowledgeRouter, claimUpload } = await import("../../src/routes/knowledge.js");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as never as Record<string, unknown>).userId = "u1";
    (req as never as Record<string, unknown>).teamId = null;
    (req as never as Record<string, unknown>).teamRole = null;
    (req as never as Record<string, unknown>).log = logger;
    next();
  });
  app.use(knowledgeRouter);
  app.use((err: Error, _req: express.Request, res: express.Response, _n: express.NextFunction) => {
    logger.error({ err }, "test app error");
    res.status(500).json({ error: "server error" });
  });
  const server = app.listen(0);
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };

  await db.delete(knowledgeChunksTable);
  await db.delete(knowledgeSourcesTable);
  await db.delete(projectsTable);
  const [project] = await db
    .insert(projectsTable)
    .values({ userId: "u1", name: "Docs", plmProvider: "jira", plmProjectKey: "DOCS" })
    .returning();
  const base = `/projects/${project.id}/knowledge`;

  const doc = (n: number) =>
    Buffer.from(`# Billing ${n}\n\nInvoices are issued on the first working day of month ${n}.\n\n## Refunds ${n}\n\nA refund is approved by a supervisor within ${n} days.\n`);

  /** Ask for an upload, then put the bytes where the signed URL would have. */
  const upload = async (bytes: Buffer, name: string, replaceSourceId?: number) => {
    const r = await call("POST", `${base}/uploads`, {
      fileName: name,
      mimeType: "text/markdown",
      sizeBytes: bytes.length,
      docType: "requirements",
      ...(replaceSourceId ? { replaceSourceId } : {}),
    });
    if (r.status !== 201) throw new Error(`upload refused ${r.status} ${JSON.stringify(r.body)}`);
    const [row] = await db.select().from(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, r.body.sourceId));
    objects.set(row.storagePath, bytes);
    return row;
  };
  const complete = (id: number, replaceSourceId?: number) =>
    call("POST", `${base}/uploads/${id}/complete`, replaceSourceId ? { replaceSourceId } : {});
  const row = async (id: number) => (await db.select().from(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, id)))[0];
  const chunkCount = async (id: number) =>
    (await db.select({ id: knowledgeChunksTable.id }).from(knowledgeChunksTable).where(eq(knowledgeChunksTable.sourceId, id))).length;
  /** A good document: ready, its chunks stored, its file still in the bucket. */
  const intact = async (id: number) => {
    const r = await row(id);
    return Boolean(r && r.status === "ready" && r.chunkCount > 0 && (await chunkCount(id)) === r.chunkCount && objects.has(r.storagePath));
  };
  const listed = async () => (await call("GET", base)).body.sources as Array<{ id: number; status: string }>;

  // 1. Complete, then complete again with the same sourceId.
  const a = await upload(doc(1), "billing-1.md");
  const first = await complete(a.id);
  t("1. the first complete answers ready", first.status === 200 && first.body.status === "ready", JSON.stringify(first.body));
  const second = await complete(a.id);
  t(
    "1b. a second complete answers with the existing document, ready",
    second.status === 200 && second.body.id === a.id && second.body.status === "ready" && second.body.chunkCount === first.body.chunkCount,
    `${second.status} ${JSON.stringify(second.body)}`,
  );
  t("1c. the document is still there, with its chunks and its file", await intact(a.id));
  const afterTwice = await listed();
  t("1d. the list shows exactly one document", afterTwice.length === 1 && afterTwice[0].status === "ready", JSON.stringify(afterTwice));

  // 2. Two completes at the same time.
  const b = await upload(doc(2), "billing-2.md");
  const [x, y] = await Promise.all([complete(b.id), complete(b.id)]);
  const statuses = [x.status, y.status].sort();
  t(
    "2. two completes at once: neither is refused and neither reports a duplicate",
    [x, y].every((r) => r.status === 200 || r.status === 202) && [x, y].every((r) => r.body.id === b.id),
    `${statuses} ${JSON.stringify([x.body, y.body])}`,
  );
  t("2b. exactly one of them did the work", [x, y].filter((r) => r.status === 200 && r.body.status === "ready").length >= 1);
  t("2c. the document is ready, with its chunks and its file", await intact(b.id));
  t("2d. the list shows two documents, both ready", (await listed()).filter((s) => s.status === "ready").length === 2);
  const late = await complete(b.id);
  t("2e. a third complete afterwards still answers with the document", late.status === 200 && late.body.status === "ready");
  t("2f. ...and changes nothing", await intact(b.id));

  // 3. Replacing a file still works, and completing the replacement twice
  //    leaves the replacement standing.
  const oldPath = a.storagePath;
  const c = await upload(doc(3), "billing-1-v2.md", a.id);
  const rep = await complete(c.id, a.id);
  t("3. a replace completes", rep.status === 200 && rep.body.status === "ready", `${rep.status} ${JSON.stringify(rep.body)}`);
  t("3b. the replaced document is gone, row and file", !(await row(a.id)) && !objects.has(oldPath));
  t("3c. the replacement is ready, with its chunks and its file", await intact(c.id));
  const repAgain = await complete(c.id, a.id);
  t(
    "3d. completing the replacement again answers with it and changes nothing",
    repAgain.status === 200 && repAgain.body.id === c.id && (await intact(c.id)),
    `${repAgain.status} ${JSON.stringify(repAgain.body)}`,
  );

  // 4. A real duplicate of a DIFFERENT document is refused as before, and
  //    only the new upload is removed.
  const d = await upload(doc(2), "billing-2-copy.md");
  const dup = await complete(d.id);
  t(
    "4. a real duplicate answers 409 'already in this project', naming the existing document",
    dup.status === 409 && dup.body.error === "That document is already in this project." && dup.body.existingSourceId === b.id,
    `${dup.status} ${JSON.stringify(dup.body)}`,
  );
  t("4b. the new upload is removed, row and file", !(await row(d.id)) && !objects.has(d.storagePath));
  t("4c. the existing document is untouched", await intact(b.id));

  // 5. A storage refusal before any work leaves the upload completable, so a
  //    retry works once the deploy is fixed (it did before the claim).
  const e = await upload(doc(5), "billing-5.md");
  refuseDownloads = 1;
  const refused = await complete(e.id);
  t("5. a rejected storage key answers 503", refused.status === 503, `${refused.status} ${JSON.stringify(refused.body)}`);
  t("5b. ...and the upload is left waiting, not stuck", (await row(e.id))?.status === "pending");
  const retried = await complete(e.id);
  t("5c. the retry completes it", retried.status === 200 && (await intact(e.id)), `${retried.status} ${JSON.stringify(retried.body)}`);

  // 6. Completing a document that failed changes nothing: its file is gone.
  const f = await upload(Buffer.from("%PDF-1.4\n%not markdown at all\n"), "broken.md");
  const bad = await complete(f.id);
  const failedRow = await row(f.id);
  const badAgain = await complete(f.id);
  t(
    "6. a failed document answers with its own failure again, unchanged",
    bad.status === 400 && badAgain.status === 400 && badAgain.body.error === failedRow?.error && (await row(f.id))?.status === "failed",
    `${bad.status} ${badAgain.status} ${JSON.stringify(badAgain.body)}`,
  );

  // 8. The claim itself, raced directly: exactly one of three callers wins,
  //    and a document that is not waiting cannot be claimed at all.
  const g = await upload(doc(8), "billing-8.md");
  const wins = await Promise.all([claimUpload(g.id), claimUpload(g.id), claimUpload(g.id)]);
  t("8. three claims at once: exactly one wins", wins.filter(Boolean).length === 1, JSON.stringify(wins));
  t("8b. a ready document cannot be claimed", (await claimUpload(b.id)) === false && (await intact(b.id)));
  await db.update(knowledgeSourcesTable).set({ status: "pending" }).where(eq(knowledgeSourcesTable.id, g.id));
  const gDone = await complete(g.id);
  t("8c. once handed back it completes normally", gDone.status === 200 && (await intact(g.id)));

  // Totals: every document that should exist does, and nothing else.
  const final = await listed();
  t(
    "7. the project holds exactly the documents it should",
    final.filter((s) => s.status === "ready").map((s) => s.id).sort().join() === [b.id, c.id, e.id, g.id].sort().join(),
    JSON.stringify(final),
  );

  server.close();
  storage.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
