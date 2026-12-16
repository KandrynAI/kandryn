import { test } from "node:test";
import assert from "node:assert/strict";
import type { SuggestionFileRow } from "@workspace/db";

// previewService imports @workspace/db, which throws at load without a
// DATABASE_URL. Every test here injects its own writer and loader, so the pool
// is never touched and node-postgres never connects (the pattern
// runEvents.test.ts and planningService.test.ts use).
process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/test";

const { buildPreviewRecord, previewSuggestions } = await import("./previewService.js");
type PreviewRecord = Awaited<ReturnType<typeof import("./previewService.js").buildPreviewRecord>>;

/**
 * The change-preview step (PV-1).
 *
 * The database half is injected (`write`, `loadFiles`, `canUse`), the same
 * shape `runEvents` uses for its writer, so this runs with no DATABASE_URL.
 * What is being pinned is that the step NEVER rejects and never reports
 * success it did not have: a run must be able to succeed with the preview
 * entirely broken.
 */

const row = (over: Partial<SuggestionFileRow> = {}): SuggestionFileRow =>
  ({
    id: 1,
    suggestionId: 1,
    seq: 0,
    op: "edit",
    filePath: "src/services/claimService.ts",
    content: "export function pay() {}",
    hunks: null,
    sourceBlobSha: null,
    diff: null,
    resolved: true,
    applyStatus: "pending",
    applyError: null,
    linesAdded: 1,
    linesRemoved: 0,
    createdAt: new Date(),
    ...over,
  }) as SuggestionFileRow;

const collect = () => {
  const written: Array<{ id: number; record: PreviewRecord }> = [];
  return {
    written,
    write: async (id: number, record: PreviewRecord) => {
      written.push({ id, record });
    },
  };
};

// ---------------------------------------------------------------------------
// buildPreviewRecord — the pure half
// ---------------------------------------------------------------------------

test("a recognised change set is ready, versioned and timestamped", () => {
  const rec = buildPreviewRecord(
    [{ filePath: "src/a.ts", op: "edit", content: "export const a = 1;" }],
    null,
    "2026-12-09T10:00:00.000Z",
  );
  assert.equal(rec.status, "ready");
  assert.equal(rec.preview.version, 1);
  assert.equal(rec.preview.generatedAt, "2026-12-09T10:00:00.000Z");
  assert.deepEqual(rec.preview.kinds.map((k) => k.kind), ["behavior"]);
  assert.equal(rec.preview.failure, undefined);
});

test("nothing recognised is not_applicable, and still records why", () => {
  const rec = buildPreviewRecord(
    [
      { filePath: "README.md", op: "edit", content: "# hi" },
      { filePath: "weird.thing", op: "edit", content: "x" },
    ],
    null,
    "t",
  );
  assert.equal(rec.status, "not_applicable");
  assert.deepEqual(rec.preview.kinds, []);
  assert.deepEqual(rec.preview.ignored, [{ path: "README.md", reason: "documentation" }]);
  assert.deepEqual(rec.preview.unclassified, ["weird.thing"]);
});

test("an empty change set is not_applicable, not an error", () => {
  const rec = buildPreviewRecord([], null, "t");
  assert.equal(rec.status, "not_applicable");
  assert.equal(rec.preview.failure, undefined);
});

test("a classifier that throws gives failed with a FIXED sentence", () => {
  const boom = () => {
    throw new Error("secret-internal-detail at /home/user/x.ts:12");
  };
  const rec = buildPreviewRecord([{ filePath: "src/a.ts", op: "edit", content: "x" }], null, "t", boom as never);
  assert.equal(rec.status, "failed");
  assert.equal(rec.preview.failure?.code, "classifier_error");
  assert.equal(
    rec.preview.failure?.message,
    "The change preview could not be prepared for this suggestion.",
  );
  // The thrown text never reaches the stored record.
  assert.ok(!JSON.stringify(rec).includes("secret-internal-detail"));
  assert.ok(!JSON.stringify(rec).includes("/home/user/x.ts"));
});

test("no stored record carries file content", () => {
  const rec = buildPreviewRecord(
    [{ filePath: "src/a.ts", op: "edit", content: "const MARKER = 'do-not-store-me';" }],
    null,
    "t",
  );
  assert.ok(!JSON.stringify(rec).includes("do-not-store-me"));
});

test("every kind carries a null detail, which later PRs fill", () => {
  const rec = buildPreviewRecord(
    [{ filePath: "db/migrations/1.sql", op: "edit", content: "create table t(id int);" }],
    null,
    "t",
  );
  for (const k of rec.preview.kinds) assert.equal(k.detail, null);
});

// ---------------------------------------------------------------------------
// previewSuggestions — the db half, with the database injected out
// ---------------------------------------------------------------------------

