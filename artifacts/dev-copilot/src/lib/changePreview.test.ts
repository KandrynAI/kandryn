import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CARD_SUBTITLE,
  CARD_TITLE,
  FALLBACK_FAILURE,
  KIND_LABELS,
  NOT_APPLIED_NOTE,
  OP_LABELS,
  OTHER_FILES_LABEL,
  PARTIAL_NOTE,
  PREPARING_NOTE,
  fileCountLabel,
  orderKinds,
  previewCardState,
  suggestionApplied,
} from "./changePreview.ts";
import type { ChangePreview, ChangePreviewKind } from "../../../../shared/types/changePreview.ts";
import { CHANGE_PREVIEW_KIND_ORDER } from "../../../../shared/types/changePreview.ts";

const kind = (k: ChangePreviewKind["kind"], paths: string[]): ChangePreviewKind => ({
  kind: k,
  files: paths.map((p) => ({ path: p, op: "edit" as const, rule: `${k}.test` })),
  detail: null,
});

const preview = (over: Partial<ChangePreview> = {}): ChangePreview => ({
  version: 1,
  generatedAt: "2026-12-09T00:00:00.000Z",
  kinds: [],
  ignored: [],
  unclassified: [],
  ...over,
});

test("fileCountLabel is singular for one file", () => {
  assert.equal(fileCountLabel(1), "1 file");
  assert.equal(fileCountLabel(0), "0 files");
  assert.equal(fileCountLabel(3), "3 files");
});

test("every kind has a reviewer-facing label and no internal vocabulary", () => {
  for (const k of CHANGE_PREVIEW_KIND_ORDER) {
    const label = KIND_LABELS[k];
    assert.ok(label && label.length > 0, `no label for ${k}`);
    // A label is prose, not an identifier.
    assert.ok(!label.includes("."), `label for ${k} looks like an id`);
  }
  assert.equal(KIND_LABELS.behavior, "Business behavior");
  assert.equal(KIND_LABELS.ui, "Screens");
});

test("operations read as words", () => {
  assert.equal(OP_LABELS.create, "added");
  assert.equal(OP_LABELS.edit, "changed");
  assert.equal(OP_LABELS.delete, "removed");
});

test("orderKinds sorts into canonical order and drops an unknown kind", () => {
  const out = orderKinds([
    kind("config", ["a"]),
    kind("behavior", ["b"]),
    { ...kind("behavior", ["x"]), kind: "nonsense" as ChangePreviewKind["kind"] },
    kind("database", ["c"]),
  ]);
  assert.deepEqual(
    out.map((k) => k.kind),
    ["behavior", "database", "config"],
  );
});

test("orderKinds tolerates a missing or malformed list", () => {
  assert.deepEqual(orderKinds(null), []);
  assert.deepEqual(orderKinds(undefined), []);
  assert.deepEqual(orderKinds([] as ChangePreviewKind[]), []);
});

test("no suggestion, a null status and not_applicable all hide the card", () => {
  assert.equal(previewCardState(null).kind, "hidden");
  assert.equal(previewCardState(undefined).kind, "hidden");
  // A run from before the feature: both columns null.
  assert.equal(previewCardState({ preview: null, previewStatus: null }).kind, "hidden");
  assert.equal(previewCardState({}).kind, "hidden");
  assert.equal(
    previewCardState({ preview: preview(), previewStatus: "not_applicable" }).kind,
    "hidden",
  );
});

test("a status this version does not know hides the card", () => {
  const state = previewCardState({
    previewStatus: "something_new" as never,
    preview: preview({ kinds: [kind("behavior", ["src/a.ts"])] }),
  });
  assert.equal(state.kind, "hidden");
});

test("preparing shows the preparing state without needing a stored preview", () => {
  assert.equal(previewCardState({ preview: null, previewStatus: "preparing" }).kind, "preparing");
});

test("a status with no stored preview behind it hides the card", () => {
  assert.equal(previewCardState({ preview: null, previewStatus: "ready" }).kind, "hidden");
  assert.equal(previewCardState({ preview: null, previewStatus: "failed" }).kind, "hidden");
});

test("ready lists the kinds in canonical order with counts", () => {
  const state = previewCardState({
    previewStatus: "ready",
    preview: preview({
      kinds: [
        kind("database", ["db/0054.sql"]),
        kind("behavior", ["src/a.ts", "src/b.ts", "src/c.ts"]),
        kind("api", ["openapi.yaml"]),
      ],
    }),
  });
  assert.equal(state.kind, "list");
  if (state.kind !== "list") return;
  assert.equal(state.incomplete, false);
  assert.deepEqual(
    state.rows.map((r) => [r.label, r.countLabel]),
    [
      ["Business behavior", "3 files"],
      ["API", "1 file"],
      ["Database", "1 file"],
    ],
  );
  assert.deepEqual(state.rows[0].files.map((f) => f.path), ["src/a.ts", "src/b.ts", "src/c.ts"]);
  assert.equal(state.rows[0].files[0].opLabel, "changed");
  assert.equal(state.rows[0].files[0].weak, false);
  assert.deepEqual(state.otherFiles, []);
});

test("a weak rule is carried through as weak", () => {
  const state = previewCardState({
    previewStatus: "ready",
    preview: preview({
      kinds: [
        {
          kind: "api",
          files: [{ path: "api/thing.ts", op: "create", rule: "api.folder", weak: true }],
          detail: null,
        },
      ],
    }),
  });
  assert.equal(state.kind, "list");
  if (state.kind !== "list") return;
  assert.equal(state.rows[0].files[0].weak, true);
  assert.equal(state.rows[0].files[0].opLabel, "added");
});

