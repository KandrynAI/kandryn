import { Router, type IRouter } from "express";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod/v4";
import { db, knowledgeChunksTable, knowledgeSourcesTable } from "@workspace/db";
import { administersProject } from "../services/accessCore.js";
import { requireProjectAdmin } from "../services/settingsAccess.js";
import { projectAccess } from "../services/access.js";
import * as audit from "../services/auditService.js";
import {
  containsPrivateKey,
  parseDocument,
  DocumentParseError,
} from "../services/documentParser.js";
import {
  StorageNotConfiguredError,
  StorageOpError,
  storageErrorResponse,
  UPLOAD_URL_TTL_SECONDS,
  buildStoragePath,
  createSignedUploadUrl,
  deleteObject,
  downloadObject,
  isStorageConfigured,
  sha256,
} from "../services/knowledgeStorage.js";
import { FAILURE_COPY } from "../services/failureCopy.js";
import { neverReadContent, neverReadPath } from "../../../../shared/types/neverRead.js";

/**
 * Project knowledge documents (0041).
 *
 * Reference material, not authority: what a run retrieves from here is
 * background, and the work item's acceptance criteria govern. Nothing in this
 * file or its UI calls a document a rule.
 *
 * Access follows the rules already in projects.ts rather than inventing a
 * third: READING the list uses the same test as `GET /projects` (owner, or a
 * team member of a team-visible project), so a team sees what its runs are
 * using; WRITING is a project setting (TA-3): an admin of the project's own
 * workspace, or the creator of a project that is not shared.
 */

const router: IRouter = Router();

const ProjectParam = z.object({ id: z.coerce.number().int().positive() });
const SourceParams = z.object({
  id: z.coerce.number().int().positive(),
  sourceId: z.coerce.number().int().positive(),
});

const DOC_TYPES = ["architecture", "requirements", "design", "other"] as const;
const ALLOWED_EXTENSIONS = ["md", "txt", "csv", "pdf", "docx"] as const;
const MAX_SIZE_BYTES = 15 * 1024 * 1024;
const MAX_SOURCES_PER_PROJECT = 25;
/** A source that never completed is shown as failed after this long. */
const STALE_AFTER_MS = 30 * 60 * 1000;

const UploadRequest = z.object({
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(255),
  sizeBytes: z.number().int().positive(),
  docType: z.enum(DOC_TYPES),
  title: z.string().min(1).max(200).optional(),
  /**
   * Replace an existing document. The new source is created and indexed
   * normally; the old one is removed only once the new one reaches `ready`,
   * so a failed replacement leaves the original exactly as it was.
   */
  replaceSourceId: z.number().int().positive().optional(),
});

const CompleteRequest = z.object({
  replaceSourceId: z.number().int().positive().optional(),
});

const UpdateRequest = z
  .object({
    title: z.string().min(1).max(200).optional(),
    docType: z.enum(DOC_TYPES).optional(),
  })
  .refine((b) => b.title !== undefined || b.docType !== undefined, {
    message: "Provide a title or a document type.",
  });


// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------


/** A source's effective status, with a never-completed upload read as failed. */
function effectiveStatus(row: typeof knowledgeSourcesTable.$inferSelect): {
  status: string;
  error: string | null;
} {
  if (row.status === "pending" || row.status === "parsing") {
    if (Date.now() - row.createdAt.getTime() > STALE_AFTER_MS) {
      return { status: "failed", error: "The upload did not finish. Try again." };
    }
  }
  return { status: row.status, error: row.error };
}

// ---------------------------------------------------------------------------
// GET /projects/:id/knowledge — the list (never chunk text)
// ---------------------------------------------------------------------------

router.get("/projects/:id/knowledge", async (req, res): Promise<void> => {
  const params = ProjectParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid project id" });
    return;
  }
  // The shared check (TA-1). The write routes below keep their own rule.
  const access = await projectAccess(req.userId, params.data.id);
  if (!access) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  const project = access.project;

  const rows = await db
    .select()
    .from(knowledgeSourcesTable)
    .where(
      and(
        eq(knowledgeSourcesTable.userId, project.userId),
        eq(knowledgeSourcesTable.projectId, project.id),
      ),
    )
    .orderBy(knowledgeSourcesTable.createdAt);

  res.json({
    storageConfigured: isStorageConfigured(),
    canUpload: administersProject(access),
    sources: rows.map((r) => ({
      id: r.id,
      title: r.title,
      docType: r.docType,
      fileName: r.fileName,
      sizeBytes: r.sizeBytes,
      chunkCount: r.chunkCount,
      createdAt: r.createdAt,
      ...effectiveStatus(r),
    })),
  });
});