test("writes one record per suggestion", async () => {
  const sink = collect();
  const n = await previewSuggestions([7, 8], "user_1", null, {
    write: sink.write,
    loadFiles: async () => ({ 7: [row()], 8: [row({ filePath: "src/index.css", content: ":root{}" })] }),
  });
  assert.equal(n, 2);
  assert.deepEqual(sink.written.map((w) => w.id), [7, 8]);
  assert.equal(sink.written[0].record.status, "ready");
  assert.deepEqual(sink.written[0].record.preview.kinds.map((k) => k.kind), ["behavior"]);
  assert.deepEqual(sink.written[1].record.preview.kinds.map((k) => k.kind), ["ui"]);
});

test("writes both columns: a preview object and a status string", async () => {
  const sink = collect();
  await previewSuggestions([7], "user_1", null, { write: sink.write, loadFiles: async () => ({ 7: [row()] }) });
  const { record } = sink.written[0];
  assert.equal(typeof record.status, "string");
  assert.equal(typeof record.preview, "object");
  assert.equal(record.preview.version, 1);
});

test("an empty id list writes nothing", async () => {
  const sink = collect();
  const n = await previewSuggestions([], "user_1", null, {
    write: sink.write,
    loadFiles: async () => {
      throw new Error("must not be called");
    },
  });
  assert.equal(n, 0);
  assert.deepEqual(sink.written, []);
});

test("not entitled writes nothing, leaving both columns null", async () => {
  const sink = collect();
  const n = await previewSuggestions([7], "user_1", null, {
    write: sink.write,
    loadFiles: async () => ({ 7: [row()] }),
    canUse: async () => false,
  });
  assert.equal(n, 0);
  assert.deepEqual(sink.written, []);
});

test("files that cannot be read are recorded as failed, for every suggestion", async () => {
  const sink = collect();
  const n = await previewSuggestions([7, 8], "user_1", null, {
    write: sink.write,
    loadFiles: async () => {
      throw new Error("relation does not exist");
    },
  });
  assert.equal(n, 2);
  for (const { record } of sink.written) {
    assert.equal(record.status, "failed");
    assert.equal(record.preview.failure?.code, "files_unavailable");
    assert.equal(
      record.preview.failure?.message,
      "The change preview could not be prepared because this suggestion's files could not be read.",
    );
  }
  assert.ok(!JSON.stringify(sink.written).includes("relation does not exist"));
});

test("a suggestion with no files stored is not_applicable, not failed", async () => {
  const sink = collect();
  await previewSuggestions([7], "user_1", null, { write: sink.write, loadFiles: async () => ({}) });
  assert.equal(sink.written[0].record.status, "not_applicable");
});

test("a write that fails is swallowed and the next suggestion still gets one", async () => {
  const written: number[] = [];
  const n = await previewSuggestions([7, 8], "user_1", null, {
    loadFiles: async () => ({ 7: [row()], 8: [row()] }),
    write: async (id) => {
      if (id === 7) throw new Error("deadlock detected");
      written.push(id);
    },
  });
  assert.equal(n, 1);
  assert.deepEqual(written, [8]);
});

test("never rejects, whatever the injected halves do", async () => {
  await assert.doesNotReject(() =>
    previewSuggestions([7], "user_1", null, {
      loadFiles: async () => ({ 7: [row()] }),
      write: async () => {
        throw new Error("boom");
      },
    }),
  );
  await assert.doesNotReject(() =>
    previewSuggestions([7], "user_1", null, {
      canUse: async () => {
        throw new Error("entitlement lookup exploded");
      },
    }),
  );
  await assert.doesNotReject(() => previewSuggestions(null as never, "user_1", null, {}));
});

test("the run's stack is passed through to the classifier", async () => {
  const seen: Array<unknown> = [];
  const sink = collect();
  const stack = {
    frontend: "react",
    backend: "nodejs",
    database: "postgresql",
    language: "typescript",
    testFramework: "jest",
    packageManager: "npm",
  } as const;
  await previewSuggestions([7], "user_1", stack, {
    write: sink.write,
    loadFiles: async () => {
      seen.push(stack);
      return { 7: [row()] };
    },
  });
  assert.equal(sink.written.length, 1);
  assert.deepEqual(seen, [stack]);
});

test("one timestamp for the whole batch, so a run's suggestions agree", async () => {
  const sink = collect();
  await previewSuggestions([7, 8, 9], "user_1", null, {
    write: sink.write,
    loadFiles: async () => ({ 7: [row()], 8: [row()], 9: [row()] }),
  });
  const stamps = new Set(sink.written.map((w) => w.record.preview.generatedAt));
  assert.equal(stamps.size, 1);
});

// ---------------------------------------------------------------------------
// Style changes (screen mockup step, part A): filled straight after classification
// ---------------------------------------------------------------------------