test("an empty kind is dropped rather than rendered as a heading with nothing under it", () => {
  const state = previewCardState({
    previewStatus: "ready",
    preview: preview({ kinds: [kind("behavior", ["src/a.ts"]), kind("ui", [])] }),
  });
  assert.equal(state.kind, "list");
  if (state.kind !== "list") return;
  assert.deepEqual(state.rows.map((r) => r.kind), ["behavior"]);
});

test("unclassified files alone are enough to show the card", () => {
  const state = previewCardState({
    previewStatus: "ready",
    preview: preview({ unclassified: ["weird.thing"] }),
  });
  assert.equal(state.kind, "list");
  if (state.kind !== "list") return;
  assert.deepEqual(state.rows, []);
  assert.deepEqual(state.otherFiles, ["weird.thing"]);
});

test("ready with nothing in it at all hides the card", () => {
  assert.equal(previewCardState({ previewStatus: "ready", preview: preview() }).kind, "hidden");
});

test("partial is a list that reports itself incomplete", () => {
  const state = previewCardState({
    previewStatus: "partial",
    preview: preview({ kinds: [kind("behavior", ["src/a.ts"])] }),
  });
  assert.equal(state.kind, "list");
  if (state.kind !== "list") return;
  assert.equal(state.incomplete, true);
});

test("failed shows the stored sentence, and a fixed one when there is none", () => {
  const withMessage = previewCardState({
    previewStatus: "failed",
    preview: preview({
      failure: { code: "classifier_error", message: "The change preview could not be prepared for this suggestion." },
    }),
  });
  assert.equal(withMessage.kind, "failed");
  if (withMessage.kind !== "failed") return;
  assert.equal(
    withMessage.message,
    "The change preview could not be prepared for this suggestion.",
  );

  const withoutMessage = previewCardState({ previewStatus: "failed", preview: preview() });
  assert.equal(withoutMessage.kind, "failed");
  if (withoutMessage.kind !== "failed") return;
  assert.equal(withoutMessage.message, FALLBACK_FAILURE);
});

test("the card's own copy names no model or vendor", () => {
  const banned = /claude|anthropic|openai|gpt|sonnet|opus|haiku|llm|\bai\b/i;
  const copy = [
    CARD_TITLE,
    CARD_SUBTITLE,
    FALLBACK_FAILURE,
    PARTIAL_NOTE,
    PREPARING_NOTE,
    OTHER_FILES_LABEL,
    ...Object.values(KIND_LABELS),
    ...Object.values(OP_LABELS),
  ];
  for (const line of copy) {
    assert.ok(!banned.test(line), `copy names a vendor or model: ${line}`);
  }
});

test("a suggestion that did not apply keeps its list, flagged for the amber line", () => {
  const kinds = [{ kind: "ui", files: [{ path: "eligibility-ui/src/App.tsx", op: "edit", rule: "ui.component" }] }] as ChangePreviewKind[];
  const failed = previewCardState({
    preview: preview({ kinds }),
    previewStatus: "ready",
    files: [{ applyStatus: "failed" }],
  });
  assert.equal(failed.kind, "list");
  assert.equal(failed.kind === "list" && failed.notApplied, true);
  assert.equal(failed.kind === "list" && failed.rows[0].files[0].path, "eligibility-ui/src/App.tsx");
  assert.equal(NOT_APPLIED_NOTE, "This suggestion did not apply. The list shows what it tried to change.");

  const ok = previewCardState({ preview: preview({ kinds }), previewStatus: "ready", files: [{ applyStatus: "applied" }] });
  assert.equal(ok.kind === "list" && ok.notApplied, false);
  assert.equal(suggestionApplied({}), true, "no files given reads as applied");
  assert.equal(suggestionApplied({ files: [] }), false);
  assert.equal(suggestionApplied({ files: [{ applyStatus: "applied" }, { applyStatus: "failed" }] }), false);
});

test("the Screens line names each screen's state from the file operations", () => {
  const card = (files: Array<{ path: string; op: "create" | "edit" | "delete"; rule: string }>) => {
    const s = previewCardState({
      previewStatus: "ready",
      preview: { version: 1, generatedAt: "t", kinds: [{ kind: "ui", files, detail: null }], ignored: [], unclassified: [] } as ChangePreview,
    });
    return s.kind === "list" ? s.rows[0].label : null;
  };
  assert.equal(card([{ path: "src/ScreeningPage.tsx", op: "create", rule: "ui.component_file" }]), "Screen (new)");
  assert.equal(card([{ path: "src/ScreeningPage.tsx", op: "edit", rule: "ui.component_file" }]), "Screen (changed)");
  assert.equal(card([{ path: "src/Old.tsx", op: "delete", rule: "ui.component_file" }]), "Screen (removed)");
  assert.equal(
    card([
      { path: "src/pages/Screening.tsx", op: "delete", rule: "ui.component_file" },
      { path: "src/screens/Screening.tsx", op: "create", rule: "ui.component_file" },
    ]),
    "Screen (changed)",
    "a move is one changed screen",
  );
  assert.equal(card([{ path: "src/app.css", op: "edit", rule: "ui.styles" }]), "Screens", "stylesheets alone keep the area name");
});