// ---------------------------------------------------------------------------
// POST /projects/:id/knowledge/uploads — mint a signed URL
// ---------------------------------------------------------------------------

router.post("/projects/:id/knowledge/uploads", async (req, res): Promise<void> => {
  const params = ProjectParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid project id" });
    return;
  }
  const parsed = UploadRequest.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid upload request", details: z.treeifyError(parsed.error) });
    return;
  }
  // Order matters: access first, then what the request says about the file,
  // and only then whether this deploy can store it. A 503 ahead of the access
  // check would tell a caller who cannot see the project that its storage is
  // unconfigured, and a 503 ahead of validation would hide a bad file behind
  // a capability message.
  // Project documents are a project setting: an admin's (TA-3).
  const access = await requireProjectAdmin(req.userId, res, params.data.id);
  if (!access) return;
  const project = access.project;

  const { fileName, mimeType, sizeBytes, docType, title, replaceSourceId } = parsed.data;
  // Never-read kinds (M-0) are refused by name first, with their own words.
  if (neverReadPath(fileName)) {
    res.status(400).json({ error: FAILURE_COPY.knowledge_never_read.sentence, code: "knowledge_never_read" });
    return;
  }
  const ext = (fileName.split(".").pop() ?? "").toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(ext as (typeof ALLOWED_EXTENSIONS)[number])) {
    res.status(400).json({ error: "Upload a .md, .txt, .csv, .pdf or .docx file." });
    return;
  }
  if (sizeBytes > MAX_SIZE_BYTES) {
    res.status(400).json({ error: "That file is larger than 15 MB." });
    return;
  }

  // A replace must name a source of THIS user and project, and inherits the
  // old title and type unless the caller sent new ones.
  let replacing: typeof knowledgeSourcesTable.$inferSelect | undefined;
  if (replaceSourceId != null) {
    [replacing] = await db
      .select()
      .from(knowledgeSourcesTable)
      .where(
        and(
          eq(knowledgeSourcesTable.id, replaceSourceId),
          eq(knowledgeSourcesTable.userId, project.userId),
          eq(knowledgeSourcesTable.projectId, project.id),
        ),
      );
    if (!replacing) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
  }

  const existing = await db
    .select({ id: knowledgeSourcesTable.id })
    .from(knowledgeSourcesTable)
    .where(
      and(
        eq(knowledgeSourcesTable.userId, project.userId),
        eq(knowledgeSourcesTable.projectId, project.id),
      ),
    );
  // A replace does not consume a second slot: the old row goes the moment the
  // new one is ready, so counting both would refuse a replace at the cap.
  if (!replacing && existing.length >= MAX_SOURCES_PER_PROJECT) {
    res.status(400).json({ error: `A project can hold ${MAX_SOURCES_PER_PROJECT} documents. Remove one first.` });
    return;
  }

  if (!isStorageConfigured()) {
    res.status(503).json({ error: "Document storage is not configured." });
    return;
  }

  // The signed URL comes FIRST and the row second, so a storage failure
  // leaves nothing behind to clean up or to block the next attempt.
  // Keyed by project, never by a person: the path travels to the browser
  // inside the signed URL (TA-8). Older documents keep the paths they have.
  const storagePath = buildStoragePath("project", project.id, fileName);
  let uploadUrl: string;
  try {
    uploadUrl = await createSignedUploadUrl(storagePath);
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) {
      res.status(503).json({ code: "STORAGE_NOT_CONFIGURED", error: err.message });
      return;
    }
    if (err instanceof StorageOpError) {
      const { status, body } = storageErrorResponse(err);
      res.status(status).json(body);
      return;
    }
    throw err;
  }

  let source: typeof knowledgeSourcesTable.$inferSelect;
  try {
    [source] = await db
      .insert(knowledgeSourcesTable)
      .values({
        userId: project.userId,
        projectId: project.id,
        docType,
        title: title?.trim() || replacing?.title || fileName,
        fileName,
        mimeType,
        sizeBytes,
        storagePath,
        status: "pending",
      })
      .returning();
  } catch (err) {
    // Nothing is half-done: bin the object we just minted a URL for.
    await deleteObject(storagePath);
    throw err;
  }

  res.status(201).json({ sourceId: source.id, uploadUrl, expiresIn: UPLOAD_URL_TTL_SECONDS });
});