test("a stylesheet edit fills the Screens area's style changes, tokens resolved from the profile", async () => {
  const { computeFileDiff } = await import("../diffService.js");
  const before = ".panel { background: var(--card); }";
  const after = ".panel { background: #ffffff; }";
  const sink = collect();
  const asked: Array<[number, string]> = [];
  await previewSuggestions([7], "owner_1", null, {
    write: sink.write,
    projectId: 42,
    loadTokens: async (projectId, userId) => {
      asked.push([projectId, userId]);
      return [{ name: "--card", value: "#ffffff", scope: ":root", source: { file: "src/index.css", line: 3 } }];
    },
    loadFiles: async () => ({
      7: [row({ filePath: "src/styles.css", content: after, diff: computeFileDiff(before, after).hunks as never })],
    }),
  });
  assert.deepEqual(asked, [[42, "owner_1"]], "the profile is read once, through the run owner");
  const ui = sink.written[0].record.preview.kinds.find((k) => k.kind === "ui");
  assert.deepEqual(ui?.detail?.styleChanges, {
    status: "ready",
    files: [
      {
        path: "src/styles.css",
        changes: [{ selector: ".panel", property: "background", before: "var(--card)", after: "#ffffff", beforeResolved: "#ffffff" }],
      },
    ],
  });
});

test("a change with no Screens area gets no detail, and a profile that throws does not stop the preview", async () => {
  const sink = collect();
  const n = await previewSuggestions([7, 8], "owner_1", null, {
    write: sink.write,
    projectId: 42,
    loadTokens: async () => {
      throw new Error("db down");
    },
    loadFiles: async () => ({ 7: [row()], 8: [row({ filePath: "src/a.css", op: "create", content: ".a{top:0}" })] }),
  });
  assert.equal(n, 2);
  assert.equal(sink.written[0].record.preview.kinds[0].detail, null);
  const ui = sink.written[1].record.preview.kinds.find((k) => k.kind === "ui");
  assert.equal(ui?.detail?.styleChanges?.status, "ready");
});

test("a suggestion that did not apply gets no style changes, not unreadable ones", async () => {
  const sink = collect();
  await previewSuggestions([7], "owner_1", null, {
    write: sink.write,
    projectId: 42,
    loadTokens: async () => null,
    // What resolveFileOps stores for an edit that did not apply: empty content, no diff.
    loadFiles: async () => ({
      7: [row({ filePath: "src/styles.css", op: "edit", content: "", diff: null, applyStatus: "failed", resolved: false })],
    }),
  });
  const ui = sink.written[0].record.preview.kinds.find((k) => k.kind === "ui");
  assert.ok(ui, "the area is still listed: it shows what the suggestion tried to change");
  assert.deepEqual(ui?.detail?.styleChanges, { status: "none", files: [] });
});

// --- (i) after a commit that re-applied edits onto newer code ---

test("afterCommitPlan: re-applied files mark an earlier drawing and table outdated and re-read the style changes", async () => {
  const { afterCommitPlan } = await import("./previewService.js");
  const preview = {
    version: 1 as const,
    generatedAt: "t",
    kinds: [
      {
        kind: "ui" as const,
        files: [
          { path: "src/Card.tsx", op: "edit" as const, rule: "ui.component_file" },
          { path: "src/app.css", op: "edit" as const, rule: "ui.styles" },
        ],
        detail: { mockup: { status: "ready" as const, requestedAt: "r1", screens: [], notDrawn: [], contextFiles: [] } },
      },
      {
        kind: "behavior" as const,
        files: [{ path: "src/rules.ts", op: "edit" as const, rule: "behavior.source" }],
        detail: {
          table: { status: "ready" as const, requestedAt: "r2", criteria: [], rows: [], uncovered: [], assumptions: [], filesRead: ["src/rules.ts"], notRead: [] },
        },
      },
    ],
    ignored: [],
    unclassified: [],
  };
  const all = afterCommitPlan(preview, ["src/Card.tsx", "src/app.css", "./src/rules.ts"]);
  assert.equal(all.restyle, true);
  assert.equal(all.mockup?.outdated, true);
  assert.equal(all.mockup?.requestedAt, "r1", "the mark goes on the record that was read");
  assert.equal(all.table?.outdated, true);

  const onlyCard = afterCommitPlan(preview, ["src/Card.tsx"]);
  assert.equal(onlyCard.restyle, false, "no stylesheet moved");
  assert.equal(onlyCard.table, null, "the table read none of the moved files");

  assert.deepEqual(afterCommitPlan(preview, []), { restyle: false, mockup: null, table: null }, "nothing re-applied, nothing changes");
  assert.deepEqual(afterCommitPlan(null, ["src/Card.tsx"]), { restyle: false, mockup: null, table: null });
  // A drawing in progress or failed is never marked.
  const drawing = structuredClone(preview);
  drawing.kinds[0].detail = { mockup: { status: "drawing" as never, requestedAt: "r1", screens: [], notDrawn: [], contextFiles: [] } };
  assert.equal(afterCommitPlan(drawing, ["src/Card.tsx"]).mockup, null);
});
