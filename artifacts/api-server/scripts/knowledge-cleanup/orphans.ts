/**
 * Remove project documents left behind by deleted projects (TA-8, item f).
 * Run by hand. See src/services/knowledgeOrphans.ts for the rules.
 *
 *   Dry run (counts only, changes nothing):
 *     DATABASE_URL=... pnpm exec tsx scripts/knowledge-cleanup/orphans.ts --dry-run
 *
 *   Real run (needs the storage settings the app uses):
 *     DATABASE_URL=... SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *       [KNOWLEDGE_BUCKET=...] pnpm exec tsx scripts/knowledge-cleanup/orphans.ts
 *
 * Prints counts and document ids only: never a file name, a path, a title or
 * any document text. Safe to run again.
 */
import { pool } from "@workspace/db";
import { countOrphanedDocuments, removeOrphanedDocuments } from "../../src/services/knowledgeOrphans.js";
import { isStorageConfigured, removeObjectStrict } from "../../src/services/knowledgeStorage.js";

async function main(): Promise<number> {
  const dryRun = process.argv.includes("--dry-run");
  if (dryRun) {
    const found = await countOrphanedDocuments();
    process.stdout.write(
      `Dry run. Left-behind documents: ${found.documents} (${found.bytes} bytes, ${found.chunks} indexed passages). Nothing was changed.\n`,
    );
    return 0;
  }
  if (!isStorageConfigured()) {
    process.stdout.write("Storage is not configured (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY). Nothing was changed.\n");
    return 1;
  }
  const result = await removeOrphanedDocuments({
    dryRun: false,
    removeFile: removeObjectStrict,
    onFailure: (id) => process.stdout.write(`Could not remove the file for document ${id}; its record was kept.\n`),
  });
  process.stdout.write(
    `Left-behind documents found: ${result.found.documents}. Removed: ${result.removed}. Kept after a storage failure: ${result.failed}.\n`,
  );
  return result.failed > 0 ? 2 : 0;
}

main()
  .then(async (code) => {
    await pool.end();
    process.exit(code);
  })
  .catch(async (err: unknown) => {
    process.stdout.write(`The clean-up stopped: ${err instanceof Error ? err.name : "error"}. Nothing further was changed.\n`);
    await pool.end().catch(() => {});
    process.exit(1);
  });