// ---------------------------------------------------------------------------
// POST /projects/:id/knowledge/uploads/:sourceId/complete — verify, parse, index
// ---------------------------------------------------------------------------

/**
 * Claim an upload for completing: one conditional UPDATE from `pending` to
 * `parsing`, true for exactly one caller. Exported so the claim can be raced
 * directly (scripts/knowledge-verify/complete.ts); two HTTP calls serialize on
 * the pool and would pass with the condition removed.
 */
export async function claimUpload(sourceId: number): Promise<boolean> {
  const claimed = await db
    .update(knowledgeSourcesTable)
    .set({ status: "parsing", error: null })
    .where(and(eq(knowledgeSourcesTable.id, sourceId), eq(knowledgeSourcesTable.status, "pending")))
    .returning({ id: knowledgeSourcesTable.id });
  return claimed.length === 1;
}

router.post("/projects/:id/knowledge/uploads/:sourceId/complete", async (req, res): Promise<void> => {
  const params = SourceParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  // Project documents are a project setting: an admin's (TA-3).
  const access = await requireProjectAdmin(req.userId, res, params.data.id);
  if (!access) return;
  const project = access.project;
  const [source] = await db
    .select()
    .from(knowledgeSourcesTable)
    .where(
      and(
        eq(knowledgeSourcesTable.id, params.data.sourceId),
        eq(knowledgeSourcesTable.userId, project.userId),
        eq(knowledgeSourcesTable.projectId, project.id),
      ),
    );
  if (!source) {
    res.status(404).json({ error: "Document not found" });
    return;
  }

  // Completing is done once. A document already ready, being completed, or
  // failed is answered as it stands and nothing is changed: a double click, a
  // retry after a lost response and two tabs all land here. Before this, a
  // second complete re-parsed a ready document, hit the unique key on its own
  // chunks, took that for a duplicate and deleted the document it was checking.
  const answerAsItStands = (row: typeof knowledgeSourcesTable.$inferSelect | undefined): void => {
    if (!row) {
      res.status(404).json({ error: "Document not found" });
    } else if (row.status === "ready") {
      res.json({ id: row.id, status: "ready", chunkCount: row.chunkCount, error: row.error });
    } else if (row.status === "failed") {
      res.status(400).json({ error: row.error ?? "That document could not be processed." });
    } else {
      res.status(202).json({ id: row.id, status: row.status });
    }
  };
  if (source.status !== "pending") {
    answerAsItStands(source);
    return;
  }

  // The document this one replaces, if any. Resolved before any work so a
  // bad id is refused rather than discovered after indexing; scoped to this
  // user and project like every other read here.
  const replaceParsed = CompleteRequest.safeParse(req.body ?? {});
  if (!replaceParsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  let replacing: typeof knowledgeSourcesTable.$inferSelect | undefined;
  if (replaceParsed.data.replaceSourceId != null && replaceParsed.data.replaceSourceId !== source.id) {
    [replacing] = await db
      .select()
      .from(knowledgeSourcesTable)
      .where(
        and(
          eq(knowledgeSourcesTable.id, replaceParsed.data.replaceSourceId),
          eq(knowledgeSourcesTable.userId, project.userId),
          eq(knowledgeSourcesTable.projectId, project.id),
        ),
      );
    if (!replacing) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
  }

  /** Mark the source failed, bin the object, and answer. Never leaks text. */
  const fail = async (status: number, message: string): Promise<void> => {
    await db
      .update(knowledgeSourcesTable)
      .set({ status: "failed", error: message, chunkCount: 0 })
      .where(eq(knowledgeSourcesTable.id, source.id));
    await db.delete(knowledgeChunksTable).where(eq(knowledgeChunksTable.sourceId, source.id));
    await deleteObject(source.storagePath);
    res.status(status).json({ error: message });
  };

  // The claim: of two calls at once exactly one does the work and the other
  // is answered with the document as it stands.
  if (!(await claimUpload(source.id))) {
    const [now] = await db.select().from(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, source.id));
    answerAsItStands(now);
    return;
  }
  /** Hand the claim back, for a failure that is not this document's fault. */
  const release = () =>
    db
      .update(knowledgeSourcesTable)
      .set({ status: "pending" })
      .where(and(eq(knowledgeSourcesTable.id, source.id), eq(knowledgeSourcesTable.status, "parsing")));

  let bytes: Buffer;
  try {
    bytes = await downloadObject(source.storagePath);
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) {
      await release();
      res.status(503).json({ code: "STORAGE_NOT_CONFIGURED", error: err.message });
      return;
    }
    if (err instanceof StorageOpError && err.kind !== "other") {
      // A misconfigured bucket is not this document's fault — hand the claim
      // back so a retry works once the deploy is fixed.
      await release();
      const { status, body } = storageErrorResponse(err);
      res.status(status).json(body);
      return;
    }
    await fail(400, "The uploaded file could not be read. Try uploading it again.");
    return;
  }

  if (bytes.length > MAX_SIZE_BYTES) {
    await fail(400, "That file is larger than 15 MB.");
    return;
  }

  // The secret check runs on the raw bytes too, so an armoured key inside a
  // container we cannot parse is still refused.
  if (containsPrivateKey(bytes.toString("latin1"))) {
    await fail(
      400,
      "That document appears to contain a private key. It was not stored. Remove the credential and upload it again.",
    );
    return;
  }

  // A document whose first lines are a global export or a health message is
  // refused whatever its name (M-0); the parser repeats this on the text it
  // extracts, for a docx or pdf whose raw bytes do not show it.
  if (neverReadContent(bytes.toString("latin1"))) {
    await fail(400, FAILURE_COPY.knowledge_never_read.sentence);
    return;
  }

  let result;
  try {
    result = await parseDocument(bytes, source.fileName);
  } catch (err) {
    if (err instanceof DocumentParseError) {
      await fail(400, err.message);
      return;
    }
    // An unexpected failure must not leave a half-indexed document behind.
    req.log.warn({ sourceId: source.id }, "Knowledge document parsing failed unexpectedly");
    await fail(500, "That document could not be processed.");
    return;
  }

  const hash = sha256(bytes);
  try {
    await db.transaction(async (tx) => {
      await tx
        .update(knowledgeSourcesTable)
        .set({
          status: "ready",
          error: result.warning,
          contentHash: hash,
          chunkCount: result.chunks.length,
          parsedAt: new Date(),
        })
        .where(eq(knowledgeSourcesTable.id, source.id));
      await tx.insert(knowledgeChunksTable).values(
        result.chunks.map((c) => ({
          sourceId: source.id,
          userId: project.userId,
          projectId: project.id,
          seq: c.seq,
          heading: c.heading,
          page: c.page,
          text: c.text,
        })),
      );
    });
  } catch (err) {
    // Drizzle wraps the driver error, so the SQLSTATE is on err.cause.
    const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (code === "23505") {
      // A duplicate is a DIFFERENT document with the same bytes. The one being
      // completed is never its own duplicate, and is never deleted for it.
      const [dup] = await db
        .select({ id: knowledgeSourcesTable.id, title: knowledgeSourcesTable.title })
        .from(knowledgeSourcesTable)
        .where(
          and(
            eq(knowledgeSourcesTable.projectId, project.id),
            eq(knowledgeSourcesTable.contentHash, hash),
            ne(knowledgeSourcesTable.id, source.id),
          ),
        );
      if (!dup) throw err;
      await db.delete(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, source.id));
      await deleteObject(source.storagePath);
      res.status(409).json({
        error: "That document is already in this project.",
        existingSourceId: dup?.id,
        existingTitle: dup?.title,
      });
      return;
    }
    throw err;
  }

  // The new document is ready, so now — and only now — the one it replaces
  // can go. Up to this point a failure left the original untouched.
  if (replacing) {
    await deleteObject(replacing.storagePath);
    await db.delete(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, replacing.id));
    audit.log({
      userId: req.userId,
      teamId: project.teamId ?? null,
      action: "knowledge.source_replaced",
      entityType: "knowledge_source",
      entityId: source.id,
      metadata: { oldSourceId: replacing.id, newSourceId: source.id },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
  }

  // Fire-and-forget, and metadata only — never a word of the document.
  audit.log({
    userId: req.userId,
    teamId: project.teamId ?? null,
    action: "knowledge.source_added",
    entityType: "knowledge_source",
    entityId: source.id,
    metadata: {
      sourceId: source.id,
      docType: source.docType,
      fileName: source.fileName,
      sizeBytes: source.sizeBytes,
    },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });

  res.json({
    id: source.id,
    status: "ready",
    chunkCount: result.chunks.length,
    error: result.warning,
  });
});

// ---------------------------------------------------------------------------
// PATCH /projects/:id/knowledge/:sourceId — title and type only
// ---------------------------------------------------------------------------

router.patch("/projects/:id/knowledge/:sourceId", async (req, res): Promise<void> => {
  const params = SourceParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const parsed = UpdateRequest.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide a title (1–200 characters) or a document type.", details: z.treeifyError(parsed.error) });
    return;
  }
  // Project documents are a project setting: an admin's (TA-3).
  const access = await requireProjectAdmin(req.userId, res, params.data.id);
  if (!access) return;
  const project = access.project;

  const { title, docType } = parsed.data;
  const changed: string[] = [];
  const set: Partial<typeof knowledgeSourcesTable.$inferInsert> = {};
  if (title !== undefined) {
    set.title = title.trim();
    changed.push("title");
  }
  if (docType !== undefined) {
    set.docType = docType;
    changed.push("docType");
  }

  const [updated] = await db
    .update(knowledgeSourcesTable)
    .set(set)
    .where(
      and(
        eq(knowledgeSourcesTable.id, params.data.sourceId),
        eq(knowledgeSourcesTable.userId, project.userId),
        eq(knowledgeSourcesTable.projectId, project.id),
      ),
    )
    .returning();
  if (!updated) {
    res.status(404).json({ error: "Document not found" });
    return;
  }

  audit.log({
    userId: req.userId,
    teamId: project.teamId ?? null,
    action: "knowledge.source_updated",
    entityType: "knowledge_source",
    entityId: updated.id,
    metadata: { sourceId: updated.id, changed },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });

  res.json({
    id: updated.id,
    title: updated.title,
    docType: updated.docType,
    fileName: updated.fileName,
    sizeBytes: updated.sizeBytes,
    chunkCount: updated.chunkCount,
    createdAt: updated.createdAt,
    ...effectiveStatus(updated),
  });
});

// ---------------------------------------------------------------------------
// DELETE /projects/:id/knowledge/:sourceId
// ---------------------------------------------------------------------------

router.delete("/projects/:id/knowledge/:sourceId", async (req, res): Promise<void> => {
  const params = SourceParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  // Project documents are a project setting: an admin's (TA-3).
  const access = await requireProjectAdmin(req.userId, res, params.data.id);
  if (!access) return;
  const project = access.project;
  const [source] = await db
    .select()
    .from(knowledgeSourcesTable)
    .where(
      and(
        eq(knowledgeSourcesTable.id, params.data.sourceId),
        eq(knowledgeSourcesTable.userId, project.userId),
        eq(knowledgeSourcesTable.projectId, project.id),
      ),
    );
  if (!source) {
    res.status(404).json({ error: "Document not found" });
    return;
  }

  await deleteObject(source.storagePath);
  // Chunks go by cascade.
  await db.delete(knowledgeSourcesTable).where(eq(knowledgeSourcesTable.id, source.id));

  audit.log({
    userId: req.userId,
    teamId: project.teamId ?? null,
    action: "knowledge.source_deleted",
    entityType: "knowledge_source",
    entityId: source.id,
    metadata: {
      sourceId: source.id,
      docType: source.docType,
      fileName: source.fileName,
      sizeBytes: source.sizeBytes,
    },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });

  res.status(204).end();
});

export default router;
